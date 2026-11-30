import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { anonymize } from '../src/anonymize.ts';
import { parseDriverCard } from '../src/index.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
function sample(): any {
  const registration = { nation: 'FIN', number: 'ABC-123' };
  return {
    generation: 2,
    gen1: {
      identification: {
        issuingNation: 'FIN',
        cardNumber: '1234567890ABCD12',
        driverId: '1234567890ABCD',
        issuingAuthority: 'Authority',
        surname: 'Virtanen',
        firstNames: 'Matti Kalevi',
        birthDate: '1980-05-17',
        preferredLanguage: 'fi',
      },
      drivingLicence: { issuingAuthority: 'Authority', issuingNation: 'FIN', number: 'LIC9988776655' },
      vehicles: [
        { odometerBeginKm: 100, odometerEndKm: 200, registration, vin: 'YV1AB12345C678901' },
        { odometerBeginKm: 200, odometerEndKm: 300, registration, vin: 'YV1AB12345C678901' },
        { odometerBeginKm: 300, odometerEndKm: 400, registration: { nation: 'S', number: 'XYZ 789' } },
      ],
      places: [
        { country: 'FIN', region: 1, gnss: { accuracy: 5, latitude: 60.169856, longitude: 24.938379 } },
        { country: 'S', region: 0, gnss: { accuracy: 5, latitude: null, longitude: null } },
      ],
      controlActivity: { controlCardNumber: 'FIN 9999999999ZZZZ01' },
      controlledCard: { nation: 'D', number: '5555555555QQQQ00' },
      activity: [{ date: '2024-01-01', distanceKm: 12, changes: [{ minute: 0, activity: 'rest' }] }],
    },
    files: [{ fid: 0x0502, generation: 1, signature: false, data: new Uint8Array([1, 2, 3]) }],
    certificate: new Uint8Array([9, 9, 9]),
  };
}

describe('anonymize', () => {
  it('removes every personal value', () => {
    const out = JSON.stringify(anonymize(sample()));
    for (const secret of [
      'Virtanen',
      'Matti',
      'Kalevi',
      '1980-05-17',
      '1234567890ABCD',
      'LIC9988776655',
      'YV1AB12345C678901',
      'ABC-123',
      'XYZ 789',
      '9999999999ZZZZ',
      '5555555555QQQQ',
    ]) {
      assert.ok(!out.includes(secret), `${secret} is still there`);
    }
  });

  it('does not modify the input and returns a deep copy', () => {
    const input = sample();
    const before = structuredClone(input);
    const out = anonymize(input);
    assert.deepEqual(input, before);
    assert.notEqual(out.gen1, input.gen1);
    assert.notEqual(out.gen1.activity, input.gen1.activity);
  });

  it('keeps non-personal data', () => {
    const out = anonymize(sample());
    assert.deepEqual(out.gen1.activity, sample().gen1.activity);
    assert.equal(out.generation, 2);
    assert.equal(out.gen1.identification.issuingAuthority, 'Authority');
    assert.equal(out.gen1.identification.preferredLanguage, 'fi');
    assert.equal(out.gen1.vehicles[0].odometerEndKm, 200);
    assert.equal(out.gen1.places[0].accuracy ?? out.gen1.places[0].gnss.accuracy, 5);
  });

  it('gives the same input the same pseudonym within a call and different inputs different ones', () => {
    const out = anonymize(sample());
    const [a, b, c] = out.gen1.vehicles;
    assert.equal(a.registration.number, b.registration.number);
    assert.notEqual(a.registration.number, c.registration.number);
    assert.equal(a.vin, b.vin);
    assert.notEqual(a.registration.number, 'ABC-123');
  });

  it('preserves the shape of identifiers', () => {
    const id = anonymize(sample()).gen1.identification;
    assert.match(id.cardNumber, /^[0-9A-Z]{16}$/);
    assert.match(id.driverId, /^[0-9A-Z]{14}$/);
    assert.equal(id.cardNumber.slice(0, 14), id.driverId);
    assert.equal(id.cardNumber.slice(14), '12');
    assert.match(id.birthDate, /^(19[5-9]\d|2000)-\d\d-\d\d$/);
    assert.match(anonymize(sample()).gen1.vehicles[2].registration.number, /^[A-Z]{3} \d{3}$/);
    assert.match(anonymize(sample()).gen1.controlActivity.controlCardNumber, /^[0-9A-Z]{14}01$/);
  });

  it('is deterministic with a salt and differs between salts and unsalted calls', () => {
    const a = anonymize(sample(), { salt: 'one' });
    assert.deepEqual(anonymize(sample(), { salt: 'one' }), a);
    assert.notEqual(anonymize(sample(), { salt: 'two' }).gen1.identification.surname, a.gen1.identification.surname);
    assert.notEqual(anonymize(sample()).gen1.identification.surname, anonymize(sample()).gen1.identification.surname);
  });

  it('rounds GNSS coordinates and keeps unknown positions', () => {
    const [known, unknown] = anonymize(sample()).gen1.places;
    assert.equal(known.gnss.latitude, 60.2);
    assert.equal(known.gnss.longitude, 24.9);
    assert.equal(unknown.gnss.latitude, null);
    assert.equal(anonymize(sample(), { gnssPrecision: 3 }).gen1.places[0].gnss.latitude, 60.17);
    assert.equal(anonymize(sample(), { gnssPrecision: 0 }).gen1.places[0].gnss.longitude, 25);
  });

  it('nulls countries unless keepCountries is set', () => {
    const dropped = anonymize(sample());
    assert.equal(dropped.gen1.identification.issuingNation, null);
    assert.equal(dropped.gen1.places[0].country, null);
    assert.equal(dropped.gen1.vehicles[0].registration.nation, null);
    assert.equal(dropped.gen1.controlledCard.nation, null);
    assert.equal(dropped.gen1.controlActivity.controlCardNumber.startsWith('FIN'), false);
    const kept = anonymize(sample(), { keepCountries: true });
    assert.equal(kept.gen1.identification.issuingNation, 'FIN');
    assert.equal(kept.gen1.places[1].country, 'S');
    assert.equal(kept.gen1.vehicles[0].registration.nation, 'FIN');
    assert.ok(kept.gen1.controlActivity.controlCardNumber.startsWith('FIN '));
  });

  it('drops raw bytes and the files list', () => {
    const out = anonymize(sample());
    assert.ok(!('files' in out));
    assert.ok(!('certificate' in out));
    const nested = anonymize({ a: [new Uint8Array(2), { b: new Uint8Array(1), c: 1 }] });
    assert.deepEqual(nested, { a: [{ c: 1 }] });
  });

  it('passes primitives and null through', () => {
    assert.equal(anonymize(null), null);
    assert.equal(anonymize(5), 5);
    assert.equal(anonymize('text'), 'text');
    assert.deepEqual(anonymize({ surname: '' }), { surname: '' });
  });
});

describe('anonymize on parsed driver cards', () => {
  for (const dir of ['000', '005']) {
    it(`leaves no identity in way-platform/${dir}`, () => {
      const file = join(import.meta.dirname, 'fixtures', 'way-platform', dir, 'card.ddd');
      const card = parseDriverCard(new Uint8Array(readFileSync(file)));
      const id = card.gen1.identification!;
      const before = JSON.stringify(card, (_k, v) => (v instanceof Uint8Array ? undefined : v));
      const out = anonymize(card, { salt: 'test' });
      const json = JSON.stringify(out);

      assert.ok(id.surname.length > 0 && id.cardNumber.length === 16);
      assert.ok(!json.includes(`"${id.surname}"`));
      assert.ok(!json.includes(`"${id.firstNames}"`));
      assert.ok(!json.includes(id.cardNumber));
      assert.ok(!json.includes(id.driverId));
      const licence = card.gen1.drivingLicence?.number;
      assert.ok(!licence || /^\*+$/.test(licence) || !json.includes(licence));
      assert.ok(!json.includes(`"birthDate":"${id.birthDate}"`));
      assert.equal(Object.hasOwn(out, 'files'), false);
      assert.equal(out.gen1.identification!.cardNumber.length, 16);

      // Everything that is not personal stays: compare after removing the personal fields from both sides.
      const strip = (s: string): unknown =>
        JSON.parse(s, (k, v) =>
          ['surname', 'firstNames', 'birthDate', 'cardNumber', 'driverId', 'number', 'vin', 'nation', 'issuingNation', 'country', 'latitude', 'longitude', 'files'].includes(k)
            ? undefined
            : v,
        );
      assert.deepEqual(strip(json), strip(before));
    });
  }
});

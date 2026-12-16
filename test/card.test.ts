// Checks the parser against the golden JSON produced by way-platform/tachograph-go (MIT)
// for the same card downloads. See test/fixtures/way-platform/LICENSE.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { decodeChange } from '../src/activity.ts';
import { ByteReader } from '../src/reader.ts';
import { dayIntervals, daySummary, parseCard, parseDriverActivity, parseDriverCard, ParseError, readFiles, type CardApplicationData } from '../src/index.ts';

const root = join(import.meta.dirname, 'fixtures', 'way-platform');

/* eslint-disable @typescript-eslint/no-explicit-any */
function golden(dir: string, ef: string, gen: 1 | 2): any {
  const name = readdirSync(join(root, dir)).find((f) => f.includes(`-EF_${ef}-GENERATION_${gen}-DATA`));
  return name ? JSON.parse(readFileSync(join(root, dir, name), 'utf8')) : undefined;
}

/** Golden cyclic buffers are in storage order; ours are oldest first. */
function rotate(records: any[], newest: number): any[] {
  return [...records.slice(newest + 1), ...records.slice(0, newest + 1)];
}

function checkApplication(dir: string, app: CardApplicationData, gen: 1 | 2): void {
  const id = golden(dir, 'IDENTIFICATION', gen);
  assert.equal(app.identification?.surname, id.cardHolderSurname.value);
  assert.equal(app.identification?.firstNames, id.cardHolderFirstNames.value);
  assert.equal(app.identification?.driverId, id.driverIdentification.driverIdentificationNumber.value);
  assert.equal(app.identification?.issuingNation, 'FIN');
  assert.equal(app.identification?.issuingAuthority, id.cardIssuingAuthorityName.value);
  assert.equal(app.identification?.expiryDate, id.cardExpiryDate);
  const b = id.cardHolderBirthDate;
  assert.equal(
    app.identification?.birthDate,
    `${b.year}-${String(b.month).padStart(2, '0')}-${String(b.day).padStart(2, '0')}`,
  );
  assert.equal(app.identification?.preferredLanguage, id.cardHolderPreferredLanguage.value);

  const act = golden(dir, 'DRIVER_ACTIVITY_DATA', gen);
  const days = act.dailyRecords.filter((d: any) => d.valid);
  assert.equal(app.activity?.length, days.length);
  app.activity!.forEach((day, i) => {
    const g = days[i];
    assert.equal(day.date, g.activityRecordDate.slice(0, 10));
    assert.equal(day.distanceKm, g.activityDayDistance);
    assert.equal(day.presenceCounter, g.activityDailyPresenceCounter.value);
    assert.deepEqual(
      day.changes.map((c) => [c.minute, c.activity, c.slot, c.crew, c.cardInserted, c.manual]),
      g.activityChangeInfo.map((c: any) => [
        c.timeOfChangeMinutes,
        { BREAK_REST: 'rest', AVAILABILITY: 'availability', WORK: 'work', DRIVING: 'driving' }[c.activity as string],
        c.slot === 'DRIVER_SLOT' ? 'driver' : 'co-driver',
        // tachograph-go reports the c bit as crew; with the card out it means "entered manually".
        c.inserted && c.crew,
        c.inserted,
        !c.inserted && c.crew,
      ]),
    );
  });

  const veh = golden(dir, 'VEHICLES_USED', gen);
  const gv = rotate(veh.records, veh.newestRecordIndex).filter((v: any) => v.vehicleFirstUse || v.vehicleLastUse);
  assert.equal(app.vehicles?.length, gv.length);
  app.vehicles!.forEach((v, i) => {
    assert.equal(v.odometerBeginKm, km(gv[i].vehicleOdometerBeginKm));
    assert.equal(v.odometerEndKm, km(gv[i].vehicleOdometerEndKm));
    assert.equal(v.firstUse, gv[i].vehicleFirstUse);
    assert.equal(v.registration?.number, gv[i].vehicleRegistration.number.value);
    if (gen === 2) assert.equal(v.vin, gv[i].vehicleIdentificationNumber);
  });

  const pl = golden(dir, 'PLACES', gen);
  const gp = rotate(pl.records, pl.newestRecordIndex).filter((p: any) => p.entryTime || p.vehicleOdometerKm);
  assert.equal(app.places?.length, gp.length);
  app.places!.forEach((p, i) => {
    assert.equal(p.time, gp[i].entryTime ?? null);
    assert.equal(p.odometerKm, km(gp[i].vehicleOdometerKm));
    assert.equal(p.entryType, gp[i].entryTypeDailyWorkPeriod.toLowerCase());
    if (gen === 2) assert.equal(p.gnss?.timestamp, gp[i].entryGnssPlaceRecord.timestamp);
  });

  const ev = golden(dir, 'EVENTS_DATA', gen).events.filter((e: any) => e.valid);
  assert.deepEqual(
    app.events?.map((e) => [e.begin, e.end]),
    ev.map((e: any) => [e.eventBeginTime, e.eventEndTime]),
  );
}

for (const dir of ['000', '005']) {
  describe(`way-platform sample ${dir}`, () => {
    const card = parseDriverCard(readFileSync(join(root, dir, 'card.ddd')));

    it('Gen1 application matches golden', () => checkApplication(dir, card.gen1, 1));

    if (dir === '005') {
      it('detects Gen2', () => assert.equal(card.generation, 2));
      it('Gen2 application matches golden', () => checkApplication(dir, card.gen2!, 2));

      it('Gen2 GNSS places', () => {
        const g = golden(dir, 'GNSS_PLACES', 2);
        const gp = rotate(g.records, g.newestRecordIndex).filter((p: any) => p.timestamp);
        assert.equal(card.gen2!.gnssPlaces?.length, gp.length);
        // 60100 = 60°10.0′ N, 24560 = 24°56.0′ E
        const first = card.gen2!.gnssPlaces!.find((p) => p.time === '2020-01-01T00:00:00Z');
        assert.equal(first?.position.latitude, 60.166667);
        assert.equal(first?.position.longitude, 24.933333);
      });

      it('Gen2 vehicle units', () => {
        const g = golden(dir, 'VEHICLE_UNITS_USED', 2);
        const gu = rotate(g.records, g.vehicleUnitPointerNewestRecord).filter((u: any) => u.timestamp);
        assert.deepEqual(
          card.gen2!.vehicleUnits?.map((u) => [u.time, u.manufacturerCode]),
          gu.map((u: any) => [u.timestamp, u.manufacturerCode]),
        );
      });

      it('last download and current usage', () => {
        assert.equal(card.gen1.lastDownload, golden(dir, 'CARD_DOWNLOAD_DRIVER', 1).timestamp);
        assert.equal(card.gen1.currentUsage?.sessionOpenTime, golden(dir, 'CURRENT_USAGE', 1).sessionOpenTime);
      });
    }
  });
}

describe('activity helpers', () => {
  const day = {
    date: '2024-01-01',
    presenceCounter: 1,
    distanceKm: 0,
    changes: [
      { minute: 0, time: '00:00', activity: 'rest', slot: 'driver', crew: false, cardInserted: true },
      { minute: 360, time: '06:00', activity: 'driving', slot: 'driver', crew: false, cardInserted: true },
      { minute: 630, time: '10:30', activity: 'work', slot: 'driver', crew: false, cardInserted: true },
      { minute: 660, time: '11:00', activity: 'rest', slot: 'driver', crew: false, cardInserted: true },
    ],
  } as const;

  it('daySummary covers 24 hours', () => {
    const s = daySummary({ ...day, changes: [...day.changes] });
    assert.deepEqual(s, { rest: 360 + 780, availability: 0, work: 30, driving: 270 });
    assert.equal(dayIntervals({ ...day, changes: [...day.changes] }).at(-1)?.end, 1440);
  });
});

/** way-platform keeps 0xFFFFFF ("still in use") as a number; dddparser returns null. */
function km(v: number): number | null {
  return v === 0xffffff ? null : v;
}

describe('errors', () => {
  it('rejects vehicle unit downloads', () => {
    assert.throws(() => parseDriverCard(new Uint8Array([0x76, 0x01, 0x00])), ParseError);
  });
  it('reads what it can from a truncated file and reports it', () => {
    const bytes = readFileSync(join(root, '005', 'card.ddd'));
    const card = parseDriverCard(bytes.subarray(0, 300));
    assert.equal(card.cardType, 'driver');
    assert.match(card.warnings[0] ?? '', /truncated|Trailing/);
    assert.throws(() => readFiles(bytes.subarray(0, 300)), ParseError);
  });
  it('rejects input without identification', () => {
    assert.throws(() => parseDriverCard(new Uint8Array([0x05, 0x04, 0x00, 0x00, 0x00])), ParseError);
  });
});

// Synthetic files for card types and Gen2 v2 records the public fixtures do not cover.
function ef(fid: number, appendix: number, data: number[]): number[] {
  return [fid >> 8, fid & 0xff, appendix, data.length >> 8, data.length & 0xff, ...data];
}
const ascii = (s: string, n: number) => Array.from(s.padEnd(n, ' '), (c) => c.charCodeAt(0));
const name = (s: string) => [1, ...ascii(s, 35)];
const u32 = (v: number) => [v >>> 24, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
const u24 = (v: number) => [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
const T = Date.UTC(2025, 0, 15, 8, 30) / 1000;
const cardId = (number: string) => [0x0d, ...ascii(number, 16), ...name('Authority'), ...u32(T), ...u32(T), ...u32(T + 1e8)];
const vrn = (s: string) => [0x0d, ...name(s).slice(0, 14)];

describe('other card types', () => {
  it('control card: controller and activities', () => {
    const id = [...cardId('C123456789012001'), ...name('Polizei'), ...name('Berlin'), ...name('Muster'), ...name('Max'), ...ascii('de', 2)];
    const record = [0xc0, ...u32(T), 1, 0x0d, ...ascii('DF00000000000110', 16), ...vrn('B-AB 123'), ...u32(T - 86400), ...u32(T)];
    const bytes = new Uint8Array([
      ...ef(0x0501, 0, [3, 0, 1, 0, 0]),
      ...ef(0x0520, 0, id),
      ...ef(0x050c, 0, [0, 0, ...record, ...new Array(46).fill(0)]),
    ]);
    const card = parseCard(bytes);
    assert.equal(card.cardType, 'control');
    const ident = card.gen1.identification!;
    assert.equal(ident.cardNumber, 'C123456789012001');
    assert.equal(ident.organisationName, 'Polizei');
    assert.equal(ident.surname, 'Muster');
    const [a] = card.gen1.controllerActivities!;
    assert.equal(card.gen1.controllerActivities!.length, 1);
    assert.deepEqual(a!.type, { cardDownload: true, vuDownload: true, printing: false, display: false, calibrationCheck: false });
    assert.equal(a!.time, '2025-01-15T08:30:00Z');
    assert.deepEqual(a!.controlledCard, { cardType: 'driver', nation: 'D', number: 'DF00000000000110' });
    assert.equal(a!.vehicle?.number, 'B-AB 123');
    assert.deepEqual(card.warnings, []);
  });

  it('company card: lock-in', () => {
    const id = [...cardId('F123456789012001'), ...name('Acme Transport'), ...name('Main St 1'), ...ascii('en', 2)];
    const record = [3, ...u32(T), 0, 0, ...new Array(16).fill(0), ...vrn('XYZ 999'), ...u32(0), ...u32(0)];
    const card = parseCard(
      new Uint8Array([...ef(0x0501, 0, [4, 0, 1, 0, 0]), ...ef(0x0520, 0, id), ...ef(0x050d, 0, [0, 0, ...record])]),
    );
    assert.equal(card.cardType, 'company');
    assert.equal(card.gen1.identification!.organisationName, 'Acme Transport');
    assert.equal(card.gen1.identification!.preferredLanguage, 'en');
    const [a] = card.gen1.companyActivities!;
    assert.equal(a!.type, 'vu_lock_in');
    assert.equal(a!.card, null);
    assert.equal(a!.vehicle?.number, 'XYZ 999');
  });
});

describe('Gen2 v2 records', () => {
  const gnss = (lat: number, lon: number, auth: number) => [...u32(T), 3, ...u24(lat), ...u24(lon), auth];
  const files = [
    ...ef(0x0501, 2, [1, 0, 1, 0, 0]),
    ...ef(0x0520, 2, [...cardId('D123456789012300'), ...name('Doe'), ...name('Jane'), 0x19, 0x80, 0x01, 0x02, ...ascii('en', 2)]),
    ...ef(0x0525, 2, [0, 1, 2, 3, 4]),
    // pointer 0, Finland -> Sweden at 60°10.0'N 24°56.0'E (DDMM.M x 10), authenticated, odometer 1234
    ...ef(0x0528, 2, [0, 0, 0x12, 0x2c, ...gnss(60100, 24560, 1), ...u24(1234), ...new Array(17).fill(0)]),
    ...ef(0x0529, 2, [0, 0, ...u32(T), 2, ...gnss(60100, 24560, 0), ...u24(0xffffff)]),
    ...ef(0x0530, 2, [0, 0, ...u32(T), 1]),
  ];
  const card = parseCard(new Uint8Array(files));

  it('flags version 2', () => {
    assert.equal(card.generation, 2);
    assert.equal(card.gen2Version, 2);
  });
  it('border crossings', () => {
    const [b] = card.gen2!.borderCrossings!;
    assert.equal(card.gen2!.borderCrossings!.length, 1);
    assert.equal(b!.countryLeft, 'FIN');
    assert.equal(b!.countryEntered, 'S');
    assert.equal(b!.position.latitude, 60.166667);
    assert.equal(b!.position.authenticated, true);
    assert.equal(b!.odometerKm, 1234);
  });
  it('load/unload and load type', () => {
    const [op] = card.gen2!.loadUnloadOperations!;
    assert.equal(op!.operation, 'unload');
    assert.equal(op!.position.authenticated, false);
    assert.equal(op!.odometerKm, null);
    assert.deepEqual(card.gen2!.loadTypeEntries, [{ time: '2025-01-15T08:30:00Z', loadType: 'goods' }]);
  });
});

describe('workshop card', () => {
  const calibration = [
    4, ...ascii('WDB9634031L123456', 17), ...vrn('AB 1234'), 0x1f, 0x40, 0x1f, 0x40, 0x19, 0x00, ...ascii('315/70 R 22.5', 15), 90,
    ...u24(100000), ...u24(100005), ...u32(T), ...u32(T), ...u32(T + 2 * 365 * 86400), ...ascii('1381.1234567890', 16),
    0, 0, 0x30, 0x39, 0x01, 0x25, 0x01, 0x02, ...new Array(8).fill(0),
  ];
  const id = [...cardId('W123456789012001'), ...name('Fix It Oy'), ...name('Tie 1'), ...name('Mekaanikko'), ...name('Matti'), ...ascii('fi', 2)];
  const card = parseCard(
    new Uint8Array([
      ...ef(0x0501, 0, [2, 0, 1, 0, 0]),
      ...ef(0x0520, 0, id),
      ...ef(0x0509, 0, [0, 3]),
      ...ef(0x050a, 0, [0, 1, 0, ...calibration]),
    ]),
  );
  it('identification and calibrations', () => {
    assert.equal(card.cardType, 'workshop');
    assert.equal(card.gen1.identification!.organisationName, 'Fix It Oy');
    assert.equal(card.gen1.identification!.firstNames, 'Matti');
    assert.equal(card.gen1.calibrationsSinceDownload, 3);
    const [c] = card.gen1.calibrations!;
    assert.equal(c!.purpose, 'periodic_inspection');
    assert.equal(c!.vin, 'WDB9634031L123456');
    assert.equal(c!.kConstant, 8000);
    assert.equal(c!.tyreCircumferenceMm, 800);
    assert.equal(c!.newOdometerKm, 100005);
    assert.equal(c!.vuSerialNumber, '12345-0125-0102');
    assert.equal(c!.sensorSerialNumber, '');
  });
});

describe('hostile and invalid records', () => {
  it('reads each byte of the activity ring at most once', () => {
    // Every record claims the whole ring, so a reader that follows the lengths keeps wrapping.
    const ring = new Uint8Array(2400);
    for (let i = 0; i < ring.length; i += 2) ring.set([0x09, 0x60], i);
    const data = new Uint8Array(4 + ring.length);
    data.set([0, 0, 0, 2]);
    data.set(ring, 4);
    assert.ok(parseDriverActivity(data).length <= 1);
  });

  it('drops a change whose minute is past the end of the day', () => {
    assert.equal(decodeChange(1440, 'card'), null);
    assert.equal(decodeChange(1439, 'card')!.time, '23:59');
  });

  it('reads the c bit as crew or as manual entry by card status and source', () => {
    const cardOut = 0x4000 | 0x2000 | (2 << 11) | 60;
    assert.deepEqual([decodeChange(cardOut, 'card')!.crew, decodeChange(cardOut, 'card')!.manual], [false, true]);
    assert.deepEqual([decodeChange(0x4000 | 60, 'card')!.crew, decodeChange(0x4000 | 60, 'card')!.manual], [true, false]);
    assert.equal(decodeChange(cardOut, 'vu')!.crew, true);
    assert.equal(decodeChange(cardOut, 'vu')!.manual, undefined);
  });

  it('refuses a BCD date that is not on the calendar', () => {
    const date = (...b: number[]) => new ByteReader(Uint8Array.from(b)).date();
    assert.equal(date(0x20, 0x23, 0x02, 0x30), null);
    assert.equal(date(0x20, 0x23, 0x13, 0x01), null);
    assert.equal(date(0x00, 0x00, 0x00, 0x00), null);
    assert.equal(date(0x20, 0x24, 0x02, 0x29), '2024-02-29');
  });
});

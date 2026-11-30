// Checks the parser against the golden JSON produced by way-platform/tachograph-go (MIT)
// for the same card downloads. See test/fixtures/way-platform/LICENSE.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { dayIntervals, daySummary, parseDriverCard, ParseError, type CardApplicationData } from '../src/index.ts';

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
      day.changes.map((c) => [c.minute, c.activity, c.slot, c.crew, c.cardInserted]),
      g.activityChangeInfo.map((c: any) => [
        c.timeOfChangeMinutes,
        { BREAK_REST: 'rest', AVAILABILITY: 'availability', WORK: 'work', DRIVING: 'driving' }[c.activity as string],
        c.slot === 'DRIVER_SLOT' ? 'driver' : 'co-driver',
        c.crew,
        c.inserted,
      ]),
    );
  });

  const veh = golden(dir, 'VEHICLES_USED', gen);
  const gv = rotate(veh.records, veh.newestRecordIndex).filter((v: any) => v.vehicleFirstUse || v.vehicleLastUse);
  assert.equal(app.vehicles?.length, gv.length);
  app.vehicles!.forEach((v, i) => {
    assert.equal(v.odometerBeginKm, gv[i].vehicleOdometerBeginKm);
    assert.equal(v.odometerEndKm, gv[i].vehicleOdometerEndKm);
    assert.equal(v.firstUse, gv[i].vehicleFirstUse);
    assert.equal(v.registration?.number, gv[i].vehicleRegistration.number.value);
    if (gen === 2) assert.equal(v.vin, gv[i].vehicleIdentificationNumber);
  });

  const pl = golden(dir, 'PLACES', gen);
  const gp = rotate(pl.records, pl.newestRecordIndex).filter((p: any) => p.entryTime || p.vehicleOdometerKm);
  assert.equal(app.places?.length, gp.length);
  app.places!.forEach((p, i) => {
    assert.equal(p.time, gp[i].entryTime ?? null);
    assert.equal(p.odometerKm, gp[i].vehicleOdometerKm);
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

describe('errors', () => {
  it('rejects vehicle unit downloads', () => {
    assert.throws(() => parseDriverCard(new Uint8Array([0x76, 0x01, 0x00])), ParseError);
  });
  it('rejects truncated files', () => {
    const bytes = readFileSync(join(root, '005', 'card.ddd'));
    assert.throws(() => parseDriverCard(bytes.subarray(0, 300)), ParseError);
  });
});

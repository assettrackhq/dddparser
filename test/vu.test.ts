// Checks the vehicle unit parser against the golden JSON produced by way-platform/tachograph-go (MIT)
// for the same downloads. The .ddd files are rebuilt by assemble_vu.py from the Go record testdata.
// See test/fixtures/way-platform/LICENSE.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { dayIntervals, daySummary } from '../src/activity.ts';
import { ParseError } from '../src/reader.ts';
import {
  parseVehicleUnit,
  slotActivityDay,
  type VehicleUnitDownload,
  type VuActivityDay,
  type VuTransfer,
} from '../src/vu.ts';

const root = join(import.meta.dirname, 'fixtures', 'way-platform');

/* eslint-disable @typescript-eslint/no-explicit-any */
function load(dir: string): Uint8Array {
  return readFileSync(join(root, dir, 'vu.ddd'));
}

function golden(dir: string, name: string): any {
  return JSON.parse(readFileSync(join(root, dir, `${name}.golden.json`), 'utf8'));
}

function speedBlocks(dir: string): any {
  return JSON.parse(readFileSync(join(root, dir, 'detailed-speed.first-blocks.json'), 'utf8'));
}

function at<T>(items: readonly T[], i: number): T {
  const v = items[i];
  assert.ok(v !== undefined, `no item at index ${i}`);
  return v;
}

const ACTIVITY_NAMES: Record<string, string> = {
  BREAK_REST: 'rest',
  AVAILABILITY: 'availability',
  WORK: 'work',
  DRIVING: 'driving',
};

// Annex 1C EventFaultRecordPurpose; the Go enum names code 4 "most serious in last 10 days".
const EVENT_PURPOSES: Record<string, string> = {
  LAST_IN_LAST_10_DAYS: 'last_in_last_10_days',
  FIVE_LONGEST_IN_LAST_365_DAYS: 'one_of_5_longest_in_365_days',
  MOST_SERIOUS_IN_LAST_10_DAYS: 'most_serious_in_last_5_days',
};

const EVENT_TYPES: Record<string, string> = {
  GENERAL_LAST_CARD_SESSION_NOT_CORRECTLY_CLOSED: 'last_card_session_not_correctly_closed',
  GENERAL_VEHICLE_MOTION_CONFLICT: 'vehicle_motion_conflict',
  GENERAL_TIME_CONFLICT_GNSS_VS_VU: 'time_conflict_gnss_vs_vu',
  SENSOR_SEC_NO_FURTHER_DETAILS: 'sensor_security_breach',
};

const SLOT_STATUS: Record<string, string> = {
  NO_CARD: 'no_card',
  DRIVER_CARD_INSERTED: 'driver_card',
  WORKSHOP_CARD_INSERTED: 'workshop_card',
  CONTROL_CARD_INSERTED: 'control_card',
  COMPANY_CARD_INSERTED: 'company_card',
};

function ymd(d: { year: number; month: number; day: number } | undefined): string | null {
  return d ? `${String(d.year).padStart(4, '0')}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}` : null;
}

function checkOverview(vu: VehicleUnitDownload, g: any): void {
  const o = vu.overview;
  assert.ok(o);
  assert.equal(o.vin, g.vehicleIdentificationNumber.value);
  assert.equal(o.currentDateTime, g.currentDateTime);
  assert.deepEqual(o.downloadablePeriod, { begin: g.downloadablePeriod.minTime, end: g.downloadablePeriod.maxTime });
  assert.equal(o.cardSlotsStatus.driver, SLOT_STATUS[g.driverSlotCard]);
  assert.equal(o.cardSlotsStatus.codriver, SLOT_STATUS[g.coDriverSlotCard]);
  const last = at<any>(g.downloadActivities, g.downloadActivities.length - 1);
  assert.equal(o.lastDownload?.time, last.downloadingTime);
  assert.equal(o.lastDownload?.companyName, last.companyOrWorkshopName.value);
  assert.equal(o.companyLocks.length, (g.companyLocks ?? []).length);
  assert.equal(o.controlActivities.length, (g.controlActivities ?? []).length);
}

function checkDay(day: VuActivityDay, g: any): void {
  assert.equal(day.date, g.dateOfDay.slice(0, 10));
  assert.equal(day.odometerMidnightKm, g.odometerMidnightKm);
  assert.equal(day.changes.length, g.activityChanges.length);
  g.activityChanges.forEach((gc: any, i: number) => {
    const c = at(day.changes, i);
    assert.equal(c.minute, gc.timeOfChangeMinutes);
    assert.equal(c.activity, ACTIVITY_NAMES[gc.activity]);
    assert.equal(c.slot, gc.slot === 'DRIVER_SLOT' ? 'driver' : 'co-driver');
    assert.equal(c.crew, gc.crew);
    assert.equal(c.cardInserted, gc.inserted);
  });
  const goldenSessions: any[] = g.cardIwData ?? [];
  assert.equal(day.sessions.length, goldenSessions.length);
  goldenSessions.forEach((gs, i) => {
    const s = at(day.sessions, i);
    assert.equal(s.insertionTime, gs.cardInsertionTime ?? null);
    assert.equal(s.withdrawalTime, gs.cardWithdrawalTime ?? null);
    assert.equal(s.odometerInsertionKm, gs.odometerAtInsertionKm ?? null);
    assert.equal(s.odometerWithdrawalKm, gs.odometerAtWithdrawalKm ?? null);
    assert.equal(s.slot, gs.cardSlotNumber === 'CO_DRIVER_SLOT' ? 'co-driver' : 'driver');
    assert.equal(s.cardExpiry, ymd(gs.cardExpiryDate));
    assert.equal(s.manualInput, gs.manualInputFlag ?? false);
  });
}

describe('vehicle unit download, gen1', () => {
  const vu = parseVehicleUnit(load('vu-000'));
  const days = vu.activities;

  it('reads every transfer', () => {
    assert.equal(vu.generation, 'gen1');
    assert.deepEqual(vu.warnings, []);
    assert.deepEqual(
      vu.transfers.map((t) => [t.trep, t.name]),
      [
        [0x01, 'overview'],
        ...Array.from({ length: 6 }, () => [0x02, 'activities']),
        [0x03, 'events_and_faults'],
        [0x04, 'detailed_speed'],
        [0x05, 'technical_data'],
      ],
    );
  });

  it('decodes the overview', () => {
    checkOverview(vu, golden('vu-000', '000-OVERVIEW_GEN1'));
    assert.equal(vu.overview?.registration?.nation, null);
    assert.equal(vu.overview?.mscaCertificate?.length, 194);
    assert.equal(vu.overview?.vuCertificate?.length, 194);
  });

  it('decodes activity days', () => {
    assert.equal(days.length, 6);
    checkDay(at(days, 0), golden('vu-000', '001-ACTIVITIES_GEN1'));
    checkDay(at(days, 1), golden('vu-000', '002-ACTIVITIES_GEN1'));
    assert.deepEqual(
      days.map((d) => d.date),
      ['2025-09-07', '2025-09-08', '2025-09-09', '2025-09-10', '2025-09-11', '2025-09-12'],
    );
    const day = at(days, 1);
    assert.equal(day.places.length, 2);
    assert.equal(at(day.places, 0).entryType, 'begin');
    assert.equal(at(day.places, 0).country, 'FIN');
    assert.equal(at(day.places, 0).gnss, undefined);
    assert.equal(day.presenceCounter, null);
  });

  it('derives the distance from the previous midnight odometer', () => {
    // 2025-09-08 has 3h of driving, 2025-09-09 none: the midnight odometer closes the day.
    assert.equal(at(days, 1).distanceKm, 371633 - 371532);
    assert.equal(at(days, 2).distanceKm, 0);
    assert.equal(at(days, 3).distanceKm, 371768 - 371633);
  });

  it('decodes events and faults', () => {
    const g = golden('vu-000', '007-EVENTS_AND_FAULTS_GEN1');
    const e = vu.eventsAndFaults;
    assert.ok(e);
    assert.equal(e.events.length, g.events.length);
    assert.equal(e.faults.length, 0);
    assert.equal(at(e.events, 0).type, 'driving_without_appropriate_card');
    assert.equal(at(e.events, 0).begin, g.events[0].beginTime);
    assert.equal(at(e.events, 0).end, g.events[0].endTime);
    assert.equal(at(e.events, 0).similarEvents, g.events[0].similarEventsNumber);
    assert.equal(at(e.events, 0).driverCardBegin, null);
    assert.equal(e.overspeedControl?.overspeedCount, g.overspeedingControl.numberOfOverspeedSinceLastControl ?? 0);
    assert.equal(e.timeAdjustments.length, g.timeAdjustments.length);
    assert.equal(at(e.timeAdjustments, 0).workshopName, g.timeAdjustments[0].workshopName.value);
    assert.equal(at(e.timeAdjustments, 0).workshopAddress, g.timeAdjustments[0].workshopAddress.value);
  });

  it('decodes detailed speed blocks', () => {
    const g = speedBlocks('vu-000').speedBlocks;
    assert.equal(vu.detailedSpeed.length, 1440);
    g.forEach((gb: any, i: number) => {
      assert.equal(at(vu.detailedSpeed, i).begin, gb.beginDate);
      assert.equal(at(vu.detailedSpeed, i).speedsKmh.length, 60);
      assert.deepEqual(at(vu.detailedSpeed, i).speedsKmh.slice(0, gb.speedsKmh.length), gb.speedsKmh);
    });
  });

  it('decodes technical data', () => {
    const g = golden('vu-000', '009-TECHNICAL_DATA_GEN1');
    const t = vu.technicalData;
    assert.ok(t);
    assert.equal(t.identification?.softwareInstallationDate, g.vuIdentification.softwareIdentification.softwareInstallationDate);
    assert.equal(t.identification?.manufacturingDate, g.vuIdentification.manufacturingDate);
    assert.equal(t.identification?.approvalNumber, g.vuIdentification.approvalNumber.value);
    assert.equal(t.identification?.partNumber, g.vuIdentification.partNumber.value);
    assert.equal(t.pairedSensors.length, 1);
    assert.equal(at(t.pairedSensors, 0).approvalNumber, g.pairedSensor.approvalNumber.value);
    assert.equal(at(t.pairedSensors, 0).pairingDate, g.pairedSensor.pairingDate);
    assert.equal(t.calibrations.length, g.calibrationRecords.length);
    g.calibrationRecords.forEach((gc: any, i: number) => {
      const c = at(t.calibrations, i);
      assert.equal(c.workshopCardExpiry, ymd(gc.workshopCardExpiryDate));
      assert.equal(c.wConstant, gc.wVehicleCharacteristicConstant);
      assert.equal(c.kConstant, gc.kConstantOfRecordingEquipment);
      assert.equal(c.tyreCircumferenceMm, Math.round(gc.lTyreCircumferenceEighthsMm / 8));
      assert.equal(c.tyreSize, gc.tyreSize.value);
      assert.equal(c.authorisedSpeedKmh, gc.authorisedSpeedKmh);
      assert.equal(c.oldOdometerKm, gc.oldOdometerValueKm);
      assert.equal(c.newOdometerKm, gc.newOdometerValueKm);
      assert.equal(c.oldTime, gc.oldTimeValue);
      assert.equal(c.newTime, gc.newTimeValue);
      assert.equal(c.nextCalibrationDate, gc.nextCalibrationDate.slice(0, 10));
    });
    // The Go golden numbers the purposes differently; these follow Annex 1C (CalibrationPurpose).
    assert.deepEqual(
      t.calibrations.slice(0, 4).map((c) => c.purpose),
      ['activation', 'first_installation', 'installation', 'periodic_inspection'],
    );
  });

  it('keeps the signed bytes and the signature of every transfer', () => {
    checkFraming(load('vu-000'), vu.transfers, 'gen1');
    for (const t of vu.transfers) assert.equal(t.signature?.length, 128);
  });

  it('works with dayIntervals and daySummary per slot', () => {
    const day = at(days, 1);
    const driver = slotActivityDay(day, 'driver');
    assert.ok(driver.changes.length > 0);
    assert.ok(driver.changes.every((c) => c.slot === 'driver'));
    const intervals = dayIntervals(driver);
    assert.equal(at(intervals, 0).start, 0);
    assert.equal(at(intervals, intervals.length - 1).end, 1440);
    const summary = daySummary(driver);
    assert.equal(summary.rest + summary.availability + summary.work + summary.driving, 1440);
  });
});

describe('vehicle unit download, gen1 files 001 and 002', () => {
  for (const dir of ['vu-001', 'vu-002']) {
    it(`${dir} matches the golden files`, () => {
      const vu = parseVehicleUnit(load(dir));
      assert.equal(vu.generation, 'gen1');
      assert.deepEqual(vu.warnings, []);
      checkOverview(vu, golden(dir, '000-OVERVIEW_GEN1'));
      checkDay(at(vu.activities, 1), golden(dir, '002-ACTIVITIES_GEN1'));
      const g = golden(dir, '007-EVENTS_AND_FAULTS_GEN1');
      assert.equal(vu.eventsAndFaults?.events.length, g.events.length);
      assert.equal(vu.eventsAndFaults?.faults.length, (g.faults ?? []).length);
      assert.equal(vu.technicalData?.calibrations.length, golden(dir, '009-TECHNICAL_DATA_GEN1').calibrationRecords.length);
      checkFraming(load(dir), vu.transfers, 'gen1');
    });
  }
});

describe('vehicle unit download, gen2 v2', () => {
  const vu = parseVehicleUnit(load('vu-004'));

  it('reads every transfer', () => {
    assert.equal(vu.generation, 'gen2v2');
    assert.deepEqual(vu.warnings, []);
    assert.deepEqual(
      vu.transfers.map((t) => t.trep),
      [0x31, 0x32, 0x32, 0x32, 0x33, 0x34, 0x35],
    );
    assert.ok(vu.transfers.every((t) => t.generation === 'gen2v2'));
    checkFraming(load('vu-004'), vu.transfers, 'gen2');
  });

  it('decodes the overview', () => {
    checkOverview(vu, golden('vu-004', '000-OVERVIEW_GEN2_V2'));
    // Both fixtures' nation bytes are anonymised and the Go golden names them differently (PORTUGAL for 0x2a,
    // CZECH_REPUBLIC for 0x0f); the expected values here follow the Annex 1B table in codes.ts.
    assert.equal(vu.overview?.registration?.nation, 'RSM');
    assert.equal(vu.overview?.mscaCertificate, null);
  });

  it('decodes activity days with positions', () => {
    assert.equal(vu.activities.length, 3);
    checkDay(at(vu.activities, 0), golden('vu-004', '001-ACTIVITIES_GEN2_V2'));
    checkDay(at(vu.activities, 2), golden('vu-004', '003-ACTIVITIES_GEN2_V2'));

    const g = golden('vu-004', '001-ACTIVITIES_GEN2_V2');
    const day = at(vu.activities, 0);
    assert.equal(day.places.length, g.places.length);
    assert.equal(at(day.places, 0).entryType, 'begin');
    assert.equal(at(day.places, 0).country, 'FIN');
    assert.equal(at(day.places, 0).odometerKm, g.places[0].vehicleOdometerKm);
    assert.equal(at(day.places, 0).gnss?.timestamp, g.places[0].entryGnssPlaceRecord.timestamp);
    assert.equal(at(day.places, 0).gnss?.accuracy, g.places[0].entryGnssPlaceRecord.gnssAccuracy);
    // 60100 / 24560 are DDMM.M x 10: 60 degrees 10.0 minutes, 24 degrees 56.0 minutes.
    assert.equal(at(day.places, 0).gnss?.latitude, 60.166667);
    assert.equal(at(day.places, 0).gnss?.longitude, 24.933333);

    const gnss = day.gnssAccumulatedDriving ?? [];
    assert.equal(gnss.length, g.gnssAccumulatedDriving.length);
    assert.equal(at(gnss, 0).time, g.gnssAccumulatedDriving[0].timeStamp);
    assert.equal(at(gnss, 0).odometerKm, g.gnssAccumulatedDriving[0].vehicleOdometerKm);
    assert.equal(at(gnss, 0).position.accuracy, g.gnssAccumulatedDriving[0].gnssPlaceAuthRecord.gnssAccuracy);
    assert.equal(at(gnss, 0).position.authenticated, true);
    assert.equal(at(gnss, 0).driverCard, null);

    assert.deepEqual(day.borderCrossings, []);
    assert.deepEqual(day.loadUnloadOperations, []);
    assert.equal(at(day.sessions, 0).previousVehicle?.generation, 2);
  });

  it('decodes events', () => {
    const g = golden('vu-004', '004-EVENTS_AND_FAULTS_GEN2_V2');
    const e = vu.eventsAndFaults;
    assert.ok(e);
    assert.equal(e.events.length, g.events.length);
    assert.equal(e.faults.length, 0);
    g.events.forEach((ge: any, i: number) => {
      const ev = at(e.events, i);
      assert.equal(ev.type, EVENT_TYPES[ge.eventType]);
      assert.equal(ev.purpose, EVENT_PURPOSES[ge.recordPurpose]);
      assert.equal(ev.begin, ge.beginTime);
      assert.equal(ev.end, ge.endTime);
      assert.equal(ev.similarEvents, ge.similarEventsNumber);
    });
    assert.equal(e.overspeedControl?.overspeedCount, 0);
    assert.deepEqual(e.overspeedEvents, []);
  });

  it('decodes detailed speed', () => {
    const g = speedBlocks('vu-004');
    assert.equal(vu.detailedSpeed.length, g.blockCount);
    g.speedBlocks.forEach((gb: any, i: number) => {
      assert.equal(at(vu.detailedSpeed, i).begin, gb.beginDate);
      assert.deepEqual(at(vu.detailedSpeed, i).speedsKmh.slice(0, gb.speedsKmh.length), gb.speedsKmh);
    });
    assert.equal(at(vu.detailedSpeed, 0).begin, '2026-03-10T02:01:00Z');
    assert.deepEqual(at(vu.detailedSpeed, 0).speedsKmh.slice(0, 2), [76, 76]);
    assert.deepEqual(at(vu.detailedSpeed, 1).speedsKmh.slice(0, 2), [84, 84]);
  });

  it('decodes technical data', () => {
    const g = golden('vu-004', '006-TECHNICAL_DATA_GEN2_V2');
    const t = vu.technicalData;
    assert.ok(t);
    assert.equal(t.identification?.softwareVersion, g.vuIdentification.softwareIdentification.softwareVersion.value);
    assert.equal(t.identification?.softwareInstallationDate, '2025-09-10T13:10:18Z');
    assert.equal(t.identification?.manufacturingDate, g.vuIdentification.manufacturingDate);
    assert.equal(t.identification?.approvalNumber, g.vuIdentification.approvalNumber.value);
    assert.equal(t.pairedSensors.length, g.pairedSensors.length);
    assert.equal(at(t.pairedSensors, 0).approvalNumber, g.pairedSensors[0].approvalNumber.value);
    assert.equal(at(t.pairedSensors, 0).pairingDate, '2025-11-28T05:56:36Z');
    assert.equal(t.calibrations.length, g.calibrationRecords.length);
    const c = at(t.calibrations, 0);
    const gc = g.calibrationRecords[0];
    assert.equal(c.wConstant, gc.wVehicleCharacteristicConstant);
    assert.equal(c.kConstant, gc.kConstantOfRecordingEquipment);
    assert.equal(c.tyreCircumferenceMm, Math.round(gc.lTyreCircumferenceEighthsMm / 8));
    assert.equal(c.authorisedSpeedKmh, gc.authorisedSpeedKmh);
    assert.equal(c.oldOdometerKm, gc.oldOdometerValueKm);
    assert.equal(c.newOdometerKm, gc.newOdometerValueKm);
    assert.equal(c.oldTime, gc.oldTimeValue);
    assert.equal(c.newTime, gc.newTimeValue);
    assert.equal(c.registration?.nation, 'E');
  });
});

describe('vehicle unit download, gen2 v2 with 96 days', () => {
  const vu = parseVehicleUnit(load('vu-003'));

  it('reads all transfers and days', () => {
    assert.equal(vu.generation, 'gen2v2');
    assert.deepEqual(vu.warnings, []);
    assert.equal(vu.transfers.length, 100);
    assert.equal(vu.activities.length, 96);
    assert.equal(vu.detailedSpeed.length, speedBlocks('vu-003').blockCount);
    checkFraming(load('vu-003'), vu.transfers, 'gen2');
  });

  it('matches the golden files', () => {
    checkOverview(vu, golden('vu-003', '000-OVERVIEW_GEN2_V2'));
    checkDay(at(vu.activities, 0), golden('vu-003', '001-ACTIVITIES_GEN2_V2'));
    checkDay(at(vu.activities, 49), golden('vu-003', '050-ACTIVITIES_GEN2_V2'));
    checkDay(at(vu.activities, 95), golden('vu-003', '096-ACTIVITIES_GEN2_V2'));
    assert.equal(vu.eventsAndFaults?.events.length, golden('vu-003', '097-EVENTS_AND_FAULTS_GEN2_V2').events.length);
    assert.equal(vu.technicalData?.calibrations.length, golden('vu-003', '099-TECHNICAL_DATA_GEN2_V2').calibrationRecords.length);
  });
});

describe('vehicle unit download, gen2 version 1 layout', () => {
  // Record array: recordType, recordSize (u16), noOfRecords (u16), records.
  const array = (type: number, size: number, ...records: number[][]): number[] => [
    type, size >> 8, size & 0xff, records.length >> 8, records.length & 0xff, ...records.flat(),
  ];
  const text = (s: string, n: number): number[] => [...Buffer.from(s.padEnd(n), 'latin1')];
  const cert = (n: number): number[] => Array.from({ length: 205 }, () => n);
  const overview = [
    0x76, 0x21,
    ...array(0x04, 205, cert(1)),
    ...array(0x0f, 205, cert(2)),
    ...array(0x0a, 17, text('WDBN16ZZ2BY261236', 17)),
    ...array(0x0b, 14, [0x01, ...text('VS TCO 40', 13)]), // VehicleRegistrationNumber: no nation in v1
    ...array(0x03, 4, [0x5d, 0x19, 0xe4, 0x4a]),
    ...array(0x13, 8, [0x5c, 0x85, 0xa5, 0x00, 0x5d, 0x19, 0xda, 0xcc]),
    ...array(0x02, 1, [0x00]),
    ...array(0x14, 59),
    ...array(0x10, 99),
    ...array(0x11, 32),
    ...array(0x08, 2, [0xaa, 0xbb]),
  ];
  // Technical data of version 1 has seven arrays: identification, paired sensors, external GNSS,
  // calibrations, cards, ITS consents, power supply interruptions.
  const technical = [
    0x76, 0x25,
    ...array(0x19, 126),
    ...array(0x20, 28),
    ...array(0x21, 28),
    ...array(0x0c, 222),
    ...array(0x0e, 45),
    ...array(0x17, 20, Array(20).fill(0)),
    ...array(0x1f, 87),
    ...array(0x08, 2, [0xcc, 0xdd]),
  ];
  const file = Uint8Array.from([...overview, ...technical]);
  const vu = parseVehicleUnit(file);

  it('reads the registration without a nation and the seven technical data arrays', () => {
    assert.deepEqual(vu.warnings, []);
    assert.equal(vu.generation, 'gen2');
    assert.deepEqual(vu.overview?.registration, { nation: null, number: 'VS TCO 40' });
    assert.equal(vu.overview?.vin, 'WDBN16ZZ2BY261236');
    assert.deepEqual(vu.transfers.map((t) => t.name), ['overview', 'technical_data']);
    assert.deepEqual(vu.technicalData?.calibrations, []);
  });

  it('leaves the certificate arrays out of the signed overview data', () => {
    checkFraming(file, vu.transfers, 'gen2');
    assert.equal(vu.transfers[0]!.signedData[0], 0x0a);
    assert.equal(vu.overview?.mscaCertificate?.[0], 1);
  });
});

describe('vehicle unit download, damaged input', () => {
  const full = load('vu-000');
  const parsed = parseVehicleUnit(full);

  /** Offset of the n-th transfer (0-based) in the file. */
  function offsetOf(n: number): number {
    let off = 0;
    for (const t of parsed.transfers.slice(0, n)) off += 2 + (t.trep === 1 ? 2 * 194 : 0) + t.signedData.length + 128;
    return off;
  }

  it('keeps earlier transfers when a transfer is truncated', () => {
    const vu = parseVehicleUnit(full.subarray(0, offsetOf(3) + 40));
    assert.equal(vu.transfers.length, 3);
    assert.ok(vu.overview);
    assert.equal(vu.activities.length, 2);
    assert.equal(vu.warnings.length, 1);
    assert.match(vu.warnings[0]!, /activities transfer \(TREP 0x02\)/);
    assert.equal(vu.incomplete, vu.warnings[0]);
  });

  it('keeps earlier transfers when the signature is cut off', () => {
    const vu = parseVehicleUnit(full.subarray(0, offsetOf(2) + 2 + at(parsed.transfers, 2).signedData.length + 100));
    assert.equal(vu.transfers.length, 2);
    assert.equal(vu.warnings.length, 1);
  });

  it('keeps earlier transfers when a gen2 transfer is truncated', () => {
    const gen2 = load('vu-004');
    const vu = parseVehicleUnit(gen2.subarray(0, gen2.length - 500));
    assert.equal(vu.transfers.length, 6);
    assert.ok(vu.technicalData === null);
    assert.equal(vu.detailedSpeed.length, 1440);
    assert.equal(vu.warnings.length, 1);
  });

  it('stops at an unknown transfer type and warns', () => {
    const extra = new Uint8Array([0x76, 0x7f, 1, 2, 3]);
    const data = new Uint8Array(offsetOf(3) + extra.length);
    data.set(full.subarray(0, offsetOf(3)));
    data.set(extra, offsetOf(3));
    const vu = parseVehicleUnit(data);
    assert.equal(vu.transfers.length, 3);
    assert.equal(vu.warnings.length, 1);
    assert.match(vu.warnings[0]!, /Unknown transfer type 0x7f/);
  });

  it('warns about trailing bytes that are not a transfer', () => {
    const vu = parseVehicleUnit(Uint8Array.of(...full, 0, 0, 0));
    assert.equal(vu.transfers.length, 10);
    assert.equal(vu.warnings.length, 1);
    assert.match(vu.warnings[0]!, /not a transfer/);
  });

  it('accepts an ArrayBuffer', () => {
    const copy = full.slice();
    const vu = parseVehicleUnit(copy.buffer);
    assert.equal(vu.transfers.length, 10);
  });

  it('throws ParseError for data that is not a vehicle unit download', () => {
    const card = readFileSync(join(root, '000', 'card.ddd'));
    assert.throws(() => parseVehicleUnit(card), ParseError);
    assert.throws(() => parseVehicleUnit(new Uint8Array(0)), ParseError);
  });

  it('throws ParseError when not even the first transfer can be read', () => {
    assert.throws(() => parseVehicleUnit(full.subarray(0, 300)), ParseError);
    assert.throws(() => parseVehicleUnit(Uint8Array.of(0x76, 0x7f, 0, 0)), ParseError);
    assert.throws(() => parseVehicleUnit(Uint8Array.of(0x76)), ParseError);
  });
});

/**
 * The transfers must account for every byte of the file: `0x76 <TREP>`, the signed data and the signature
 * (gen2: plus the 5-byte header of the signature array, and the overview's certificate arrays) follow each
 * other without gaps.
 */
const readUInt16 = (b: Uint8Array, o: number): number => (b[o]! << 8) | b[o + 1]!;

function checkFraming(file: Uint8Array, transfers: VuTransfer[], kind: 'gen1' | 'gen2'): void {
  let off = 0;
  for (const t of transfers) {
    assert.equal(file[off], 0x76);
    assert.equal(file[off + 1], t.trep);
    off += 2;
    // The overview signature does not cover its two certificates (gen1) or certificate arrays (gen2).
    if (kind === 'gen1' && t.trep === 1) off += 2 * 194;
    if (kind === 'gen2' && (t.trep & 0x0f) === 1) {
      for (let i = 0; i < 2; i++) off += 5 + readUInt16(file, off + 1) * readUInt16(file, off + 3);
    }
    assert.equal(Buffer.compare(file.subarray(off, off + t.signedData.length), t.signedData), 0);
    off += t.signedData.length;
    if (kind === 'gen2') off += 5;
    // The anonymised gen2 fixtures carry empty signature arrays, which are reported as null.
    const signature = t.signature ?? new Uint8Array(0);
    assert.equal(Buffer.compare(file.subarray(off, off + signature.length), signature), 0);
    off += signature.length;
  }
  assert.equal(off, file.length);
}

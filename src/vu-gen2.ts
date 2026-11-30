// Gen2 vehicle unit transfers (TREP 0x21-0x25 and gen2 v2 0x31-0x35). A transfer is a sequence of record
// arrays (recordType u8, recordSize u16, noOfRecords u16, then the records) ending with a signature array.
// The arrays come in a fixed order per transfer type, so they are told apart by position, not by recordType.
// Ported in part from way-platform/tachograph-go (MIT, Copyright (c) 2025 Way Data Technologies Oy).

import type { SpecificCondition } from './card.ts';
import { ByteReader } from './reader.ts';
import { datePart, decodeChange, km, slotStatus } from './vu-common.ts';
import {
  readBorderCrossing,
  readCalibration,
  readCompanyLock,
  readControlActivity,
  readDownload,
  readEventFault,
  readGnssRecord,
  readIdentification,
  readLoadUnload,
  readOverspeedControl,
  readOverspeedEvent,
  readPlace,
  readSensor,
  readSession,
  readSpecificCondition,
  readSpeedBlock,
  readTimeAdjustment,
} from './vu-records.ts';
import type {
  VuActivityDay,
  VuCalibration,
  VuDetailedSpeedBlock,
  VuEventsAndFaults,
  VuOverview,
  VuTechnicalData,
} from './vu-types.ts';

export interface RecordArray {
  recordType: number;
  recordSize: number;
  noOfRecords: number;
  /** noOfRecords × recordSize bytes. */
  data: Uint8Array;
}

export interface Gen2Frame {
  arrays: RecordArray[];
  /** All arrays before the signature array. */
  signedData: Uint8Array;
  /** Data of the signature array, null when empty. */
  signature: Uint8Array | null;
}

/** Number of record arrays before the signature array, per transfer kind (1 overview ... 5 technical data). */
export function gen2ArrayCount(kind: number, v2: boolean): number {
  switch (kind) {
    case 1:
      return 10;
    case 2:
      return v2 ? 9 : 7;
    case 3:
      return 5;
    case 4:
      return 1;
    default:
      return v2 ? 6 : 3;
  }
}

function readRecordArray(r: ByteReader): RecordArray {
  const recordType = r.u8();
  const recordSize = r.u16();
  const noOfRecords = r.u16();
  return { recordType, recordSize, noOfRecords, data: r.raw(recordSize * noOfRecords) };
}

/** Reads `count` record arrays followed by the signature array. Throws ParseError when the data is truncated. */
export function readGen2Frame(r: ByteReader, count: number): Gen2Frame {
  const start = r.offset;
  const arrays: RecordArray[] = [];
  for (let i = 0; i < count; i++) arrays.push(readRecordArray(r));
  const signedEnd = r.offset;
  const sig = readRecordArray(r);
  return {
    arrays,
    signedData: r.bytes.slice(start, signedEnd),
    signature: sig.data.length > 0 ? sig.data.slice() : null,
  };
}

/** Each record is decoded from its own slice, so a short record fails instead of reading its neighbour. */
function records<T>(a: RecordArray | undefined, fn: (r: ByteReader, size: number) => T | null): T[] {
  const out: T[] = [];
  if (!a) return out;
  for (let i = 0; i < a.noOfRecords; i++) {
    const rec = a.data.subarray(i * a.recordSize, (i + 1) * a.recordSize);
    const v = fn(new ByteReader(rec), a.recordSize);
    if (v !== null) out.push(v);
  }
  return out;
}

function first<T>(a: RecordArray | undefined, fn: (r: ByteReader, size: number) => T | null): T | null {
  return records(a, fn)[0] ?? null;
}

function certificate(a: RecordArray | undefined): Uint8Array | null {
  return a && a.data.length > 0 ? a.data.slice() : null;
}

/** TREP 0x21 / 0x31. */
export function parseGen2Overview(arrays: RecordArray[]): VuOverview {
  const [msca, vuCert, vin, vrn, now, period, slots, download, locks, controls] = arrays;
  const p = first(period, (r) => ({ begin: r.time(), end: r.time() }));
  const status = first(slots, (r) => r.u8()) ?? 0;
  const downloads = records(download, (r) => readDownload(r, true));
  return {
    vin: first(vin, (r) => r.ia5(17)) ?? '',
    registration: first(vrn, (r) => r.vehicleRegistration()),
    currentDateTime: first(now, (r) => r.time()),
    downloadablePeriod: p ?? { begin: null, end: null },
    cardSlotsStatus: { driver: slotStatus(status & 0x0f), codriver: slotStatus(status >> 4) },
    lastDownload: downloads[downloads.length - 1] ?? null,
    companyLocks: records(locks, (r) => readCompanyLock(r, true)),
    controlActivities: records(controls, (r) => readControlActivity(r, true)),
    mscaCertificate: certificate(msca),
    vuCertificate: certificate(vuCert),
  };
}

/** TREP 0x22 / 0x32: one day. */
export function parseGen2Activities(arrays: RecordArray[], v2: boolean): VuActivityDay {
  const [date, odometer, sessions, changes, places, gnss, conditions, borders, loads] = arrays;
  const gen = v2 ? 'gen2v2' : 'gen2';
  const specificConditions: SpecificCondition[] = records(conditions, (r) => readSpecificCondition(r));
  const day: VuActivityDay = {
    date: datePart(first(date, (r) => r.time())),
    presenceCounter: null,
    distanceKm: 0,
    odometerMidnightKm: first(odometer, (r) => km(r)),
    changes: records(changes, (r) => decodeChange(r.u16())),
    sessions: records(sessions, (r) => readSession(r, true)),
    places: records(places, (r) => readPlace(r, gen)),
    specificConditions,
    gnssAccumulatedDriving: records(gnss, (r) => readGnssRecord(r, gen)),
  };
  if (v2) {
    day.borderCrossings = records(borders, (r) => readBorderCrossing(r));
    day.loadUnloadOperations = records(loads, (r) => readLoadUnload(r));
  }
  return day;
}

/** TREP 0x23 / 0x33. */
export function parseGen2Events(arrays: RecordArray[]): VuEventsAndFaults {
  const [faults, events, control, overspeeds, adjustments] = arrays;
  return {
    faults: records(faults, (r) => readEventFault(r, true, false)),
    events: records(events, (r) => readEventFault(r, true, true)),
    overspeedControl: first(control, (r) => readOverspeedControl(r)),
    overspeedEvents: records(overspeeds, (r) => readOverspeedEvent(r, true)),
    timeAdjustments: records(adjustments, (r) => readTimeAdjustment(r, true)),
  };
}

/** TREP 0x24 / 0x34. */
export function parseGen2DetailedSpeed(arrays: RecordArray[]): VuDetailedSpeedBlock[] {
  return records(arrays[0], (r) => readSpeedBlock(r));
}

/** TREP 0x25 / 0x35. */
export function parseGen2Technical(arrays: RecordArray[], v2: boolean): VuTechnicalData {
  const [identification, sensors] = arrays;
  const gnss = v2 ? arrays[2] : undefined;
  const calibration = v2 ? arrays[3] : arrays[2];
  const calibrations: VuCalibration[] = records(calibration, (r, size) => readCalibration(r, size));
  return {
    identification: first(identification, (r) => readIdentification(r, true)),
    pairedSensors: records(sensors, (r) => readSensor(r, true)),
    gnssFacilities: records(gnss, (r) => readSensor(r, true)),
    calibrations,
  };
}

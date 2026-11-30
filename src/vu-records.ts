// Record decoders shared by the gen1 and gen2 vehicle unit parsers. Gen2 records differ from gen1 mainly by
// 19-byte card numbers (the card generation is appended) and, for newer records, by extra fields.
// Ported in part from way-platform/tachograph-go (MIT, Copyright (c) 2025 Way Data Technologies Oy).

import type { SpecificCondition } from './card.ts';
import { eventFaultType, placeEntryType, specificConditionType } from './codes.ts';
import type { ByteReader } from './reader.ts';
import {
  controlType,
  dateOrTime,
  km,
  readCard,
  readGnss,
  readGnssAuth,
  readSerial,
} from './vu-common.ts';
import type {
  VuBorderCrossing,
  VuCalibration,
  VuCardSession,
  VuCompanyLock,
  VuControlActivity,
  VuDetailedSpeedBlock,
  VuDownloadRecord,
  VuEventFault,
  VuGeneration,
  VuGnssRecord,
  VuIdentification,
  VuLoadUnload,
  VuOverspeedControl,
  VuOverspeedEvent,
  VuPlace,
  VuSeal,
  VuSensor,
  VuTimeAdjustment,
} from './vu-types.ts';

/** CardIWRecord: 129 bytes in gen1, 131 in gen2 (19-byte card number, previous vehicle with generation). */
export function readSession(r: ByteReader, gen2: boolean): VuCardSession {
  const surname = r.text(35);
  const firstNames = r.text(35);
  const card = readCard(r, gen2);
  const cardExpiry = r.date();
  const insertionTime = r.time();
  const odometerInsertionKm = km(r);
  const slot = r.u8() === 1 ? 'co-driver' : 'driver';
  const withdrawalTime = r.time();
  const odometerWithdrawalKm = km(r);
  const registration = r.vehicleRegistration();
  const previousWithdrawal = r.time();
  const generation = gen2 ? r.u8() : undefined;
  const manualInput = r.u8() !== 0;
  let previousVehicle: VuCardSession['previousVehicle'] = null;
  if (registration || previousWithdrawal) {
    previousVehicle = { registration, withdrawalTime: previousWithdrawal };
    if (generation !== undefined) previousVehicle.generation = generation;
  }
  return {
    surname,
    firstNames,
    card,
    cardExpiry,
    insertionTime,
    odometerInsertionKm,
    slot,
    withdrawalTime,
    odometerWithdrawalKm,
    previousVehicle,
    manualInput,
  };
}

/** Place record: card number + PlaceRecord (10) [+ GNSSPlaceRecord (11, gen2) or GNSSPlaceAuthRecord (12, gen2 v2)]. */
export function readPlace(r: ByteReader, gen: VuGeneration): VuPlace {
  const card = readCard(r, gen !== 'gen1');
  const place: VuPlace = {
    card,
    time: r.time(),
    entryType: placeEntryType(r.u8()),
    country: r.nation(),
    region: r.u8(),
    odometerKm: km(r),
  };
  if (gen === 'gen2') place.gnss = readGnss(r);
  if (gen === 'gen2v2') place.gnss = readGnssAuth(r);
  return place;
}

/** GNSSAccumulatedDrivingRecord: timestamp, both card numbers, position, odometer. */
export function readGnssRecord(r: ByteReader, gen: VuGeneration): VuGnssRecord {
  const time = r.time();
  const driverCard = readCard(r, true);
  const codriverCard = readCard(r, true);
  const position = gen === 'gen2v2' ? readGnssAuth(r) : readGnss(r);
  return { time, driverCard, codriverCard, position, odometerKm: km(r) };
}

export function readBorderCrossing(r: ByteReader): VuBorderCrossing {
  const driverCard = readCard(r, true);
  const codriverCard = readCard(r, true);
  const countryLeft = r.nation();
  const countryEntered = r.nation();
  const position = readGnssAuth(r);
  return { driverCard, codriverCard, countryLeft, countryEntered, position, odometerKm: km(r) };
}

const OPERATIONS = ['unknown_0', 'load', 'unload', 'load_unload'] as const;

export function readLoadUnload(r: ByteReader): VuLoadUnload {
  const time = r.time();
  const code = r.u8();
  const driverCard = readCard(r, true);
  const codriverCard = readCard(r, true);
  const position = readGnssAuth(r);
  return {
    time,
    operation: OPERATIONS[code] ?? `unknown_${code}`,
    driverCard,
    codriverCard,
    position,
    odometerKm: km(r),
  };
}

/** SpecificConditionRecord: timestamp (4) + type (1). Empty records are skipped. */
export function readSpecificCondition(r: ByteReader): SpecificCondition | null {
  const time = r.time();
  const code = r.u8();
  if (!time && code === 0) return null;
  return { time, type: specificConditionType(code) };
}

const PURPOSES = [
  'one_of_10_most_recent',
  'longest_in_last_10_days',
  'one_of_5_longest_in_365_days',
  'last_in_last_10_days',
  'most_serious_in_last_5_days',
  'one_of_5_most_serious_in_365_days',
  'first_after_last_calibration',
  'active_or_ongoing',
];

function purpose(code: number): string {
  return PURPOSES[code] ?? `unknown_${code}`;
}

/**
 * Event or fault record: type, purpose, begin, end and the card numbers of both slots at begin and end.
 * Events add the number of similar events; gen2 events may carry manufacturer specific data after it.
 */
export function readEventFault(r: ByteReader, gen2: boolean, isEvent: boolean): VuEventFault {
  const typeCode = r.u8();
  const e: VuEventFault = {
    type: eventFaultType(typeCode),
    typeCode,
    purpose: purpose(r.u8()),
    begin: r.time(),
    end: r.time(),
    driverCardBegin: readCard(r, gen2),
    codriverCardBegin: readCard(r, gen2),
    driverCardEnd: readCard(r, gen2),
    codriverCardEnd: readCard(r, gen2),
  };
  if (isEvent) e.similarEvents = r.u8();
  return e;
}

export function readOverspeedControl(r: ByteReader): VuOverspeedControl {
  return { lastControlTime: r.time(), firstOverspeedSince: r.time(), overspeedCount: r.u8() };
}

export function readOverspeedEvent(r: ByteReader, gen2: boolean): VuOverspeedEvent {
  const typeCode = r.u8();
  return {
    type: eventFaultType(typeCode),
    typeCode,
    purpose: purpose(r.u8()),
    begin: r.time(),
    end: r.time(),
    maxSpeedKmh: r.u8(),
    averageSpeedKmh: r.u8(),
    card: readCard(r, gen2),
    similarEvents: r.u8(),
  };
}

export function readTimeAdjustment(r: ByteReader, gen2: boolean): VuTimeAdjustment {
  return {
    oldTime: r.time(),
    newTime: r.time(),
    workshopName: r.text(35),
    workshopAddress: r.text(35),
    workshopCard: readCard(r, gen2),
  };
}

/** VuDownloadActivityData: downloading time, card number of the company, company name. */
export function readDownload(r: ByteReader, gen2: boolean): VuDownloadRecord | null {
  const time = r.time();
  const card = readCard(r, gen2);
  const companyName = r.text(35);
  return time ? { time, card, companyName } : null;
}

export function readCompanyLock(r: ByteReader, gen2: boolean): VuCompanyLock {
  return {
    lockIn: r.time(),
    lockOut: r.time(),
    companyName: r.text(35),
    companyAddress: r.text(35),
    companyCard: readCard(r, gen2),
  };
}

export function readControlActivity(r: ByteReader, gen2: boolean): VuControlActivity | null {
  const type = controlType(r.u8());
  const time = r.time();
  const controlCard = readCard(r, gen2);
  const downloadPeriodBegin = r.time();
  const downloadPeriodEnd = r.time();
  return time ? { type, time, controlCard, downloadPeriodBegin, downloadPeriodEnd } : null;
}

/** VuIdentification: 116 bytes in gen1, 124 in gen2 (16-character approval number). */
export function readIdentification(r: ByteReader, gen2: boolean): VuIdentification {
  return {
    manufacturerName: r.text(35),
    manufacturerAddress: r.text(35),
    partNumber: r.ia5(16),
    serialNumber: readSerial(r),
    softwareVersion: r.ia5(4),
    softwareInstallationDate: r.time(),
    manufacturingDate: r.time(),
    approvalNumber: r.ia5(gen2 ? 16 : 8),
  };
}

/** SensorPaired (20 bytes, gen2 28) and SensorExternalGNSSCoupled (28): serial, approval number, date. */
export function readSensor(r: ByteReader, gen2: boolean): VuSensor {
  return { serialNumber: readSerial(r), approvalNumber: r.ia5(gen2 ? 16 : 8), pairingDate: r.time() };
}

const CALIBRATION_PURPOSES: Record<number, string> = {
  0: 'reserved',
  1: 'activation',
  2: 'first_installation',
  3: 'installation',
  4: 'periodic_inspection',
  5: 'vrn_entry_by_company',
  6: 'time_adjustment_without_calibration',
};

const LOAD_TYPES = ['not_defined', 'goods', 'passengers'];

function readSeals(r: ByteReader): VuSeal[] {
  const seals: VuSeal[] = [];
  for (let i = 0; i < 5; i++) {
    const equipmentType = r.u8();
    const manufacturerCode = r.u16();
    const sealId = r.ia5(8);
    if (equipmentType || manufacturerCode || sealId) seals.push({ equipmentType, manufacturerCode, sealId });
  }
  return seals;
}

/**
 * VuCalibrationRecord. The layout is told apart by the record size: 167 bytes in gen1; 168 with a
 * 19-byte workshop card number; 222 or more add five seal records; 252 or more (gen2 v2) add the
 * serial numbers of the sensor, GNSS facility and remote communication facility, the load type and
 * the country of the last border crossing.
 */
export function readCalibration(r: ByteReader, size: number): VuCalibration {
  const gen2Card = size >= 168 && size < 222;
  const code = r.u8();
  const c: VuCalibration = {
    purpose: CALIBRATION_PURPOSES[code] ?? `unknown_${code}`,
    workshopName: r.text(35),
    workshopAddress: r.text(35),
    workshopCard: readCard(r, gen2Card),
    workshopCardExpiry: dateOrTime(r),
    vin: r.ia5(17),
    registration: r.vehicleRegistration(),
    wConstant: r.u16(),
    kConstant: r.u16(),
    tyreCircumferenceMm: Math.round(r.u16() / 8),
    tyreSize: r.ia5(15),
    authorisedSpeedKmh: r.u8(),
    oldOdometerKm: km(r),
    newOdometerKm: km(r),
    oldTime: r.time(),
    newTime: r.time(),
    nextCalibrationDate: dateOrTime(r),
  };
  if (size >= 252) {
    c.sensorSerialNumber = readSerial(r);
    c.gnssSerialNumber = readSerial(r);
    c.remoteCommunicationSerialNumber = readSerial(r);
    c.seals = readSeals(r);
    const loadType = r.u8();
    c.loadType = LOAD_TYPES[loadType] ?? `unknown_${loadType}`;
    c.country = r.nation();
    c.countryTimestamp = r.time();
  } else if (size >= 222) {
    c.seals = readSeals(r);
  }
  return c;
}

/** One detailed speed block: begin time (4) + 60 one-second speeds. */
export function readSpeedBlock(r: ByteReader): VuDetailedSpeedBlock {
  const begin = r.time();
  const speedsKmh: number[] = [];
  for (let i = 0; i < 60; i++) speedsKmh.push(r.u8());
  return { begin, speedsKmh };
}

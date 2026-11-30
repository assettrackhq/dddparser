// Driver card download file (.ddd): a sequence of
//   FID (2 bytes) | appendix (1 byte: 0 = Gen1 data, 1 = Gen1 signature, 2 = Gen2 data, 3 = Gen2 signature)
//   | length (2 bytes) | data
// as defined in Annex 1C, Appendix 7 (data downloading protocols), section 3.

import { parseDriverActivity, type ActivityDay } from './activity.ts';
import { eventFaultType, placeEntryType, specificConditionType, type PlaceEntryType } from './codes.ts';
import { ByteReader, ParseError } from './reader.ts';

export type Generation = 1 | 2;

export const FID = {
  ICC: 0x0002,
  IC: 0x0005,
  APPLICATION_IDENTIFICATION: 0x0501,
  EVENTS_DATA: 0x0502,
  FAULTS_DATA: 0x0503,
  DRIVER_ACTIVITY_DATA: 0x0504,
  VEHICLES_USED: 0x0505,
  PLACES: 0x0506,
  CURRENT_USAGE: 0x0507,
  CONTROL_ACTIVITY_DATA: 0x0508,
  CARD_DOWNLOAD: 0x050e,
  IDENTIFICATION: 0x0520,
  DRIVING_LICENCE_INFO: 0x0521,
  SPECIFIC_CONDITIONS: 0x0522,
  VEHICLE_UNITS_USED: 0x0523,
  GNSS_PLACES: 0x0524,
  APPLICATION_IDENTIFICATION_V2: 0x0525,
} as const;

export interface RawFile {
  fid: number;
  generation: Generation;
  signature: boolean;
  data: Uint8Array;
}

export interface VehicleRegistration {
  nation: string | null;
  number: string;
}

export interface Identification {
  issuingNation: string | null;
  /** Full 16-character card number: 14-character driver id + replacement index + renewal index. */
  cardNumber: string;
  driverId: string;
  issuingAuthority: string;
  issueDate: string | null;
  validFrom: string | null;
  expiryDate: string | null;
  surname: string;
  firstNames: string;
  /** "YYYY-MM-DD". */
  birthDate: string | null;
  preferredLanguage: string;
}

export interface DrivingLicence {
  issuingAuthority: string;
  issuingNation: string | null;
  number: string;
}

export interface EventOrFault {
  type: string;
  typeCode: number;
  begin: string | null;
  end: string | null;
  vehicle: VehicleRegistration | null;
}

export interface VehicleUsed {
  odometerBeginKm: number;
  odometerEndKm: number;
  firstUse: string | null;
  lastUse: string | null;
  registration: VehicleRegistration | null;
  vuDataBlockCounter: number | null;
  /** Gen2 only. */
  vin?: string;
}

export interface GnssPoint {
  timestamp: string | null;
  accuracy: number;
  /** Decimal degrees. Null when the position is unknown (0x7FFFFF). */
  latitude: number | null;
  longitude: number | null;
}

export interface Place {
  time: string | null;
  entryType: PlaceEntryType;
  country: string | null;
  region: number;
  odometerKm: number;
  /** Gen2 only. */
  gnss?: GnssPoint;
}

export interface GnssPlace {
  time: string | null;
  position: GnssPoint;
  odometerKm: number;
}

export interface VehicleUnitUsed {
  time: string | null;
  manufacturerCode: number;
  deviceId: number;
  softwareVersion: string;
}

export interface CurrentUsage {
  sessionOpenTime: string | null;
  vehicle: VehicleRegistration | null;
}

export interface ControlActivity {
  /** Bit flags of ControlType: card download, VU download, printing, display, roadside calibration check. */
  type: { cardDownload: boolean; vuDownload: boolean; printing: boolean; display: boolean; calibrationCheck: boolean };
  time: string | null;
  controlCardNumber: string;
  vehicle: VehicleRegistration | null;
  downloadPeriodBegin: string | null;
  downloadPeriodEnd: string | null;
}

export interface SpecificCondition {
  time: string | null;
  type: string;
}

export interface CardApplicationData {
  identification?: Identification;
  drivingLicence?: DrivingLicence;
  lastDownload?: string | null;
  events?: EventOrFault[];
  faults?: EventOrFault[];
  activity?: ActivityDay[];
  vehicles?: VehicleUsed[];
  places?: Place[];
  currentUsage?: CurrentUsage | null;
  controlActivity?: ControlActivity | null;
  specificConditions?: SpecificCondition[];
  /** Gen2 only. */
  vehicleUnits?: VehicleUnitUsed[];
  /** Gen2 only. */
  gnssPlaces?: GnssPlace[];
}

export interface DriverCard {
  /** Highest generation present in the file. */
  generation: Generation;
  gen1: CardApplicationData;
  /** Present for Gen2 (smart tachograph) cards. */
  gen2?: CardApplicationData;
  /** Every file of the download, including signatures and certificates, for callers that need the raw bytes. */
  files: RawFile[];
}

/** Splits a .ddd file into its TLV records. */
export function readFiles(bytes: Uint8Array): RawFile[] {
  const r = new ByteReader(bytes);
  const files: RawFile[] = [];
  while (r.remaining > 0) {
    if (r.remaining < 5) throw new ParseError(`Trailing ${r.remaining} bytes at offset ${r.offset}`);
    const fid = r.u16();
    const appendix = r.u8();
    const length = r.u16();
    if (appendix > 3) throw new ParseError(`Invalid file type ${appendix} for FID 0x${hex(fid)} at offset ${r.offset - 3}`);
    files.push({ fid, generation: appendix < 2 ? 1 : 2, signature: appendix % 2 === 1, data: r.raw(length) });
  }
  return files;
}

/** Parses a driver card download (.ddd). Throws ParseError for vehicle unit downloads and malformed input. */
export function parseDriverCard(input: Uint8Array | ArrayBuffer): DriverCard {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes[0] === 0x76) {
    throw new ParseError('This is a vehicle unit download; only driver card files are supported for now');
  }
  const files = readFiles(bytes);
  if (!files.some((f) => f.fid === FID.IDENTIFICATION || f.fid === FID.DRIVER_ACTIVITY_DATA)) {
    throw new ParseError('Not a driver card file: no identification or activity data');
  }

  const gen1 = parseApplication(files.filter((f) => f.generation === 1 && !f.signature), 1);
  const gen2Files = files.filter((f) => f.generation === 2 && !f.signature);
  const card: DriverCard = { generation: gen2Files.length ? 2 : 1, gen1, files };
  if (gen2Files.length) card.gen2 = parseApplication(gen2Files, 2);
  return card;
}

function parseApplication(files: RawFile[], gen: Generation): CardApplicationData {
  const out: CardApplicationData = {};
  for (const { fid, data } of files) {
    if (data.length === 0) continue;
    const r = new ByteReader(data);
    switch (fid) {
      case FID.IDENTIFICATION:
        out.identification = parseIdentification(r);
        break;
      case FID.DRIVING_LICENCE_INFO:
        out.drivingLicence = {
          issuingAuthority: r.text(35),
          issuingNation: r.nation(),
          number: r.ia5(16),
        };
        break;
      case FID.CARD_DOWNLOAD:
        out.lastDownload = r.time();
        break;
      case FID.EVENTS_DATA:
        out.events = records(r, 24, readEventOrFault);
        break;
      case FID.FAULTS_DATA:
        out.faults = records(r, 24, readEventOrFault);
        break;
      case FID.DRIVER_ACTIVITY_DATA:
        out.activity = parseDriverActivity(data);
        break;
      case FID.VEHICLES_USED: {
        const newest = r.u16();
        out.vehicles = chronological(records(r, gen === 1 ? 31 : 48, (x) => readVehicle(x, gen), true), newest);
        break;
      }
      case FID.PLACES: {
        const newest = gen === 1 ? r.u8() : r.u16();
        out.places = chronological(records(r, gen === 1 ? 10 : 21, (x) => readPlace(x, gen), true), newest);
        break;
      }
      case FID.CURRENT_USAGE: {
        const sessionOpenTime = r.time();
        const vehicle = r.vehicleRegistration();
        out.currentUsage = sessionOpenTime || vehicle ? { sessionOpenTime, vehicle } : null;
        break;
      }
      case FID.CONTROL_ACTIVITY_DATA:
        out.controlActivity = readControlActivity(r);
        break;
      case FID.SPECIFIC_CONDITIONS: {
        if (gen === 2) r.skip(2); // conditionPointerNewestRecord
        out.specificConditions = records(r, 5, readSpecificCondition)
          .filter((c): c is SpecificCondition => c !== null)
          .sort((a, b) => (a.time ?? '').localeCompare(b.time ?? ''));
        break;
      }
      case FID.VEHICLE_UNITS_USED: {
        const newest = r.u16();
        out.vehicleUnits = chronological(records(r, 10, readVehicleUnit, true), newest);
        break;
      }
      case FID.GNSS_PLACES: {
        const newest = r.u16();
        out.gnssPlaces = chronological(records(r, 18, readGnssPlace, true), newest);
        break;
      }
    }
  }
  return out;
}

function parseIdentification(r: ByteReader): Identification {
  const issuingNation = r.nation();
  const driverId = r.ia5(14);
  const replacement = r.ia5(1);
  const renewal = r.ia5(1);
  return {
    issuingNation,
    cardNumber: driverId + replacement + renewal,
    driverId,
    issuingAuthority: r.text(35),
    issueDate: r.time(),
    validFrom: r.time(),
    expiryDate: r.time(),
    surname: r.text(35),
    firstNames: r.text(35),
    birthDate: r.date(),
    preferredLanguage: r.ia5(2),
  };
}

/**
 * Reads fixed-size records until the data ends. Empty slots are dropped unless `keepSlots` is set,
 * in which case they stay as null so that the newest-record pointer still indexes the array.
 */
function records<T>(r: ByteReader, size: number, read: (r: ByteReader) => T | null, keepSlots: true): (T | null)[];
function records<T>(r: ByteReader, size: number, read: (r: ByteReader) => T | null, keepSlots?: false): T[];
function records<T>(r: ByteReader, size: number, read: (r: ByteReader) => T | null, keepSlots = false): (T | null)[] {
  const out: (T | null)[] = [];
  while (r.remaining >= size) {
    const sub = new ByteReader(r.raw(size));
    const value = isBlank(sub.bytes) ? null : read(sub);
    if (value !== null || keepSlots) out.push(value);
  }
  return out;
}

/** Rotates a cyclic record buffer so that the record after `newest` comes first, and drops empty slots. */
function chronological<T>(slots: (T | null)[], newest: number): T[] {
  const pivot = newest + 1 <= slots.length ? newest + 1 : 0;
  return [...slots.slice(pivot), ...slots.slice(0, pivot)].filter((x): x is T => x !== null);
}

function isBlank(b: Uint8Array): boolean {
  return b.every((x) => x === 0x00) || b.every((x) => x === 0xff);
}

function readEventOrFault(r: ByteReader): EventOrFault | null {
  const typeCode = r.u8();
  const begin = r.time();
  const end = r.time();
  const vehicle = r.vehicleRegistration();
  if (!begin && !end) return null;
  return { type: eventFaultType(typeCode), typeCode, begin, end, vehicle };
}

function readVehicle(r: ByteReader, gen: Generation): VehicleUsed | null {
  const v: VehicleUsed = {
    odometerBeginKm: r.odometer(),
    odometerEndKm: r.odometer(),
    firstUse: r.time(),
    lastUse: r.time(),
    registration: r.vehicleRegistration(),
    vuDataBlockCounter: r.bcd(2),
  };
  if (gen === 2) v.vin = r.ia5(17);
  return v.firstUse || v.lastUse ? v : null;
}

/** GNSSPlaceRecord: timestamp (4), accuracy (1), latitude (3), longitude (3). */
function readGnss(r: ByteReader): GnssPoint {
  return { timestamp: r.time(), accuracy: r.u8(), latitude: geo(r.s24()), longitude: geo(r.s24()) };
}

/** GeoCoordinates are ±DDMM.M × 10 (e.g. 60100 = 60°10.0′). 0x7FFFFF means unknown. */
function geo(v: number): number | null {
  if (v === 0x7fffff) return null;
  const abs = Math.abs(v);
  const degrees = Math.floor(abs / 1000);
  const minutes = (abs % 1000) / 10;
  return Math.sign(v) * Math.round((degrees + minutes / 60) * 1e6) / 1e6;
}

function readPlace(r: ByteReader, gen: Generation): Place | null {
  const p: Place = {
    time: r.time(),
    entryType: placeEntryType(r.u8()),
    country: r.nation(),
    region: r.u8(),
    odometerKm: r.odometer(),
  };
  if (gen === 2) p.gnss = readGnss(r);
  return p;
}

function readGnssPlace(r: ByteReader): GnssPlace | null {
  const time = r.time();
  const position = readGnss(r);
  const odometerKm = r.odometer();
  return time ? { time, position, odometerKm } : null;
}

function readVehicleUnit(r: ByteReader): VehicleUnitUsed | null {
  const time = r.time();
  if (!time) return null;
  return { time, manufacturerCode: r.u8(), deviceId: r.u8(), softwareVersion: r.ia5(4) };
}

function readControlActivity(r: ByteReader): ControlActivity | null {
  const t = r.u8();
  const time = r.time();
  r.skip(1); // control card type
  const nation = r.nation();
  const number = r.ia5(16);
  const vehicle = r.vehicleRegistration();
  const downloadPeriodBegin = r.time();
  const downloadPeriodEnd = r.time();
  if (!time) return null;
  return {
    type: {
      cardDownload: (t & 0x80) !== 0,
      vuDownload: (t & 0x40) !== 0,
      printing: (t & 0x20) !== 0,
      display: (t & 0x10) !== 0,
      calibrationCheck: (t & 0x08) !== 0,
    },
    time,
    controlCardNumber: nation ? `${nation} ${number}` : number,
    vehicle,
    downloadPeriodBegin,
    downloadPeriodEnd,
  };
}

function readSpecificCondition(r: ByteReader): SpecificCondition | null {
  const time = r.time();
  const code = r.u8();
  if (!time && code === 0) return null;
  return { time, type: specificConditionType(code) };
}

function hex(n: number): string {
  return n.toString(16).padStart(4, '0');
}

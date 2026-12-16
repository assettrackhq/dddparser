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
  // Generation 2 version 2 (Regulation (EU) 2023/980).
  PLACES_AUTHENTICATION: 0x0526,
  GNSS_PLACES_AUTHENTICATION: 0x0527,
  BORDER_CROSSINGS: 0x0528,
  LOAD_UNLOAD_OPERATIONS: 0x0529,
  LOAD_TYPE_ENTRIES: 0x0530,
  // Workshop, control and company cards.
  WORKSHOP_CARD_DOWNLOAD: 0x0509,
  CALIBRATION: 0x050a,
  CONTROLLER_ACTIVITY_DATA: 0x050c,
  COMPANY_ACTIVITY_DATA: 0x050d,
  // Certificates.
  CARD_CERTIFICATE: 0xc100,
  CARD_SIGN_CERTIFICATE: 0xc101,
  CA_CERTIFICATE: 0xc108,
  LINK_CERTIFICATE: 0xc109,
} as const;

export type CardType = 'driver' | 'workshop' | 'control' | 'company';
const CARD_TYPES: Record<number, CardType> = { 1: 'driver', 2: 'workshop', 3: 'control', 4: 'company' };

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
  /**
   * Full 16-character card number. Driver cards: 14-character driver id + replacement index + renewal index.
   * Other cards: 13-character owner id + consecutive index + replacement index + renewal index.
   */
  cardNumber: string;
  /** Driver cards only; empty for other card types. */
  driverId: string;
  issuingAuthority: string;
  issueDate: string | null;
  validFrom: string | null;
  expiryDate: string | null;
  surname: string;
  firstNames: string;
  /** "YYYY-MM-DD". Driver cards only. */
  birthDate: string | null;
  preferredLanguage: string;
  /** Workshop, control body or company name and address (non-driver cards). */
  organisationName?: string;
  organisationAddress?: string;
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
  odometerBeginKm: number | null;
  /** Null while the vehicle is still in use (0xFFFFFF on the card). */
  odometerEndKm: number | null;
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
  /** Gen2 v2: whether the VU authenticated the position (Galileo OSNMA). */
  authenticated?: boolean | null;
}

export interface Place {
  time: string | null;
  entryType: PlaceEntryType;
  country: string | null;
  region: number;
  odometerKm: number | null;
  /** Gen2 only. */
  gnss?: GnssPoint;
}

export interface GnssPlace {
  time: string | null;
  position: GnssPoint;
  odometerKm: number | null;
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

/** Gen2 v2. */
export interface BorderCrossing {
  countryLeft: string | null;
  countryEntered: string | null;
  position: GnssPoint;
  odometerKm: number | null;
}

export type LoadUnloadOperationType = 'load' | 'unload' | 'load_unload' | `unknown_${number}`;

/** Gen2 v2. */
export interface LoadUnloadOperation {
  time: string | null;
  operation: LoadUnloadOperationType;
  position: GnssPoint;
  odometerKm: number | null;
}

/** Gen2 v2. */
export interface LoadTypeEntry {
  time: string | null;
  loadType: 'not_defined' | 'goods' | 'passengers' | `unknown_${number}`;
}

/** Workshop cards: a calibration performed with the card. */
export interface CardCalibration {
  purpose: string;
  vin: string;
  vehicle: VehicleRegistration | null;
  wConstant: number;
  kConstant: number;
  tyreCircumferenceMm: number;
  tyreSize: string;
  authorisedSpeedKmh: number;
  oldOdometerKm: number | null;
  newOdometerKm: number | null;
  oldTime: string | null;
  newTime: string | null;
  nextCalibrationDate: string | null;
  vuPartNumber: string;
  vuSerialNumber: string;
  sensorSerialNumber: string;
  /** Gen2. */
  gnssSerialNumber?: string;
  /** Gen2. */
  remoteCommunicationSerialNumber?: string;
}

export interface FullCardNumber {
  cardType: CardType | null;
  nation: string | null;
  number: string;
  /** Gen2 records only. */
  generation?: number;
}

/** Control cards: a control performed with the card. */
export interface ControllerActivity {
  type: ControlActivity['type'];
  time: string | null;
  controlledCard: FullCardNumber | null;
  vehicle: VehicleRegistration | null;
  downloadPeriodBegin: string | null;
  downloadPeriodEnd: string | null;
}

/** Company cards: a lock, unlock or download performed with the card. */
export interface CompanyActivity {
  type: 'card_download' | 'vu_download' | 'vu_lock_in' | 'vu_lock_out' | `unknown_${number}`;
  time: string | null;
  card: FullCardNumber | null;
  vehicle: VehicleRegistration | null;
  downloadPeriodBegin: string | null;
  downloadPeriodEnd: string | null;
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
  /** Gen2 v2 only. */
  borderCrossings?: BorderCrossing[];
  /** Gen2 v2 only. */
  loadUnloadOperations?: LoadUnloadOperation[];
  /** Gen2 v2 only. */
  loadTypeEntries?: LoadTypeEntry[];
  /** Workshop cards. */
  calibrations?: CardCalibration[];
  /** Workshop cards: calibrations since the last card download. */
  calibrationsSinceDownload?: number;
  /** Control cards. */
  controllerActivities?: ControllerActivity[];
  /** Company cards. */
  companyActivities?: CompanyActivity[];
}

export interface DriverCard {
  cardType: CardType;
  /** Highest generation present in the file. */
  generation: Generation;
  /** 2 when the card carries Gen2 version 2 data (border crossings, load/unload). Gen2 cards only. */
  gen2Version?: 1 | 2;
  gen1: CardApplicationData;
  /** Present for Gen2 (smart tachograph) cards. */
  gen2?: CardApplicationData;
  /** Every file of the download, including signatures and certificates, for callers that need the raw bytes. */
  files: RawFile[];
  /** Problems that did not stop parsing: truncated download, a malformed file that was skipped. */
  warnings: string[];
}

/** Any tachograph card download; `cardType` says which. */
export type Card = DriverCard;

/** Splits a .ddd file into its TLV records. */
export function readFiles(bytes: Uint8Array): RawFile[] {
  const { files, error } = readFilesLenient(bytes);
  if (error) throw new ParseError(error);
  return files;
}

/** Like readFiles, but returns the files read before the first framing error. */
function readFilesLenient(bytes: Uint8Array): { files: RawFile[]; error: string | null } {
  const r = new ByteReader(bytes);
  const files: RawFile[] = [];
  while (r.remaining > 0) {
    if (r.remaining < 5) return { files, error: `Trailing ${r.remaining} bytes at offset ${r.offset}` };
    const start = r.offset;
    const fid = r.u16();
    const appendix = r.u8();
    const length = r.u16();
    if (appendix > 3) return { files, error: `Invalid file type ${appendix} for FID 0x${hex(fid)} at offset ${start}` };
    if (length > r.remaining) {
      return { files, error: `File 0x${hex(fid)} at offset ${start} is truncated (${r.remaining} of ${length} bytes)` };
    }
    files.push({ fid, generation: appendix < 2 ? 1 : 2, signature: appendix % 2 === 1, data: r.raw(length) });
  }
  return { files, error: null };
}

/**
 * Parses a tachograph card download (.ddd): driver, workshop, control or company card, Gen1 and Gen2.
 * Throws ParseError for vehicle unit downloads and input that is not a card file. A malformed elementary
 * file or a truncated download does not throw: what could be read is returned and the problem is listed
 * in `warnings`.
 */
export function parseCard(input: Uint8Array | ArrayBuffer): Card {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes[0] === 0x76) {
    throw new ParseError('This is a vehicle unit download: use parseVehicleUnit');
  }
  const { files, error } = readFilesLenient(bytes);
  const warnings: string[] = error ? [error] : [];
  if (!files.some((f) => f.fid === FID.IDENTIFICATION || f.fid === FID.APPLICATION_IDENTIFICATION)) {
    throw new ParseError(error ?? 'Not a tachograph card file: no identification data');
  }

  const appId = files.find((f) => f.fid === FID.APPLICATION_IDENTIFICATION && !f.signature && f.data.length > 0);
  const cardType = (appId && CARD_TYPES[appId.data[0]!]) || 'driver';
  const gen1 = parseApplication(files.filter((f) => f.generation === 1 && !f.signature), 1, cardType, warnings);
  const gen2Files = files.filter((f) => f.generation === 2 && !f.signature);
  const card: Card = { cardType, generation: gen2Files.length ? 2 : 1, gen1, files, warnings };
  if (gen2Files.length) {
    card.gen2 = parseApplication(gen2Files, 2, cardType, warnings);
    card.gen2Version = gen2Files.some((f) => f.fid === FID.APPLICATION_IDENTIFICATION_V2) ? 2 : 1;
  }
  return card;
}

/** Same as parseCard; kept as the name most callers look for. */
export function parseDriverCard(input: Uint8Array | ArrayBuffer): DriverCard {
  return parseCard(input);
}

function parseApplication(files: RawFile[], gen: Generation, cardType: CardType, warnings: string[]): CardApplicationData {
  const out: CardApplicationData = {};
  const seen = new Set<number>();
  for (const { fid, data } of files) {
    // verifyCard fails a download that repeats a file; the first copy is kept so that nothing replaces signed data.
    if (seen.has(fid)) {
      warnings.push(`Gen${gen} file 0x${hex(fid)} appears more than once: the later copy was ignored`);
      continue;
    }
    seen.add(fid);
    if (data.length === 0) continue;
    try {
      parseFile(out, fid, data, gen, cardType);
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      warnings.push(`Gen${gen} file 0x${hex(fid)} skipped: ${why}`);
    }
  }
  mergeAuthentication(out, files);
  return out;
}

function parseFile(out: CardApplicationData, fid: number, data: Uint8Array, gen: Generation, cardType: CardType): void {
    const r = new ByteReader(data);
    switch (fid) {
      case FID.IDENTIFICATION:
        out.identification = parseIdentification(r, cardType);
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
      case FID.BORDER_CROSSINGS: {
        const newest = pointer(r, 17);
        out.borderCrossings = chronological(records(r, 17, readBorderCrossing, true), newest);
        break;
      }
      case FID.LOAD_UNLOAD_OPERATIONS: {
        const newest = pointer(r, 20);
        out.loadUnloadOperations = chronological(records(r, 20, readLoadUnload, true), newest);
        break;
      }
      case FID.LOAD_TYPE_ENTRIES: {
        const newest = pointer(r, 5);
        out.loadTypeEntries = chronological(records(r, 5, readLoadTypeEntry, true), newest);
        break;
      }
      case FID.WORKSHOP_CARD_DOWNLOAD:
        if (cardType === 'workshop') out.calibrationsSinceDownload = r.u16();
        break;
      case FID.CALIBRATION:
        out.calibrations = readCalibrations(r, gen);
        break;
      case FID.CONTROLLER_ACTIVITY_DATA: {
        const newest = r.u16();
        const size = gen === 1 ? 46 : 47;
        out.controllerActivities = chronological(records(r, size, (x) => readControllerActivity(x, gen), true), newest);
        break;
      }
      case FID.COMPANY_ACTIVITY_DATA: {
        const newest = r.u16();
        const size = gen === 1 ? 46 : 47;
        out.companyActivities = chronological(records(r, size, (x) => readCompanyActivity(x, gen), true), newest);
        break;
      }
    }
}

/**
 * Gen2 v2 cyclic buffers start with a newest-record pointer. The data dictionary declares it as an
 * INTEGER sized by the record count; real cards use 2 bytes, but 1-byte pointers have been seen, so the
 * width is inferred from the data length.
 */
function pointer(r: ByteReader, recordSize: number): number {
  return (r.remaining - 2) % recordSize === 0 ? r.u16() : r.u8();
}

/** CardIdentification (65 bytes) followed by the card holder identification for the card type. */
function parseIdentification(r: ByteReader, cardType: CardType): Identification {
  const issuingNation = r.nation();
  const id = r.ia5(cardType === 'driver' ? 14 : 13);
  const rest = r.ia5(cardType === 'driver' ? 2 : 3);
  const head = {
    issuingNation,
    cardNumber: id + rest,
    driverId: cardType === 'driver' ? id : '',
    issuingAuthority: r.text(35),
    issueDate: r.time(),
    validFrom: r.time(),
    expiryDate: r.time(),
  };
  if (cardType === 'driver') {
    return { ...head, surname: r.text(35), firstNames: r.text(35), birthDate: r.date(), preferredLanguage: r.ia5(2) };
  }
  const organisationName = r.text(35);
  const organisationAddress = r.text(35);
  if (cardType === 'company') {
    return { ...head, surname: '', firstNames: '', birthDate: null, preferredLanguage: r.ia5(2), organisationName, organisationAddress };
  }
  return {
    ...head,
    surname: r.text(35),
    firstNames: r.text(35),
    birthDate: null,
    preferredLanguage: r.ia5(2),
    organisationName,
    organisationAddress,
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

/** OdometerShort with 0xFFFFFF ("not yet known") as null. */
function km(r: ByteReader): number | null {
  const v = r.odometer();
  return v === 0xffffff ? null : v;
}

function readVehicle(r: ByteReader, gen: Generation): VehicleUsed | null {
  const v: VehicleUsed = {
    odometerBeginKm: km(r),
    odometerEndKm: km(r),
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
    odometerKm: km(r),
  };
  if (gen === 2) p.gnss = readGnss(r);
  return p;
}

function readGnssPlace(r: ByteReader): GnssPlace | null {
  const time = r.time();
  const position = readGnss(r);
  const odometerKm = km(r);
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
    type: controlType(t),
    time,
    controlCardNumber: nation ? `${nation} ${number}` : number,
    vehicle,
    downloadPeriodBegin,
    downloadPeriodEnd,
  };
}

/** GNSSPlaceAuthRecord: GNSSPlaceRecord (11) + PositionAuthenticationStatus (1). */
function readGnssAuth(r: ByteReader): GnssPoint {
  const p = readGnss(r);
  p.authenticated = authStatus(r.u8());
  return p;
}

function authStatus(v: number): boolean | null {
  return v === 1 ? true : v === 0 ? false : null;
}

function readBorderCrossing(r: ByteReader): BorderCrossing | null {
  const countryLeft = r.nation();
  const countryEntered = r.nation();
  const position = readGnssAuth(r);
  return { countryLeft, countryEntered, position, odometerKm: km(r) };
}

const OPERATIONS = ['unknown_0', 'load', 'unload', 'load_unload'] as const;

function readLoadUnload(r: ByteReader): LoadUnloadOperation | null {
  const time = r.time();
  const code = r.u8();
  const position = readGnssAuth(r);
  const operation: LoadUnloadOperationType = code >= 1 && code <= 3 ? OPERATIONS[code]! : `unknown_${code}`;
  return { time, operation, position, odometerKm: km(r) };
}

const LOAD_TYPES = ['not_defined', 'goods', 'passengers'] as const;

function readLoadTypeEntry(r: ByteReader): LoadTypeEntry | null {
  const time = r.time();
  const code = r.u8();
  return { time, loadType: LOAD_TYPES[code] ?? `unknown_${code}` };
}

/**
 * EF Places_Authentication / GNSS_Places_Authentication (Gen2 v2) hold one PlaceAuthStatusRecord /
 * GNSSAuthStatusADRecord (time 4 + status 1) per place; the status is copied onto the matching place.
 */
function mergeAuthentication(out: CardApplicationData, files: RawFile[]): void {
  const statuses = (fid: number): Map<string, boolean | null> => {
    const m = new Map<string, boolean | null>();
    const file = files.find((f) => f.fid === fid);
    if (!file || file.data.length < 2) return m;
    const r = new ByteReader(file.data);
    pointer(r, 5);
    while (r.remaining >= 5) {
      const t = r.time();
      const s = authStatus(r.u8());
      if (t) m.set(t, s);
    }
    return m;
  };
  const places = statuses(FID.PLACES_AUTHENTICATION);
  for (const p of out.places ?? []) if (p.gnss && p.time && places.has(p.time)) p.gnss.authenticated = places.get(p.time)!;
  const gnss = statuses(FID.GNSS_PLACES_AUTHENTICATION);
  for (const p of out.gnssPlaces ?? []) if (p.time && gnss.has(p.time)) p.position.authenticated = gnss.get(p.time)!;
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

/**
 * WorkshopCardCalibrationData: calibrationTotalNumber (2), calibrationPointerNewestRecord (1), records.
 * Gen1 records are 105 bytes. Gen2 appends GNSS and remote communication serial numbers and seal data,
 * Gen2 v2 a few more fields; the record size is inferred from the data length and only the common
 * part plus the two serial numbers are decoded.
 */
function readCalibrations(r: ByteReader, gen: Generation): CardCalibration[] {
  r.skip(2);
  const newest = r.u8();
  const sizes = gen === 1 ? [105] : [177, 183, 105];
  const size = sizes.find((s) => r.remaining % s === 0) ?? sizes[0]!;
  return chronological(records(r, size, (x) => readCalibration(x, size > 105)), newest);
}

function readCalibration(r: ByteReader, gen2: boolean): CardCalibration | null {
  const code = r.u8();
  const c: CardCalibration = {
    purpose: CALIBRATION_PURPOSES[code] ?? `unknown_${code}`,
    vin: r.ia5(17),
    vehicle: r.vehicleRegistration(),
    wConstant: r.u16(),
    kConstant: r.u16(),
    tyreCircumferenceMm: Math.round(r.u16() / 8),
    tyreSize: r.ia5(15),
    authorisedSpeedKmh: r.u8(),
    oldOdometerKm: km(r),
    newOdometerKm: km(r),
    oldTime: r.time(),
    newTime: r.time(),
    nextCalibrationDate: r.time(),
    vuPartNumber: r.ia5(16),
    vuSerialNumber: serial(r),
    sensorSerialNumber: serial(r),
  };
  if (gen2) {
    c.gnssSerialNumber = serial(r);
    c.remoteCommunicationSerialNumber = serial(r);
  }
  return c.newTime || c.vin ? c : null;
}

/** ExtendedSerialNumber: serialNumber (4), monthYear BCD (2), type (1), manufacturerCode (1). */
function serial(r: ByteReader): string {
  const b = r.raw(8);
  if (b.every((x) => x === 0 || x === 0xff)) return '';
  const n = ((b[0]! << 24) >>> 0) + (b[1]! << 16) + (b[2]! << 8) + b[3]!;
  const my = Array.from(b.subarray(4, 6), (x) => x.toString(16).padStart(2, '0')).join('');
  return `${n}-${my}-${b[6]!.toString(16).padStart(2, '0')}${b[7]!.toString(16).padStart(2, '0')}`;
}

/** FullCardNumber: cardType (1), issuing nation (1), card number (16); Gen2 adds the card generation (1). */
function readFullCardNumber(r: ByteReader, gen: Generation): FullCardNumber | null {
  const type = r.u8();
  const nation = r.nation();
  const number = r.ia5(16);
  const generation = gen === 2 ? r.u8() : undefined;
  if (!number && !nation) return null;
  const card: FullCardNumber = { cardType: CARD_TYPES[type] ?? null, nation, number };
  if (generation !== undefined) card.generation = generation;
  return card;
}

function controlType(t: number): ControlActivity['type'] {
  return {
    cardDownload: (t & 0x80) !== 0,
    vuDownload: (t & 0x40) !== 0,
    printing: (t & 0x20) !== 0,
    display: (t & 0x10) !== 0,
    calibrationCheck: (t & 0x08) !== 0,
  };
}

function readControllerActivity(r: ByteReader, gen: Generation): ControllerActivity | null {
  const t = r.u8();
  const time = r.time();
  const controlledCard = readFullCardNumber(r, gen);
  const vehicle = r.vehicleRegistration();
  const downloadPeriodBegin = r.time();
  const downloadPeriodEnd = r.time();
  if (!time) return null;
  return { type: controlType(t), time, controlledCard, vehicle, downloadPeriodBegin, downloadPeriodEnd };
}

const COMPANY_ACTIVITIES = ['unknown_0', 'card_download', 'vu_download', 'vu_lock_in', 'vu_lock_out'] as const;

function readCompanyActivity(r: ByteReader, gen: Generation): CompanyActivity | null {
  const code = r.u8();
  const time = r.time();
  const card = readFullCardNumber(r, gen);
  const vehicle = r.vehicleRegistration();
  const downloadPeriodBegin = r.time();
  const downloadPeriodEnd = r.time();
  if (!time) return null;
  const type: CompanyActivity['type'] = code >= 1 && code <= 4 ? COMPANY_ACTIVITIES[code]! : `unknown_${code}`;
  return { type, time, card, vehicle, downloadPeriodBegin, downloadPeriodEnd };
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

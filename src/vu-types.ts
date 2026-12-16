// Result types of the vehicle unit (VU) download parser.

import type { ActivityChange, ActivityDay } from './activity.ts';
import type {
  BorderCrossing,
  ControlActivity,
  FullCardNumber,
  LoadUnloadOperation,
  Place,
  SpecificCondition,
  VehicleRegistration,
} from './card.ts';

export type VuGeneration = 'gen1' | 'gen2' | 'gen2v2';

/** One `0x76 <TREP>` transfer of the download, with the parts a signature check needs. */
export interface VuTransfer {
  /** Transfer type (TREP): 0x00 interface version, 0x01-0x05 gen1, 0x21-0x25 gen2, 0x31-0x35 gen2 v2. */
  trep: number;
  generation: VuGeneration;
  /** "interface_version", "overview", "activities", "events_and_faults", "detailed_speed" or "technical_data". */
  name: string;
  /**
   * The bytes covered by the signature, without the leading `0x76 <TREP>`.
   * Gen1: the transfer data without the trailing 128-byte signature.
   * Gen2: all record arrays before the signature record array (headers included).
   */
  signedData: Uint8Array;
  /**
   * Gen1: the 128-byte RSA signature. Gen2: the data of the signature record array (the raw ECDSA
   * signature, without the 5-byte array header). Null for the interface version transfer.
   */
  signature: Uint8Array | null;
}

export type VuSlotStatus =
  | 'no_card'
  | 'driver_card'
  | 'workshop_card'
  | 'control_card'
  | 'company_card'
  | `unknown_${number}`;

export interface VuCardSession {
  /** Card holder name; empty for cards without a holder name. */
  surname: string;
  firstNames: string;
  card: FullCardNumber | null;
  cardExpiry: string | null;
  insertionTime: string | null;
  odometerInsertionKm: number | null;
  slot: 'driver' | 'co-driver';
  /** Null while the card is still inserted. */
  withdrawalTime: string | null;
  odometerWithdrawalKm: number | null;
  previousVehicle: {
    registration: VehicleRegistration | null;
    withdrawalTime: string | null;
    /** Gen2 only. */
    generation?: number;
  } | null;
  manualInput: boolean;
}

export interface VuPlace extends Place {
  card: FullCardNumber | null;
}

/** Gen2 GNSS accumulated driving position record. */
export interface VuGnssRecord {
  time: string | null;
  driverCard: FullCardNumber | null;
  codriverCard: FullCardNumber | null;
  position: NonNullable<Place['gnss']>;
  odometerKm: number | null;
}

/** Gen2 v2. */
export interface VuBorderCrossing extends BorderCrossing {
  driverCard: FullCardNumber | null;
  codriverCard: FullCardNumber | null;
}

/** Gen2 v2. */
export interface VuLoadUnload extends LoadUnloadOperation {
  driverCard: FullCardNumber | null;
  codriverCard: FullCardNumber | null;
}

/**
 * One downloaded day. `changes` holds the changes of both slots (each tagged with its slot); use
 * `slotActivityDay` to get an `ActivityDay` of one slot for `dayIntervals` / `daySummary`.
 */
export interface VuActivityDay extends ActivityDay {
  presenceCounter: null;
  /** Distance driven that day: this day's midnight odometer minus the previous day's (or the lowest odometer seen that day). */
  distanceKm: number;
  /** Odometer at the midnight that ends this day. */
  odometerMidnightKm: number | null;
  sessions: VuCardSession[];
  places: VuPlace[];
  specificConditions: SpecificCondition[];
  /** Gen2. */
  gnssAccumulatedDriving?: VuGnssRecord[];
  /** Gen2 v2. */
  borderCrossings?: VuBorderCrossing[];
  /** Gen2 v2. */
  loadUnloadOperations?: VuLoadUnload[];
}

export type { ActivityChange };

export interface VuDownloadRecord {
  time: string | null;
  card: FullCardNumber | null;
  companyName: string;
}

export interface VuCompanyLock {
  lockIn: string | null;
  lockOut: string | null;
  companyName: string;
  companyAddress: string;
  companyCard: FullCardNumber | null;
}

export interface VuControlActivity {
  type: ControlActivity['type'];
  time: string | null;
  controlCard: FullCardNumber | null;
  downloadPeriodBegin: string | null;
  downloadPeriodEnd: string | null;
}

export interface VuOverview {
  vin: string;
  registration: VehicleRegistration | null;
  currentDateTime: string | null;
  downloadablePeriod: { begin: string | null; end: string | null };
  cardSlotsStatus: { driver: VuSlotStatus; codriver: VuSlotStatus };
  /** The last download of the VU data (the last record when several are present). */
  lastDownload: VuDownloadRecord | null;
  companyLocks: VuCompanyLock[];
  controlActivities: VuControlActivity[];
  /** Raw certificates; null when absent. */
  mscaCertificate: Uint8Array | null;
  vuCertificate: Uint8Array | null;
}

export interface VuEventFault {
  type: string;
  typeCode: number;
  purpose: string;
  begin: string | null;
  end: string | null;
  driverCardBegin: FullCardNumber | null;
  codriverCardBegin: FullCardNumber | null;
  driverCardEnd: FullCardNumber | null;
  codriverCardEnd: FullCardNumber | null;
  /** Events only. */
  similarEvents?: number;
}

export interface VuOverspeedControl {
  lastControlTime: string | null;
  firstOverspeedSince: string | null;
  overspeedCount: number;
}

export interface VuOverspeedEvent {
  type: string;
  typeCode: number;
  purpose: string;
  begin: string | null;
  end: string | null;
  maxSpeedKmh: number;
  averageSpeedKmh: number;
  card: FullCardNumber | null;
  similarEvents: number;
}

export interface VuTimeAdjustment {
  oldTime: string | null;
  newTime: string | null;
  workshopName: string;
  workshopAddress: string;
  workshopCard: FullCardNumber | null;
}

export interface VuEventsAndFaults {
  faults: VuEventFault[];
  events: VuEventFault[];
  overspeedControl: VuOverspeedControl | null;
  overspeedEvents: VuOverspeedEvent[];
  timeAdjustments: VuTimeAdjustment[];
}

export interface VuDetailedSpeedBlock {
  begin: string | null;
  /** One value per second, 60 per block. */
  speedsKmh: number[];
}

export interface VuIdentification {
  manufacturerName: string;
  manufacturerAddress: string;
  partNumber: string;
  serialNumber: string;
  softwareVersion: string;
  softwareInstallationDate: string | null;
  manufacturingDate: string | null;
  approvalNumber: string;
}

/** Paired motion sensor or (gen2) coupled external GNSS facility. */
export interface VuSensor {
  serialNumber: string;
  approvalNumber: string;
  pairingDate: string | null;
}

export interface VuSeal {
  equipmentType: number;
  manufacturerCode: number;
  sealId: string;
}

export interface VuCalibration {
  purpose: string;
  workshopName: string;
  workshopAddress: string;
  workshopCard: FullCardNumber | null;
  /** "YYYY-MM-DD". */
  workshopCardExpiry: string | null;
  vin: string;
  registration: VehicleRegistration | null;
  wConstant: number;
  kConstant: number;
  tyreCircumferenceMm: number;
  tyreSize: string;
  authorisedSpeedKmh: number;
  oldOdometerKm: number | null;
  newOdometerKm: number | null;
  oldTime: string | null;
  newTime: string | null;
  /** "YYYY-MM-DD". */
  nextCalibrationDate: string | null;
  /** Gen2 (records of 222 bytes or more). */
  seals?: VuSeal[];
  /** Gen2 v2 (records of 252 bytes or more). */
  sensorSerialNumber?: string;
  gnssSerialNumber?: string;
  remoteCommunicationSerialNumber?: string;
  loadType?: string;
  country?: string | null;
  countryTimestamp?: string | null;
}

export interface VuTechnicalData {
  identification: VuIdentification | null;
  pairedSensors: VuSensor[];
  /** Gen2 v2. */
  gnssFacilities: VuSensor[];
  calibrations: VuCalibration[];
}

export interface VehicleUnitDownload {
  /** The highest generation among the parsed transfers. */
  generation: VuGeneration;
  overview: VuOverview | null;
  activities: VuActivityDay[];
  eventsAndFaults: VuEventsAndFaults | null;
  detailedSpeed: VuDetailedSpeedBlock[];
  technicalData: VuTechnicalData | null;
  transfers: VuTransfer[];
  /** Why parsing stopped before the end of the data, null when every byte was read. Verification fails while it is set. */
  incomplete: string | null;
  /** Problems met while parsing; everything that could be parsed is still returned. */
  warnings: string[];
}

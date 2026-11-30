export { parseCard, parseDriverCard, readFiles, FID } from './card.ts';
export type {
  BorderCrossing,
  Card,
  CardApplicationData,
  CardCalibration,
  CardType,
  CompanyActivity,
  ControllerActivity,
  FullCardNumber,
  LoadTypeEntry,
  LoadUnloadOperation,
  LoadUnloadOperationType,
  ControlActivity,
  CurrentUsage,
  DriverCard,
  DrivingLicence,
  EventOrFault,
  Generation,
  GnssPlace,
  GnssPoint,
  Identification,
  Place,
  RawFile,
  SpecificCondition,
  VehicleRegistration,
  VehicleUnitUsed,
  VehicleUsed,
} from './card.ts';
export { parseDriverActivity, dayIntervals, daySummary } from './activity.ts';
export type { ActivityChange, ActivityDay, ActivityInterval } from './activity.ts';
export type { Activity, PlaceEntryType } from './codes.ts';
export { ParseError } from './reader.ts';
export { analyzeDrivingTimes } from './compliance.ts';
export type {
  ActivityTotals,
  ComplianceReport,
  DayTotals,
  Infringement,
  InfringementSeverity,
  RestPeriod,
  WeekTotals,
} from './compliance.ts';
export { anonymize } from './anonymize.ts';
export type { AnonymizeOptions } from './anonymize.ts';
export { verifyCard, verifyVehicleUnit, ERCA_GEN1_ROOT_KEY, ERCA_GEN2_ROOT_CERTIFICATE } from './security/index.ts';
export type {
  CertificateInfo,
  CertificateRole,
  CertificateStep,
  GenerationReport,
  KeyIdentifier,
  SignedItemResult,
  VehicleUnitSignatureInput,
  VerificationReport,
  VerifyOptions,
} from './security/index.ts';
export { parseVehicleUnit, slotActivityDay } from './vu.ts';
export type {
  VehicleUnitDownload,
  VuActivityDay,
  VuCalibration,
  VuCardSession,
  VuDetailedSpeedBlock,
  VuEventsAndFaults,
  VuGeneration,
  VuOverview,
  VuPlace,
  VuTechnicalData,
  VuTransfer,
} from './vu.ts';

// Code tables from Regulation (EU) 2016/799, Annex 1C, Appendix 1.
// Nation codes follow the list maintained by the JRC interoperability laboratory
// (https://dtc.jrc.ec.europa.eu/dtc_nation_codes.php.html).

const NATIONS: Record<number, string> = {
  0x01: 'A', 0x02: 'AL', 0x03: 'AND', 0x04: 'ARM', 0x05: 'AZ', 0x06: 'B', 0x07: 'BG', 0x08: 'BIH',
  0x09: 'BY', 0x0a: 'CH', 0x0b: 'CY', 0x0c: 'CZ', 0x0d: 'D', 0x0e: 'DK', 0x0f: 'E', 0x10: 'EST',
  0x11: 'F', 0x12: 'FIN', 0x13: 'FL', 0x14: 'FO', 0x15: 'UK', 0x16: 'GE', 0x17: 'GR', 0x18: 'H',
  0x19: 'HR', 0x1a: 'I', 0x1b: 'IRL', 0x1c: 'IS', 0x1d: 'KZ', 0x1e: 'L', 0x1f: 'LT', 0x20: 'LV',
  0x21: 'M', 0x22: 'MC', 0x23: 'MD', 0x24: 'MK', 0x25: 'N', 0x26: 'NL', 0x27: 'P', 0x28: 'PL',
  0x29: 'RO', 0x2a: 'RSM', 0x2b: 'RUS', 0x2c: 'S', 0x2d: 'SK', 0x2e: 'SLO', 0x2f: 'TM', 0x30: 'TR',
  0x31: 'UA', 0x32: 'V', 0x35: 'SRB', 0x36: 'MNE', 0x38: 'KG', 0xfd: 'EC', 0xfe: 'WLD',
};

/** Distinguishing sign of the country (e.g. "FIN"), null for 0x00/0xFF, "#xx" for unknown codes. */
export function nationCode(n: number): string | null {
  if (n === 0x00 || n === 0xff) return null;
  return NATIONS[n] ?? `#${n.toString(16).padStart(2, '0')}`;
}

const EVENT_FAULT_TYPES: Record<number, string> = {
  0x00: 'general_event',
  0x01: 'insertion_of_non_valid_card',
  0x02: 'card_conflict',
  0x03: 'time_overlap',
  0x04: 'driving_without_appropriate_card',
  0x05: 'card_insertion_while_driving',
  0x06: 'last_card_session_not_correctly_closed',
  0x07: 'over_speeding',
  0x08: 'power_supply_interruption',
  0x09: 'motion_data_error',
  0x0a: 'vehicle_motion_conflict',
  0x0b: 'time_conflict_gnss_vs_vu',
  0x0c: 'communication_error_remote_communication_facility',
  0x0d: 'absence_of_position_information_from_gnss',
  0x0e: 'communication_error_external_gnss_facility',
  0x0f: 'gnss_anomaly',
  0x10: 'vu_security_breach',
  0x11: 'motion_sensor_authentication_failure',
  0x12: 'tachograph_card_authentication_failure',
  0x13: 'unauthorised_change_of_motion_sensor',
  0x14: 'card_data_input_integrity_error',
  0x15: 'stored_user_data_integrity_error',
  0x16: 'internal_data_transfer_error',
  0x17: 'unauthorised_case_opening',
  0x18: 'hardware_sabotage',
  0x19: 'tamper_detection_of_gnss',
  0x1a: 'external_gnss_facility_authentication_failure',
  0x1b: 'external_gnss_facility_certificate_expired',
  0x1c: 'inconsistency_between_motion_data_and_activity',
  0x20: 'sensor_security_breach',
  0x21: 'sensor_authentication_failure',
  0x22: 'sensor_stored_data_integrity_error',
  0x23: 'sensor_internal_data_transfer_error',
  0x24: 'sensor_unauthorised_case_opening',
  0x25: 'sensor_hardware_sabotage',
  0x30: 'recording_equipment_fault',
  0x31: 'vu_internal_fault',
  0x32: 'printer_fault',
  0x33: 'display_fault',
  0x34: 'downloading_fault',
  0x35: 'sensor_fault',
  0x36: 'internal_gnss_receiver_fault',
  0x37: 'external_gnss_facility_fault',
  0x38: 'remote_communication_facility_fault',
  0x39: 'its_interface_fault',
  0x3a: 'internal_sensor_fault',
  0x40: 'card_fault',
};

export function eventFaultType(n: number): string {
  return EVENT_FAULT_TYPES[n] ?? `unknown_0x${n.toString(16).padStart(2, '0')}`;
}

export type Activity = 'rest' | 'availability' | 'work' | 'driving';
export const ACTIVITIES: readonly Activity[] = ['rest', 'availability', 'work', 'driving'];

const ENTRY_TYPES = ['begin', 'end', 'begin_gnss', 'end_gnss', 'begin_its', 'end_its'] as const;
export type PlaceEntryType = (typeof ENTRY_TYPES)[number] | `unknown_${number}`;

export function placeEntryType(n: number): PlaceEntryType {
  return ENTRY_TYPES[n] ?? `unknown_${n}`;
}

const SPECIFIC_CONDITIONS: Record<number, string> = {
  0x01: 'out_of_scope_begin',
  0x02: 'out_of_scope_end',
  0x03: 'ferry_train_crossing_begin',
  0x04: 'ferry_train_crossing_end',
};

export function specificConditionType(n: number): string {
  return SPECIFIC_CONDITIONS[n] ?? `unknown_${n}`;
}

// KeyIdentifier decoding and small formatting helpers for certificate details.

import { nationCode } from '../codes.ts';
import { toHex } from './bytes.ts';
import type { KeyIdentifier } from './types.ts';

const EQUIPMENT_TYPES: Record<number, string> = {
  0: 'Member State CA',
  1: 'driver card',
  2: 'workshop card',
  3: 'control card',
  4: 'company card',
  5: 'manufacturing card',
  6: 'vehicle unit',
  7: 'motion sensor',
  8: 'GNSS facility',
  9: 'remote communication module',
  10: 'ITS interface module',
  13: 'ERCA',
  14: 'MSCA',
  17: 'driver card (sign)',
  18: 'workshop card (sign)',
  19: 'vehicle unit (sign)',
};

export function equipmentTypeName(type: number): string | null {
  return EQUIPMENT_TYPES[type] ?? null;
}

function bcd(b: number): number | null {
  const hi = b >> 4;
  const lo = b & 0x0f;
  return hi > 9 || lo > 9 ? null : hi * 10 + lo;
}

/** `authority` selects the layout: nation + key serial for ERCA/MSCA keys, serial + month + type + manufacturer for equipment. */
export function decodeKeyIdentifier(id: Uint8Array, authority: boolean): KeyIdentifier {
  const hex = toHex(id);
  if (authority) {
    return { hex, kind: 'authority', nation: nationCode(id[0]!), keySerial: id[4]! };
  }
  const month = bcd(id[4]!);
  const year = bcd(id[5]!);
  return {
    hex,
    kind: 'equipment',
    nation: null,
    serialNumber: ((id[0]! << 24) | (id[1]! << 16) | (id[2]! << 8) | id[3]!) >>> 0,
    manufactured: month !== null && year !== null && month >= 1 && month <= 12 ? `${2000 + year}-${String(month).padStart(2, '0')}` : null,
    equipmentType: id[6]!,
    manufacturerCode: id[7]!,
  };
}

export function describeKeyIdentifier(k: KeyIdentifier): string {
  return k.kind === 'authority' ? `${k.nation ?? '??'} key ${k.keySerial} (${k.hex})` : `equipment ${k.hex}`;
}

/** TimeReal (seconds since 1970) to ISO, null for 0 and 0xFFFFFFFF (unset). */
export function timeRealToIso(seconds: number): string | null {
  if (seconds === 0 || seconds === 0xffffffff) return null;
  return new Date(seconds * 1000).toISOString().replace('.000Z', 'Z');
}

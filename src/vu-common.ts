// Primitive decoders shared by the vehicle unit parsers.
// Ported in part from way-platform/tachograph-go (MIT, Copyright (c) 2025 Way Data Technologies Oy).

import type { ActivityChange } from './activity.ts';
import type { CardType, ControlActivity, FullCardNumber, GnssPoint } from './card.ts';
import { ACTIVITIES } from './codes.ts';
import type { ByteReader } from './reader.ts';
import type { VuSlotStatus } from './vu-types.ts';

const CARD_TYPES: Record<number, CardType> = { 1: 'driver', 2: 'workshop', 3: 'control', 4: 'company' };

/** OdometerShort: 0xFFFFFF means "not available". */
export function km(r: ByteReader): number | null {
  const v = r.odometer();
  return v === 0xffffff ? null : v;
}

/** GeoCoordinates are ±DDMM.M × 10 (e.g. 60100 = 60°10.0′). 0x7FFFFF means unknown. */
function geo(v: number): number | null {
  if (v === 0x7fffff) return null;
  const abs = Math.abs(v);
  const degrees = Math.floor(abs / 1000);
  const minutes = (abs % 1000) / 10;
  return Math.sign(v) * Math.round((degrees + minutes / 60) * 1e6) / 1e6;
}

/** GNSSPlaceRecord: timestamp (4), accuracy (1), latitude (3), longitude (3). */
export function readGnss(r: ByteReader): GnssPoint {
  return { timestamp: r.time(), accuracy: r.u8(), latitude: geo(r.s24()), longitude: geo(r.s24()) };
}

/** GNSSPlaceAuthRecord: GNSSPlaceRecord + authentication status (1). */
export function readGnssAuth(r: ByteReader): GnssPoint {
  const p = readGnss(r);
  const status = r.u8();
  p.authenticated = status === 1 ? true : status === 0 ? false : null;
  return p;
}

/** FullCardNumber: type (1), nation (1), number (16); gen2 adds the card generation (1). */
export function readCard(r: ByteReader, gen2: boolean): FullCardNumber | null {
  const type = r.u8();
  const nation = r.nation();
  const number = r.ia5(16);
  const generation = gen2 ? r.u8() : undefined;
  if (!number && !nation) return null;
  const card: FullCardNumber = { cardType: CARD_TYPES[type] ?? null, nation, number };
  if (generation !== undefined) card.generation = generation;
  return card;
}

/** ExtendedSerialNumber: serialNumber (4), monthYear BCD (2), type (1), manufacturerCode (1). */
export function readSerial(r: ByteReader): string {
  const b = r.raw(8);
  if (b.every((x) => x === 0 || x === 0xff)) return '';
  const n = ((b[0]! << 24) >>> 0) + (b[1]! << 16) + (b[2]! << 8) + b[3]!;
  const my = Array.from(b.subarray(4, 6), (x) => x.toString(16).padStart(2, '0')).join('');
  return `${n}-${my}-${b[6]!.toString(16).padStart(2, '0')}${b[7]!.toString(16).padStart(2, '0')}`;
}

export function controlType(t: number): ControlActivity['type'] {
  return {
    cardDownload: (t & 0x80) !== 0,
    vuDownload: (t & 0x40) !== 0,
    printing: (t & 0x20) !== 0,
    display: (t & 0x10) !== 0,
    calibrationCheck: (t & 0x08) !== 0,
  };
}

/** ActivityChangeInfo (2 bytes): s (slot), c (crew), p (card not inserted), aa (activity), 11 bit minute. */
export function decodeChange(v: number): ActivityChange {
  const minute = v & 0x07ff;
  const hh = String(Math.floor(minute / 60)).padStart(2, '0');
  const mm = String(minute % 60).padStart(2, '0');
  return {
    minute,
    time: `${hh}:${mm}`,
    activity: ACTIVITIES[(v >> 11) & 3]!,
    slot: v & 0x8000 ? 'co-driver' : 'driver',
    crew: (v & 0x4000) !== 0,
    cardInserted: (v & 0x2000) === 0,
  };
}

/**
 * A 4-byte date that is a Datef (BCD yyyymmdd) in the regulation but sometimes a TimeReal in practice.
 * Valid BCD wins; otherwise the date part of the TimeReal is returned.
 */
export function dateOrTime(r: ByteReader): string | null {
  const b = r.raw(4);
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  if (/^\d{8}$/.test(hex)) {
    const month = Number(hex.slice(4, 6));
    const day = Number(hex.slice(6, 8));
    if (hex === '00000000') return null;
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${hex.slice(0, 4)}-${hex.slice(4, 6)}-${hex.slice(6, 8)}`;
    }
  }
  const v = ((b[0]! << 24) >>> 0) + (b[1]! << 16) + (b[2]! << 8) + b[3]!;
  if (v === 0 || v === 0xffffffff) return null;
  return new Date(v * 1000).toISOString().slice(0, 10);
}

/** CardSlotsStatus nibble: 0 no card, 1 driver card, 2 workshop card, 3 control card, 4 company card. */
export function slotStatus(n: number): VuSlotStatus {
  const names = ['no_card', 'driver_card', 'workshop_card', 'control_card', 'company_card'] as const;
  return names[n] ?? `unknown_${n}`;
}

/** Calendar date ("YYYY-MM-DD") of an ISO timestamp; the day is the UTC date as sent by the VU. */
export function datePart(time: string | null): string {
  return time ? time.slice(0, 10) : '';
}

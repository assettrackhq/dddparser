// Vehicle unit (VU) data download: a sequence of transfers, each `0x76 <TREP>` followed by the data of
// one Annex 1C data block (overview, activities of one day, events and faults, detailed speed, technical
// data) and its signature. Gen1 transfers have fixed layouts with record counts; gen2 transfers are
// sequences of record arrays.
// Ported in part from way-platform/tachograph-go (MIT, Copyright (c) 2025 Way Data Technologies Oy).

import type { ActivityDay } from './activity.ts';
import { ByteReader, ParseError } from './reader.ts';
import {
  GEN1_CERTIFICATE_SIZE,
  GEN1_SIGNATURE_SIZE,
  parseGen1Activities,
  parseGen1DetailedSpeed,
  parseGen1Events,
  parseGen1Overview,
  parseGen1Technical,
} from './vu-gen1.ts';
import {
  gen2ArrayCount,
  parseGen2Activities,
  parseGen2DetailedSpeed,
  parseGen2Events,
  parseGen2Overview,
  parseGen2Technical,
  readGen2Frame,
} from './vu-gen2.ts';
import type {
  VehicleUnitDownload,
  VuActivityDay,
  VuDetailedSpeedBlock,
  VuEventsAndFaults,
  VuGeneration,
  VuOverview,
  VuTechnicalData,
  VuTransfer,
} from './vu-types.ts';

export type * from './vu-types.ts';

const KINDS = ['overview', 'activities', 'events_and_faults', 'detailed_speed', 'technical_data'] as const;
const GENERATION_RANK: Record<VuGeneration, number> = { gen1: 1, gen2: 2, gen2v2: 3 };

interface Kind {
  generation: VuGeneration;
  /** 1 overview, 2 activities, 3 events and faults, 4 detailed speed, 5 technical data. */
  kind: number;
}

function classify(trep: number): Kind | null {
  const bases: [number, VuGeneration][] = [
    [0x00, 'gen1'],
    [0x20, 'gen2'],
    [0x30, 'gen2v2'],
  ];
  for (const [base, generation] of bases) {
    const kind = trep - base;
    if (kind >= 1 && kind <= 5) return { generation, kind };
  }
  return null;
}

const hex = (n: number): string => `0x${n.toString(16).padStart(2, '0')}`;

/**
 * Parses a vehicle unit download (.ddd / .v1b / .c1b file from a tachograph, starting with 0x76).
 * Transfers that cannot be read are reported in `warnings` and do not discard the ones before them;
 * a ParseError is thrown only when no transfer could be read.
 */
export function parseVehicleUnit(input: Uint8Array | ArrayBuffer): VehicleUnitDownload {
  // A plain Uint8Array view, so that slice() copies even when the caller passed a Node Buffer.
  const bytes =
    input instanceof Uint8Array ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : new Uint8Array(input);
  if (bytes.length < 2 || bytes[0] !== 0x76) {
    throw new ParseError('Not a vehicle unit download: data does not start with 0x76');
  }

  const r = new ByteReader(bytes);
  const warnings: string[] = [];
  const transfers: VuTransfer[] = [];
  let overview: VuOverview | null = null;
  const activities: VuActivityDay[] = [];
  let eventsAndFaults: VuEventsAndFaults | null = null;
  let detailedSpeed: VuDetailedSpeedBlock[] = [];
  let technicalData: VuTechnicalData | null = null;
  let interfaceGeneration: VuGeneration | null = null;
  let seenSpeed = false;
  let incomplete: string | null = null;
  const stop = (why: string): void => {
    warnings.push(why);
    incomplete = why;
  };

  const keepFirst = <T>(current: T | null, value: T, name: string): T => {
    if (current !== null) warnings.push(`Duplicate ${name} transfer ignored`);
    return current ?? value;
  };

  while (r.remaining > 0) {
    const start = r.offset;
    if (bytes[start] !== 0x76) {
      stop(`Unexpected data at offset ${start} (not a transfer): ${r.remaining} bytes ignored`);
      break;
    }
    if (r.remaining < 2) {
      stop(`Truncated transfer header at offset ${start}`);
      break;
    }
    r.skip(1);
    const trep = r.u8();

    if (trep === 0x00) {
      try {
        const data = r.raw(2).slice();
        const generation: VuGeneration = data[0] === 1 ? 'gen1' : data[1] === 2 ? 'gen2v2' : 'gen2';
        interfaceGeneration = generation;
        transfers.push({ trep, generation, name: 'interface_version', signedData: data, signature: null });
      } catch {
        stop(`Truncated interface version transfer at offset ${start}`);
        break;
      }
      continue;
    }

    const info = classify(trep);
    if (!info) {
      stop(`Unknown transfer type ${hex(trep)} at offset ${start}: the rest of the file was ignored`);
      break;
    }
    const { generation, kind } = info;
    const name = KINDS[kind - 1]!;
    const where = `${name} transfer (TREP ${hex(trep)}) at offset ${start}`;
    const dataStart = r.offset;

    // Gen1 transfers have no length field: the layout is parsed to find where the signature starts,
    // so a failure leaves the position unknown and ends parsing. Gen2 transfers are framed by their
    // record arrays, so a failure to decode the contents only skips that transfer.
    let signedData: Uint8Array;
    let signature: Uint8Array;
    let decode: () => void;
    try {
      if (generation === 'gen1') {
        let apply: () => void;
        switch (kind) {
          case 1: {
            const v = parseGen1Overview(r);
            apply = () => (overview = keepFirst(overview, v, name));
            break;
          }
          case 2: {
            const v = parseGen1Activities(r);
            apply = () => activities.push(v);
            break;
          }
          case 3: {
            const v = parseGen1Events(r);
            apply = () => (eventsAndFaults = keepFirst(eventsAndFaults, v, name));
            break;
          }
          case 4: {
            const v = parseGen1DetailedSpeed(r);
            apply = () => {
              if (seenSpeed) warnings.push(`Duplicate ${name} transfer ignored`);
              else detailedSpeed = v;
              seenSpeed = true;
            };
            break;
          }
          default: {
            const v = parseGen1Technical(r);
            apply = () => (technicalData = keepFirst(technicalData, v, name));
          }
        }
        // The overview signature starts at the VIN, after the MSCA and VU certificates (Annex IB, Appendix 7, DDP_029).
        signedData = bytes.slice(dataStart + (kind === 1 ? 2 * GEN1_CERTIFICATE_SIZE : 0), r.offset);
        signature = r.raw(GEN1_SIGNATURE_SIZE).slice();
        decode = apply;
      } else {
        const v2 = generation === 'gen2v2';
        // The overview signature does not cover its MSCA and VU certificate arrays (verified on DTCO 4.0 downloads).
        const frame = readGen2Frame(r, gen2ArrayCount(kind, v2), kind === 1 ? 2 : 0);
        signedData = frame.signedData;
        signature = frame.signature ?? new Uint8Array(0);
        decode = () => {
          switch (kind) {
            case 1: {
              const v = parseGen2Overview(frame.arrays);
              overview = keepFirst(overview, v, name);
              break;
            }
            case 2:
              activities.push(parseGen2Activities(frame.arrays, v2));
              break;
            case 3: {
              const v = parseGen2Events(frame.arrays);
              eventsAndFaults = keepFirst(eventsAndFaults, v, name);
              break;
            }
            case 4: {
              const v = parseGen2DetailedSpeed(frame.arrays);
              if (seenSpeed) warnings.push(`Duplicate ${name} transfer ignored`);
              else detailedSpeed = v;
              seenSpeed = true;
              break;
            }
            default: {
              const v = parseGen2Technical(frame.arrays);
              technicalData = keepFirst(technicalData, v, name);
            }
          }
        };
      }
    } catch (e) {
      stop(`${where}: ${e instanceof Error ? e.message : String(e)}. The rest of the file was ignored`);
      break;
    }

    // The frame is valid even when its contents cannot be decoded, so the transfer is kept for verification.
    try {
      decode();
    } catch (e) {
      warnings.push(`${where}: ${e instanceof Error ? e.message : String(e)}`);
    }
    transfers.push({ trep, generation, name, signedData, signature: signature.length > 0 ? signature : null });
  }

  if (transfers.length === 0) {
    throw new ParseError(`No vehicle unit transfer could be read: ${warnings.join('; ') || 'empty data'}`);
  }

  const dayless = activities.filter((d) => d.date === '');
  if (dayless.length > 0) {
    warnings.push(`${dayless.length} activity transfer(s) without a date were dropped`);
  }
  const days = activities.filter((d) => d.date !== '');
  fillDistances(days);

  const dataTransfers = transfers.filter((t) => t.trep !== 0x00);
  const generation = dataTransfers.reduce<VuGeneration>(
    (best, t) => (GENERATION_RANK[t.generation] > GENERATION_RANK[best] ? t.generation : best),
    dataTransfers[0]?.generation ?? interfaceGeneration ?? 'gen1',
  );

  return { generation, overview, activities: days, eventsAndFaults, detailedSpeed, technicalData, transfers, incomplete, warnings };
}

/**
 * The VU stores the odometer at the midnight that ends each downloaded day (in the fixtures a rest day
 * repeats the previous value and a driving day grows it), so a day's distance is its own midnight
 * odometer minus the previous day's. Without the previous day, the lowest odometer seen during the day
 * (card insertions, places, GNSS records) is used as the start.
 */
function fillDistances(days: VuActivityDay[]): void {
  const byDate = new Map(days.map((d) => [d.date, d]));
  for (const day of days) {
    const end = day.odometerMidnightKm;
    if (end === null) continue;
    let start = byDate.get(previousDate(day.date))?.odometerMidnightKm ?? null;
    if (start === null) {
      const seen: (number | null)[] = [];
      for (const s of day.sessions) seen.push(s.odometerInsertionKm, s.odometerWithdrawalKm);
      for (const p of day.places) seen.push(p.odometerKm);
      for (const g of day.gnssAccumulatedDriving ?? []) seen.push(g.odometerKm);
      // A vehicle cannot cover more than ~3000 km in a day; readings outside that window are noise.
      const plausible = seen.filter((km): km is number => km !== null && km <= end && end - km <= 3000);
      start = plausible.reduce((a, b) => Math.min(a, b), end);
    }
    day.distanceKm = Math.max(0, end - start);
  }
}

function previousDate(date: string): string {
  const t = Date.parse(`${date}T00:00:00Z`);
  return Number.isNaN(t) ? '' : new Date(t - 86400000).toISOString().slice(0, 10);
}

/**
 * The activity day of one slot, for `dayIntervals` and `daySummary`, which ignore the slot and would
 * otherwise mix the driver and the co-driver.
 */
export function slotActivityDay(day: ActivityDay, slot: 'driver' | 'co-driver'): ActivityDay {
  return { ...day, changes: day.changes.filter((c) => c.slot === slot) };
}

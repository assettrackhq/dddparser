// CardDriverActivity (Annex 1C, Appendix 1): a cyclic buffer of CardActivityDailyRecord.

import { ACTIVITIES, type Activity } from './codes.ts';
import { ByteReader, ParseError } from './reader.ts';

export interface ActivityChange {
  /** Minutes since 00:00 UTC of the record date. */
  minute: number;
  /** "HH:MM" UTC. */
  time: string;
  activity: Activity;
  slot: 'driver' | 'co-driver';
  /** Crew (multi-manning) status. */
  crew: boolean;
  /** false when the card was not inserted in the slot (the activity was entered manually or is unknown). */
  cardInserted: boolean;
}

export interface ActivityDay {
  /** "YYYY-MM-DD", UTC. */
  date: string;
  /** Daily presence counter (number of days the card was inserted), null if unreadable. */
  presenceCounter: number | null;
  distanceKm: number;
  changes: ActivityChange[];
}

/** Parses EF Driver_Activity_Data and returns the days in chronological order (oldest first). */
export function parseDriverActivity(data: Uint8Array): ActivityDay[] {
  const header = new ByteReader(data);
  const oldest = header.u16();
  const newest = header.u16();
  const buf = data.subarray(4);
  const size = buf.length;
  if (size === 0) return [];
  if (oldest >= size || newest >= size) {
    throw new ParseError(`Activity pointers out of range (oldest ${oldest}, newest ${newest}, size ${size})`);
  }

  // The buffer wraps around, so read every record through a linearised copy.
  const at = (pos: number, n: number): Uint8Array => {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = buf[(pos + i) % size]!;
    return out;
  };

  const days: ActivityDay[] = [];
  let pos = oldest;
  const maxRecords = Math.floor(size / 12) + 1;
  for (let i = 0; i < maxRecords; i++) {
    const head = new ByteReader(at(pos, 4));
    head.skip(2); // activityPreviousRecordLength
    const length = head.u16();
    if (length < 12 || length > size) break;

    const r = new ByteReader(at(pos, length), 4);
    const time = r.time();
    const presenceCounter = r.bcd(2);
    const distanceKm = r.u16();
    const changes: ActivityChange[] = [];
    while (r.remaining >= 2) {
      const v = r.u16();
      // 0xFFFF is unused space; 0x0000 after the first entry is padding left by some cards
      // (as the first entry it is a valid "rest from 00:00").
      if (v === 0xffff || (v === 0 && changes.length > 0)) continue;
      changes.push(decodeChange(v));
    }
    if (time) days.push({ date: time.slice(0, 10), presenceCounter, distanceKm, changes });

    if (pos === newest) break;
    pos = (pos + length) % size;
  }
  return days;
}

/** ActivityChangeInfo bit layout: `scpaattttttttttt`. */
function decodeChange(v: number): ActivityChange {
  const minute = v & 0x07ff;
  return {
    minute,
    time: `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`,
    activity: ACTIVITIES[(v >> 11) & 0x03]!,
    slot: v & 0x8000 ? 'co-driver' : 'driver',
    crew: (v & 0x4000) !== 0,
    cardInserted: (v & 0x2000) === 0,
  };
}

export interface ActivityInterval {
  activity: Activity;
  slot: ActivityChange['slot'];
  cardInserted: boolean;
  /** Minutes since 00:00 UTC, inclusive. */
  start: number;
  /** Minutes since 00:00 UTC, exclusive (1440 = end of day). */
  end: number;
}

/** Turns the change list of one day into contiguous intervals covering 00:00–24:00. */
export function dayIntervals(day: ActivityDay): ActivityInterval[] {
  const sorted = [...day.changes].sort((a, b) => a.minute - b.minute);
  const out: ActivityInterval[] = [];
  sorted.forEach((c, i) => {
    const end = sorted[i + 1]?.minute ?? 1440;
    if (end > c.minute) {
      out.push({ activity: c.activity, slot: c.slot, cardInserted: c.cardInserted, start: c.minute, end });
    }
  });
  return out;
}

/** Minutes per activity for one day. */
export function daySummary(day: ActivityDay): Record<Activity, number> {
  const totals: Record<Activity, number> = { rest: 0, availability: 0, work: 0, driving: 0 };
  for (const i of dayIntervals(day)) totals[i.activity] += i.end - i.start;
  return totals;
}

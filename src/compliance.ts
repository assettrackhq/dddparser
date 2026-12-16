// Driving time and rest period analysis under Regulation (EC) No 561/2006, Articles 6-8,
// computed from the activity days of a driver card (see activity.ts).
//
// Counting rules follow the Addendum "Rules for the computation of daily, weekly and fortnightly
// driving time" (Annex 1C, Appendix 15): only DRIVING of the driver counts as driving, periods
// without an inserted card (UNKNOWN) are assimilated to break/rest, the data is assumed to start
// right after a daily rest, a week runs Monday 00:00 - Sunday 24:00.
//
// Checks:
//   Art. 7     continuous driving above 4h30 without a 45 min break (or 15 min followed by 30 min).
//   Art. 6(1)  driving between two daily rests above 9h; 10h allowed at most twice per fixed week.
//   Art. 8(2)  a daily rest (regular 11h, split 3h + 9h, reduced 9h) completed within 24h of the end
//              of the previous daily/weekly rest; with multi-manning 9h within 30h. Multi-manning is
//              taken from the crew flag, which must be set on every activity after the first hour.
//              Without a daily rest the driving period runs on until the next rest of at least 9h.
//   Art. 8(2)  no more than three reduced daily rests between two weekly rests.
//   Art. 6(2)  driving above 56h in a fixed week.
//   Art. 6(3)  driving above 90h in two consecutive fixed weeks.
//   Art. 8(6)  weekly rest (regular 45h, reduced 24h) starting within 6 x 24h of the end of the
//              previous weekly rest, and no two reduced weekly rests in a row.
//
// NOT handled (the result is indicative only, this is not certified analysis software):
//   - ferry/train crossing interruptions of rests (Art. 9(1)) and out-of-scope periods,
//   - Article 12 deviations, national derogations and exemptions (Art. 3, 13), occasional driving
//     under AETR or non-EU rules, rest taken outside the vehicle versus in it,
//   - compensation of reduced weekly rests (Art. 8(6), 8(7)), the two consecutive reduced weekly rests
//     allowed in international goods transport (Art. 8(6)) and the 12-day exception for coach tours,
//   - data that starts mid-cycle: the 6 x 24h weekly rest reference is the start of the data,
//   - activities of the co-driver slot are treated like the driver's own (slot is ignored),
//   - the two-week check only looks at weeks adjacent in the data.
// All rules run on UTC minutes. `timeZone` only moves the day and week boundaries
// used for the totals, the fixed-week limits and the 10h extension count; the offset is sampled at
// the start of each period, so a DST change inside a day shifts the boundary by up to an hour.
//
// Severity is a simplification of Annex I of Commission Regulation (EU) 2016/403 (which replaced
// Annex III of Directive 2006/22/EC) and is based on how far the limit is exceeded (or a rest
// is short), measured against the limit applied:
//   continuous driving   over < 30 min minor, < 1h30 serious, otherwise very serious
//   daily driving        over < 2h minor, < 4h30 serious, otherwise very serious
//   weekly / 2-week      over < 10 % minor, < 25 % serious, otherwise very serious
//   daily rest           shortfall against 9h < 1h minor, < 2h serious, otherwise very serious
//   weekly rest          shortfall against 24h < 4h minor, < 8h serious, otherwise very serious
//   4th reduced daily rest   always minor
//   2nd reduced weekly rest in a row   always minor (no row in Annex I; this library's choice)
// The official annex has finer rows (separate thresholds for 9h/10h days, reduced rests, etc.);
// verify against the legal text before relying on the classification.

import { dayIntervals, type ActivityDay } from './activity.ts';

export type InfringementSeverity = 'minor' | 'serious' | 'very_serious';

export interface Infringement {
  /** snake_case id: continuous_driving, daily_driving, weekly_driving, two_week_driving, daily_rest,
   * daily_rest_reduced_limit, weekly_rest, weekly_rest_reduced_consecutive. */
  rule: string;
  severity: InfringementSeverity;
  /** ISO 8601 UTC timestamps. */
  start: string;
  end: string;
  measuredMinutes: number;
  limitMinutes: number;
  message: string;
}

export interface ActivityTotals {
  driving: number;
  work: number;
  availability: number;
  /** Rest recorded with the card inserted. */
  rest: number;
  /** Card not inserted or no data inside a recorded day. */
  unknown: number;
}

export interface DayTotals extends ActivityTotals {
  /** "YYYY-MM-DD" in the configured time zone. */
  date: string;
}

export interface WeekTotals extends ActivityTotals {
  /** Monday, "YYYY-MM-DD" in the configured time zone. */
  weekStart: string;
  /** Sunday. */
  weekEnd: string;
}

export interface RestPeriod {
  start: string;
  end: string;
  minutes: number;
  kind: 'regular' | 'reduced' | 'split' | 'crew';
}

export interface ComplianceReport {
  /** First and last instant covered by the data, null for empty input. */
  periodStart: string | null;
  periodEnd: string | null;
  infringements: Infringement[];
  days: DayTotals[];
  weeks: WeekTotals[];
  /** Rests that closed a daily driving period (weekly rests are included when they closed one). */
  dailyRests: RestPeriod[];
  /** Rests of at least 24h that satisfied the weekly rest rule. */
  weeklyRests: RestPeriod[];
  /** Driving minutes left in the ongoing daily period at the end of the data (9h, or 10h while an extension is left). */
  remainingToday: number;
  /** Driving minutes left in the current fixed week, bounded by the 56h and the 90h two-week limits. */
  remainingThisWeek: number;
}

const MIN = {
  breakFull: 45,
  breakFirst: 15,
  breakSecond: 30,
  continuousDriving: 270,
  dailyDriving: 540,
  extendedDailyDriving: 600,
  weeklyDriving: 3360,
  twoWeekDriving: 5400,
  regularDailyRest: 660,
  reducedDailyRest: 540,
  splitFirstRest: 180,
  weeklyRestReduced: 1440,
  weeklyRestRegular: 2700,
  weeklyRestWindow: 6 * 1440,
  day: 1440,
  week: 7 * 1440,
};

type Kind = 'driving' | 'work' | 'availability' | 'rest' | 'unknown';

interface Segment {
  start: number;
  end: number;
  kind: Kind;
  crew: boolean;
  /** Filler for whole days missing from the input: used by the rules, not reported in totals. */
  phantom: boolean;
}

/** Unknown is assimilated to rest, so the rules see four kinds. */
interface Period {
  start: number;
  end: number;
  kind: 'driving' | 'work' | 'availability' | 'rest';
  crew: boolean;
}

export function analyzeDrivingTimes(days: ActivityDay[], options: { timeZone?: string } = {}): ComplianceReport {
  const cal = makeCalendar(options.timeZone ?? 'UTC');
  const segments = buildSegments(days);
  const first = segments[0];
  const last = segments.at(-1);
  const report: ComplianceReport = {
    periodStart: first ? iso(first.start) : null,
    periodEnd: last ? iso(last.end) : null,
    infringements: [],
    days: [],
    weeks: [],
    dailyRests: [],
    weeklyRests: [],
    remainingToday: MIN.extendedDailyDriving,
    remainingThisWeek: MIN.weeklyDriving,
  };
  if (!first || !last) return report;
  const tEnd = last.end;
  const out = report.infringements;

  const periods = toPeriods(segments);
  const active = periods.filter((p) => p.kind !== 'rest');
  const driving = active.filter((p) => p.kind === 'driving');
  const runs = periods.filter((p) => p.kind === 'rest');

  const { dayTotals, weekTotals } = totals(segments, cal);
  report.days = [...dayTotals].sort((a, b) => a[0] - b[0]).map(([t, v]) => ({ date: cal.dateKey(t), ...v }));
  report.weeks = [...weekTotals]
    .sort((a, b) => a[0] - b[0])
    .map(([t, v]) => ({ weekStart: cal.dateKey(t), weekEnd: cal.dateKey(t + 6 * MIN.day + 720), ...v }));

  checkContinuousDriving(periods, out);

  const firstActive = active[0];
  if (firstActive) {
    // The data is assumed to start right after a daily rest.
    report.remainingToday = checkDailyPeriods(active, driving, runs, tEnd, cal, report);
    checkWeeklyRest(runs, firstActive.start, tEnd, report);
  }

  checkWeeklyDriving(weekTotals, out);
  const lastWeek = cal.weekStart(tEnd - 1);
  const current = weekTotals.get(lastWeek)?.driving ?? 0;
  const previous = weekTotals.get(cal.weekStart(lastWeek - 720))?.driving ?? 0;
  report.remainingThisWeek = Math.max(0, Math.min(MIN.weeklyDriving - current, MIN.twoWeekDriving - current - previous));

  out.sort((a, b) => a.start.localeCompare(b.start) || a.rule.localeCompare(b.rule));
  return report;
}

// ---------------------------------------------------------------------------------------------
// Timeline

function buildSegments(days: ActivityDay[]): Segment[] {
  const sorted = days
    .map((day) => ({ day, base: Date.parse(`${day.date}T00:00:00Z`) / 60000 }))
    .filter((d) => Number.isFinite(d.base))
    .sort((a, b) => a.base - b.base);
  const out: Segment[] = [];
  const push = (s: Segment): void => {
    if (s.end <= s.start) return;
    const prev = out.at(-1);
    if (prev && prev.end === s.start && prev.kind === s.kind && prev.crew === s.crew && prev.phantom === s.phantom) {
      prev.end = s.end;
    } else {
      out.push(s);
    }
  };
  let prevEnd: number | null = null;
  for (const { day, base } of sorted) {
    if (prevEnd !== null && base < prevEnd) continue; // duplicate date
    if (prevEnd !== null && base > prevEnd) {
      push({ start: prevEnd, end: base, kind: 'unknown', crew: false, phantom: true });
    }
    let cursor = 0;
    for (const iv of dayIntervals(day)) {
      push({ start: base + cursor, end: base + iv.start, kind: 'unknown', crew: false, phantom: false });
      const change = day.changes.filter((c) => c.minute === iv.start).at(-1);
      push({
        start: base + iv.start,
        end: base + iv.end,
        kind: iv.cardInserted || iv.manual ? iv.activity : 'unknown',
        crew: change?.crew ?? false,
        phantom: false,
      });
      cursor = iv.end;
    }
    push({ start: base + cursor, end: base + MIN.day, kind: 'unknown', crew: false, phantom: false });
    prevEnd = base + MIN.day;
  }
  return out;
}

function toPeriods(segments: Segment[]): Period[] {
  const out: Period[] = [];
  for (const s of segments) {
    const kind = s.kind === 'unknown' ? 'rest' : s.kind;
    const prev = out.at(-1);
    if (prev && prev.end === s.start && prev.kind === kind && (kind === 'rest' || prev.crew === s.crew)) {
      prev.end = s.end;
    } else {
      out.push({ start: s.start, end: s.end, kind, crew: kind === 'rest' ? false : s.crew });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Calendar (time zone aware day and week boundaries, in minutes since the Unix epoch)

interface Calendar {
  dayStart(t: number): number;
  nextDay(t: number): number;
  weekStart(t: number): number;
  dateKey(t: number): string;
}

function makeCalendar(timeZone: string): Calendar {
  const fmt =
    timeZone === 'UTC'
      ? null
      : new Intl.DateTimeFormat('en-US', {
          timeZone,
          hourCycle: 'h23',
          year: 'numeric',
          month: 'numeric',
          day: 'numeric',
          hour: 'numeric',
          minute: 'numeric',
        });
  const offset = (t: number): number => {
    if (!fmt) return 0;
    const p: Record<string, number> = {};
    for (const part of fmt.formatToParts(new Date(t * 60000))) p[part.type] = Number(part.value);
    return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!) / 60000 - t;
  };
  const dayNumber = (t: number): number => Math.floor((t + offset(t)) / MIN.day);
  /** The instant local day `n` (days since 1970-01-01) begins. */
  const startOfDay = (n: number): number => {
    const local = n * MIN.day;
    const guess = local - offset(local - offset(local));
    if (dayNumber(guess) >= n && dayNumber(guess - 1) < n) return guess;
    // Where the clock jumps at midnight the guess lands in the wrong day: search for the first
    // minute of day n. Offsets stay within a day, so the answer lies within a day of `local`.
    let lo = local - MIN.day;
    let hi = local + MIN.day;
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if (dayNumber(mid) >= n) hi = mid;
      else lo = mid;
    }
    return hi;
  };
  const weekStart = (t: number): number => {
    const n = dayNumber(t);
    return startOfDay(n - ((((n + 3) % 7) + 7) % 7)); // 1970-01-01 was a Thursday; Monday = 0
  };
  // Days are counted by date, not by adding hours: a zone can change its offset by two hours at once.
  const nextDay = (t: number): number => {
    for (let n = dayNumber(t) + 1; ; n++) {
      const s = startOfDay(n);
      if (s > t) return s;
    }
  };
  return {
    dayStart: (t) => startOfDay(dayNumber(t)),
    nextDay,
    weekStart,
    dateKey: (t) => new Date((t + offset(t)) * 60000).toISOString().slice(0, 10),
  };
}

// ---------------------------------------------------------------------------------------------
// Totals

type DayMap = Map<number, ActivityTotals>;
type WeekMap = Map<number, ActivityTotals>;

function emptyTotals(): ActivityTotals {
  return { driving: 0, work: 0, availability: 0, rest: 0, unknown: 0 };
}

function totals(segments: Segment[], cal: Calendar): { dayTotals: DayMap; weekTotals: WeekMap } {
  const dayTotals: DayMap = new Map();
  const weekTotals: WeekMap = new Map();
  const bucket = (m: Map<number, ActivityTotals>, key: number): ActivityTotals => {
    let v = m.get(key);
    if (!v) m.set(key, (v = emptyTotals()));
    return v;
  };
  for (const s of segments) {
    if (s.phantom) continue;
    for (let t = s.start; t < s.end; ) {
      const end = Math.min(s.end, cal.nextDay(t));
      bucket(dayTotals, cal.dayStart(t))[s.kind] += end - t;
      bucket(weekTotals, cal.weekStart(t))[s.kind] += end - t;
      t = end;
    }
  }
  return { dayTotals, weekTotals };
}

// ---------------------------------------------------------------------------------------------
// Rules

/** Art. 7: 45 min, or 15 min followed by 30 min, after 4h30 of driving. */
function checkContinuousDriving(periods: Period[], out: Infringement[]): void {
  let driven = 0;
  let firstPartTaken = false;
  let start = 0;
  let end = 0;
  const finish = (): void => {
    if (driven > MIN.continuousDriving) {
      const over = driven - MIN.continuousDriving;
      out.push({
        rule: 'continuous_driving',
        severity: bySteps(over, 30, 90),
        start: iso(start),
        end: iso(end),
        measuredMinutes: driven,
        limitMinutes: MIN.continuousDriving,
        message: `Driving of ${hm(driven)} without a qualifying break (limit ${hm(MIN.continuousDriving)}; break 45 min, or 15 min followed by 30 min)`,
      });
    }
    driven = 0;
    firstPartTaken = false;
  };
  for (const p of periods) {
    const length = p.end - p.start;
    if (p.kind === 'driving') {
      if (driven === 0) start = p.start;
      driven += length;
      end = p.end;
    } else if (p.kind === 'rest') {
      if (length >= MIN.breakFull || (firstPartTaken && length >= MIN.breakSecond)) finish();
      else if (driven > 0 && length >= MIN.breakFirst) firstPartTaken = true;
    }
  }
  finish();
}

/**
 * Walks the daily driving periods (the time between the ends of two daily rests), checking the daily rest
 * (Art. 8(2)), the number of reduced rests and the daily driving time (Art. 6(1)).
 * Returns the driving minutes left in the ongoing period.
 */
function checkDailyPeriods(
  active: Period[],
  driving: Period[],
  runs: Period[],
  tEnd: number,
  cal: Calendar,
  report: ComplianceReport,
): number {
  const out = report.infringements;
  const first = active[0]!;
  let begin = first.start;
  let reducedRests = 0;
  const extensions = new Map<number, number>();

  for (;;) {
    // Art. 4(o): another driver is present for the whole period, except during its first hour.
    const window = active.filter((p) => p.start >= begin && p.start < begin + 30 * 60);
    const crew = window.some((p) => p.crew) && window.every((p) => p.crew || p.start < begin + 60);
    const limit = begin + (crew ? 30 * 60 : MIN.day);
    const candidates = runs.filter((r) => r.end > begin && r.start < limit);
    const eff = (r: Period): number => Math.min(r.end, limit) - Math.max(r.start, begin);

    let chosen: { run: Period; kind: RestPeriod['kind'] } | undefined;
    for (const [i, run] of candidates.entries()) {
      const e = eff(run);
      let kind: RestPeriod['kind'] | undefined;
      if (e >= MIN.regularDailyRest) kind = 'regular';
      else if (crew && e >= MIN.reducedDailyRest) kind = 'crew';
      else if (e >= MIN.reducedDailyRest) {
        kind = candidates.slice(0, i).some((r) => eff(r) >= MIN.splitFirstRest) ? 'split' : 'reduced';
      }
      if (kind) {
        chosen = { run, kind };
        break;
      }
    }

    let end: number;
    let ongoing = false;
    if (chosen) {
      end = chosen.run.end;
      const from = Math.max(chosen.run.start, begin);
      report.dailyRests.push({ start: iso(from), end: iso(end), minutes: end - from, kind: chosen.kind });
      if (end - from >= MIN.weeklyRestReduced) reducedRests = 0;
      else if (chosen.kind === 'reduced' && ++reducedRests > 3) {
        out.push({
          rule: 'daily_rest_reduced_limit',
          severity: 'minor',
          start: iso(from),
          end: iso(end),
          measuredMinutes: end - from,
          limitMinutes: MIN.regularDailyRest,
          message: `Fourth reduced daily rest (${hm(end - from)}) between two weekly rests; at most three are allowed`,
        });
      }
    } else if (tEnd < limit) {
      end = tEnd;
      ongoing = true;
    } else {
      // The driving period runs on until a rest long enough to end it, however late that rest finishes.
      const late = runs.find((r) => r.end > begin && r.end - Math.max(r.start, begin) >= MIN.reducedDailyRest);
      end = late ? late.end : tEnd;
      ongoing = !late;
      const measured = Math.max(0, ...candidates.map(eff));
      const shortfall = MIN.reducedDailyRest - measured;
      out.push({
        rule: 'daily_rest',
        severity: bySteps(shortfall, 60, 120),
        start: iso(begin),
        end: iso(limit),
        measuredMinutes: measured,
        limitMinutes: MIN.reducedDailyRest,
        message: `No daily rest completed within ${crew ? '30h (multi-manning, 9h required)' : '24h (11h, 3h + 9h split, or 9h reduced)'}; longest rest in the period ${hm(measured)}`,
      });
    }

    let driven = 0;
    for (const p of driving) driven += Math.max(0, Math.min(p.end, end) - Math.max(p.start, begin));
    const week = cal.weekStart(begin);
    const used = extensions.get(week) ?? 0;
    const applied = used < 2 ? MIN.extendedDailyDriving : MIN.dailyDriving;
    if (driven > applied) {
      out.push({
        rule: 'daily_driving',
        severity: bySteps(driven - applied, 120, 270),
        start: iso(begin),
        end: iso(end),
        measuredMinutes: driven,
        limitMinutes: applied,
        message:
          applied === MIN.extendedDailyDriving
            ? `Daily driving ${hm(driven)} exceeds the 10h maximum`
            : `Daily driving ${hm(driven)} exceeds 9h and the 10h extension was already used twice in the week of ${cal.dateKey(week)}`,
      });
    }
    if (ongoing) return Math.max(0, applied - driven);
    if (driven > MIN.dailyDriving) extensions.set(week, used + 1);
    begin = end;
  }
}

/** Art. 8(6): a weekly rest of at least 24h must start within 6 x 24h of the end of the previous one. */
function checkWeeklyRest(runs: Period[], from: number, tEnd: number, report: ComplianceReport): void {
  let reference = from;
  let previousReduced = false;
  for (;;) {
    const deadline = reference + MIN.weeklyRestWindow;
    const inWindow = runs.filter((r) => r.start >= reference && r.start <= deadline);
    const found = inWindow.find((r) => r.end - r.start >= MIN.weeklyRestReduced);
    if (found) {
      const minutes = found.end - found.start;
      const reduced = minutes < MIN.weeklyRestRegular;
      report.weeklyRests.push({ start: iso(found.start), end: iso(found.end), minutes, kind: reduced ? 'reduced' : 'regular' });
      // Art. 8(6): any two consecutive weeks hold at least one regular weekly rest.
      if (reduced && previousReduced) {
        report.infringements.push({
          rule: 'weekly_rest_reduced_consecutive',
          severity: 'minor',
          start: iso(found.start),
          end: iso(found.end),
          measuredMinutes: minutes,
          limitMinutes: MIN.weeklyRestRegular,
          message: `Second reduced weekly rest (${hm(minutes)}) in a row; one of two consecutive weekly rests must be a regular 45h rest`,
        });
      }
      previousReduced = reduced;
      reference = found.end;
      continue;
    }
    // The data ends inside the window or inside a rest that is still running: cannot judge yet.
    if (tEnd <= deadline || inWindow.some((r) => r.end >= tEnd)) return;
    const measured = Math.max(0, ...inWindow.map((r) => r.end - r.start));
    report.infringements.push({
      rule: 'weekly_rest',
      severity: bySteps(MIN.weeklyRestReduced - measured, 240, 480),
      start: iso(reference),
      end: iso(deadline),
      measuredMinutes: measured,
      limitMinutes: MIN.weeklyRestReduced,
      message: `No weekly rest of at least 24h started within 6 x 24h of the previous weekly rest; longest rest ${hm(measured)}`,
    });
    const late = runs.find((r) => r.start > deadline && r.end - r.start >= MIN.weeklyRestReduced);
    reference = late ? late.end : deadline;
    previousReduced = false;
  }
}

/** Art. 6(2) and 6(3), per fixed week. */
function checkWeeklyDriving(weekTotals: WeekMap, out: Infringement[]): void {
  const starts = [...weekTotals.keys()].sort((a, b) => a - b);
  for (const [i, ws] of starts.entries()) {
    const drivingMinutes = weekTotals.get(ws)!.driving;
    const weekEnd = ws + MIN.week;
    if (drivingMinutes > MIN.weeklyDriving) {
      out.push({
        rule: 'weekly_driving',
        severity: byPercent(drivingMinutes, MIN.weeklyDriving),
        start: iso(ws),
        end: iso(weekEnd),
        measuredMinutes: drivingMinutes,
        limitMinutes: MIN.weeklyDriving,
        message: `Weekly driving ${hm(drivingMinutes)} exceeds 56h`,
      });
    }
    const prev = starts[i - 1];
    // Adjacent weeks only; DST can move a boundary by an hour.
    if (prev !== undefined && Math.abs(ws - prev - MIN.week) <= 60) {
      const sum = drivingMinutes + weekTotals.get(prev)!.driving;
      if (sum > MIN.twoWeekDriving) {
        out.push({
          rule: 'two_week_driving',
          severity: byPercent(sum, MIN.twoWeekDriving),
          start: iso(prev),
          end: iso(weekEnd),
          measuredMinutes: sum,
          limitMinutes: MIN.twoWeekDriving,
          message: `Driving ${hm(sum)} in two consecutive weeks exceeds 90h`,
        });
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Helpers

function bySteps(value: number, serious: number, veryServious: number): InfringementSeverity {
  return value >= veryServious ? 'very_serious' : value >= serious ? 'serious' : 'minor';
}

function byPercent(value: number, limit: number): InfringementSeverity {
  return bySteps(((value - limit) / limit) * 100, 10, 25);
}

function iso(t: number): string {
  return new Date(t * 60000).toISOString().replace('.000Z', 'Z');
}

function hm(minutes: number): string {
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}`;
}

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { analyzeDrivingTimes } from '../src/compliance.ts';
import type { ActivityChange, ActivityDay } from '../src/activity.ts';
import type { Activity } from '../src/codes.ts';

type Flags = { crew?: boolean; cardInserted?: boolean; manual?: boolean };
type Entry = [activity: Activity, minutes: number, flags?: Flags];

/**
 * Builds whole activity days from a sequence of (activity, duration) entries starting at 00:00 of `start`.
 * The last day is padded with rest. An entry crossing midnight is repeated at 00:00 of the next day,
 * as a real card does.
 */
function timeline(start: string, entries: Entry[]): ActivityDay[] {
  const base = Date.parse(`${start}T00:00:00Z`) / 60000;
  const changes = new Map<number, ActivityChange[]>();
  const add = (abs: number, activity: Activity, flags: Flags = {}): void => {
    const dayIndex = Math.floor((abs - base) / 1440);
    const minute = abs - base - dayIndex * 1440;
    const list = changes.get(dayIndex) ?? [];
    changes.set(dayIndex, list);
    list.push({
      minute,
      time: `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`,
      activity,
      slot: 'driver',
      crew: flags.crew ?? false,
      cardInserted: flags.cardInserted ?? true,
      manual: flags.manual,
    });
  };
  let cursor = base;
  for (const [activity, minutes, flags] of entries) {
    add(cursor, activity, flags);
    const end = cursor + minutes;
    for (let midnight = (Math.floor((cursor - base) / 1440) + 1) * 1440 + base; midnight < end; midnight += 1440) {
      add(midnight, activity, flags);
    }
    cursor = end;
  }
  const dayCount = Math.ceil((cursor - base) / 1440);
  if (cursor < base + dayCount * 1440) add(cursor, 'rest');
  return Array.from({ length: dayCount }, (_, i) => ({
    date: new Date((base + i * 1440) * 60000).toISOString().slice(0, 10),
    presenceCounter: i,
    distanceKm: 0,
    changes: changes.get(i) ?? [],
  }));
}

function rules(days: ActivityDay[]): string[] {
  return analyzeDrivingTimes(days).infringements.map((i) => i.rule);
}

const rest = (m: number): Entry => ['rest', m];
const drive = (m: number): Entry => ['driving', m];
const work = (m: number): Entry => ['work', m];

/** 07:00 start, 7h15 driving with a 45 min break, 1h other work, 15h rest. */
const cleanDay = (restMinutes = 900): Entry[] => [drive(240), rest(45), drive(195), work(60), rest(restMinutes)];

/** Two driving blocks with a 45 min break, then rest. */
const cycle = (driveA: number, driveB: number, restMinutes: number): Entry[] => [
  drive(driveA),
  rest(45),
  drive(driveB),
  rest(restMinutes),
];

describe('clean schedule', () => {
  const week: Entry[] = [
    rest(420),
    ...cleanDay(),
    ...cleanDay(),
    ...cleanDay(),
    ...cleanDay(),
    ...cleanDay(900 + 2880), // Friday rest runs into the weekend
  ];
  const report = analyzeDrivingTimes(timeline('2024-01-01', week));

  it('has no infringements', () => {
    assert.deepEqual(report.infringements, []);
  });

  it('reports day and week totals', () => {
    const monday = report.days[0]!;
    assert.deepEqual(monday, { date: '2024-01-01', driving: 435, work: 60, availability: 0, rest: 945, unknown: 0 });
    assert.equal(report.days.length, 8);
    const w = report.weeks[0]!;
    assert.equal(w.weekStart, '2024-01-01');
    assert.equal(w.weekEnd, '2024-01-07');
    assert.equal(w.driving, 5 * 435);
    assert.equal(w.work, 300);
  });

  it('computes what is left at the end of the data', () => {
    assert.equal(report.remainingToday, 600);
    assert.equal(report.remainingThisWeek, 5400 - 5 * 435);
  });

  it('lists the 45h weekly rest as regular', () => {
    assert.equal(report.weeklyRests.length, 1);
    assert.equal(report.weeklyRests[0]!.kind, 'regular');
    assert.ok(report.weeklyRests[0]!.minutes >= 2700);
  });

  it('returns an empty report for no data', () => {
    const empty = analyzeDrivingTimes([]);
    assert.deepEqual(empty.infringements, []);
    assert.equal(empty.periodStart, null);
    assert.equal(empty.remainingToday, 600);
  });
});

describe('continuous driving (Art. 7)', () => {
  it('flags 5h of driving without a break', () => {
    const found = analyzeDrivingTimes(timeline('2024-01-01', [rest(420), drive(300), rest(900)])).infringements;
    assert.equal(found.length, 1);
    assert.equal(found[0]!.rule, 'continuous_driving');
    assert.equal(found[0]!.measuredMinutes, 300);
    assert.equal(found[0]!.limitMinutes, 270);
    assert.equal(found[0]!.start, '2024-01-01T07:00:00Z');
    assert.equal(found[0]!.end, '2024-01-01T12:00:00Z');
    assert.equal(found[0]!.severity, 'serious');
  });

  it('accepts exactly 4h30', () => {
    assert.deepEqual(rules(timeline('2024-01-01', [rest(420), drive(270), rest(900)])), []);
  });

  it('accepts a 15 + 30 min split break in that order', () => {
    const days = timeline('2024-01-01', [rest(420), drive(180), rest(15), drive(90), rest(30), drive(180), rest(900)]);
    assert.deepEqual(rules(days), []);
  });

  it('rejects 30 + 15 min', () => {
    const days = timeline('2024-01-01', [rest(420), drive(180), rest(30), drive(90), rest(15), drive(60), rest(900)]);
    const found = analyzeDrivingTimes(days).infringements;
    assert.deepEqual(found.map((i) => i.rule), ['continuous_driving']);
    assert.equal(found[0]!.measuredMinutes, 330);
  });

  it('does not let work count as a break', () => {
    const days = timeline('2024-01-01', [rest(420), drive(180), work(60), drive(120), rest(900)]);
    assert.deepEqual(rules(days), ['continuous_driving']);
  });

  it('treats a card-not-inserted gap as a break', () => {
    const days = timeline('2024-01-01', [rest(420), drive(180), ['rest', 60, { cardInserted: false }], drive(120), rest(900)]);
    assert.deepEqual(rules(days), []);
    assert.equal(analyzeDrivingTimes(days).days[0]!.unknown, 60);
  });
});

describe('daily driving (Art. 6(1))', () => {
  const tenHours = (): Entry[] => [drive(240), rest(45), drive(240), rest(45), drive(120), rest(750)];

  it('accepts 10h on two days of a week', () => {
    const days = timeline('2024-01-01', [rest(360), ...tenHours(), ...tenHours(), ...cleanDay(), rest(5000)]);
    assert.deepEqual(rules(days), []);
  });

  it('flags the third 10h day in a fixed week', () => {
    const days = timeline('2024-01-01', [rest(360), ...tenHours(), ...tenHours(), ...tenHours(), rest(5000)]);
    const found = analyzeDrivingTimes(days).infringements;
    assert.deepEqual(found.map((i) => i.rule), ['daily_driving']);
    assert.equal(found[0]!.measuredMinutes, 600);
    assert.equal(found[0]!.limitMinutes, 540);
    assert.equal(found[0]!.severity, 'minor');
    assert.ok(found[0]!.start.startsWith('2024-01-03'));
  });

  it('counts the extensions per fixed week, not per rolling period', () => {
    // Sun 2024-01-07 and Mon..Tue of the next week: only two 10h days fall in either week.
    const days = timeline('2023-12-31', [rest(360), ...tenHours(), ...tenHours(), ...tenHours(), rest(5000)]);
    assert.deepEqual(rules(days), []);
  });

  it('flags more than 10h', () => {
    const days = timeline('2024-01-01', [rest(360), drive(270), rest(45), drive(270), rest(45), drive(120), rest(1500)]);
    const found = analyzeDrivingTimes(days).infringements;
    assert.deepEqual(found.map((i) => i.rule), ['daily_driving']);
    assert.equal(found[0]!.measuredMinutes, 660);
    assert.equal(found[0]!.limitMinutes, 600);
  });
});

describe('daily rest (Art. 8(2))', () => {
  it('flags an 8h rest', () => {
    const days = timeline('2024-01-01', [
      rest(420),
      drive(240),
      rest(45),
      drive(120),
      work(315), // until 18:00
      rest(480),
      drive(120),
      rest(3000),
    ]);
    const found = analyzeDrivingTimes(days).infringements;
    assert.deepEqual(found.map((i) => i.rule), ['daily_rest']);
    assert.equal(found[0]!.measuredMinutes, 480);
    assert.equal(found[0]!.limitMinutes, 540);
  });

  it('accepts a 9h reduced rest and a 3h + 9h split rest', () => {
    const reduced = timeline('2024-01-01', [rest(420), ...cycle(240, 120, 540), ...cycle(240, 120, 840), rest(3000)]);
    assert.deepEqual(rules(reduced), []);
    assert.equal(analyzeDrivingTimes(reduced).dailyRests[0]!.kind, 'reduced');

    const split = timeline('2024-01-01', [
      rest(420),
      drive(240),
      rest(45),
      drive(120),
      rest(200),
      work(120),
      rest(560),
      drive(60),
      rest(3000),
    ]);
    const report = analyzeDrivingTimes(split);
    assert.deepEqual(report.infringements, []);
    assert.equal(report.dailyRests[0]!.kind, 'split');
  });

  it('flags the fourth reduced rest between weekly rests', () => {
    const reducedCycle = (): Entry[] => cycle(240, 120, 600);
    const three = timeline('2024-01-01', [rest(420), ...reducedCycle(), ...reducedCycle(), ...reducedCycle(), drive(60), rest(3000)]);
    assert.deepEqual(rules(three), []);
    const four = timeline('2024-01-01', [
      rest(420),
      ...reducedCycle(),
      ...reducedCycle(),
      ...reducedCycle(),
      ...reducedCycle(),
      drive(60),
      rest(3000),
    ]);
    const found = analyzeDrivingTimes(four).infringements;
    assert.deepEqual(found.map((i) => i.rule), ['daily_rest_reduced_limit']);
    assert.equal(found[0]!.measuredMinutes, 600);
  });

  it('allows a 9h rest within 30h for crews and flags the same data without the crew flag', () => {
    const entries = (crew: boolean): Entry[] => [
      rest(420),
      ['driving', 240, { crew }],
      ['rest', 45, { crew }],
      ['driving', 240, { crew }],
      ['work', 435, { crew }], // until 22:00 (E + 16h)
      rest(540), // until 07:00, 25h after the start of the period
      ['driving', 120, { crew }],
      rest(2400),
    ];
    assert.deepEqual(rules(timeline('2024-01-01', entries(true))), []);
    const solo = analyzeDrivingTimes(timeline('2024-01-01', entries(false))).infringements;
    assert.deepEqual(solo.map((i) => i.rule), ['daily_rest']);
    assert.equal(solo[0]!.measuredMinutes, 480);
  });
});

describe('weekly rest (Art. 8(6))', () => {
  it('flags eight days of work without a 24h rest', () => {
    const entries: Entry[] = [rest(420), ...Array.from({ length: 8 }, () => cleanDay()).flat()];
    const found = analyzeDrivingTimes(timeline('2024-01-01', entries)).infringements;
    assert.ok(found.some((i) => i.rule === 'weekly_rest'));
    const weekly = found.find((i) => i.rule === 'weekly_rest')!;
    assert.equal(weekly.limitMinutes, 1440);
    assert.equal(weekly.measuredMinutes, 900);
  });

  it('accepts a reduced 24h weekly rest on day 6', () => {
    const entries: Entry[] = [rest(420), ...cleanDay(), ...cleanDay(), ...cleanDay(), ...cleanDay(), ...cleanDay(), ...cleanDay(900 + 1440 - 900)];
    const report = analyzeDrivingTimes(timeline('2024-01-01', entries));
    assert.deepEqual(report.infringements, []);
    assert.equal(report.weeklyRests[0]!.kind, 'reduced');
  });
});

describe('weekly and two-week driving (Art. 6(2), 6(3))', () => {
  it('flags more than 56h in a week', () => {
    const day = (): Entry[] => cycle(270, 270, 855);
    const entries: Entry[] = [rest(420), ...Array.from({ length: 7 }, day).flat()];
    const found = analyzeDrivingTimes(timeline('2024-01-01', entries)).infringements;
    const weekly = found.find((i) => i.rule === 'weekly_driving')!;
    assert.equal(weekly.measuredMinutes, 7 * 540);
    assert.equal(weekly.limitMinutes, 3360);
    assert.equal(weekly.severity, 'serious');
  });

  it('accepts 48h in each of two weeks only up to 90h and flags 96h', () => {
    const day = (): Entry[] => cycle(240, 240, 915);
    const week = (): Entry[] => [...Array.from({ length: 5 }, day).flat(), drive(240), rest(45), drive(240), rest(915 + 1440)];
    const two = timeline('2024-01-01', [rest(420), ...week(), ...week()]);
    const found = analyzeDrivingTimes(two).infringements;
    assert.deepEqual(found.map((i) => i.rule), ['two_week_driving']);
    assert.equal(found[0]!.measuredMinutes, 2 * 6 * 480);
    assert.equal(found[0]!.limitMinutes, 5400);

    const one = timeline('2024-01-01', [rest(420), ...week()]);
    assert.deepEqual(rules(one), []);
  });
});

describe('time zones', () => {
  it('moves day boundaries without changing the findings', () => {
    const days = timeline('2024-01-01', [rest(1380), ...cleanDay(), rest(1000)]); // driving 23:00 UTC Monday
    const utc = analyzeDrivingTimes(days);
    const helsinki = analyzeDrivingTimes(days, { timeZone: 'Europe/Helsinki' });
    assert.deepEqual(helsinki.infringements, utc.infringements);
    assert.equal(utc.days[0]!.date, '2024-01-01');
    assert.equal(helsinki.days[0]!.date, '2024-01-01');
    const total = (r: typeof utc): number => r.days.reduce((s, d) => s + d.driving, 0);
    assert.equal(total(helsinki), total(utc));
    // 23:00 UTC is 01:00 on Tuesday in Helsinki (UTC+2).
    assert.equal(helsinki.days.find((d) => d.date === '2024-01-02')!.driving, 435);
    assert.equal(utc.days.find((d) => d.date === '2024-01-01')!.driving, 60);
  });
});

describe('findings from the audit', () => {
  it('finishes in a zone that moves its clock by two hours', () => {
    // Antarctica/Troll goes back from UTC+2 to UTC+0 on 2024-10-27, a 26-hour day.
    const days = timeline('2024-10-25', [rest(360), ...cleanDay(), ...cleanDay(), ...cleanDay(), rest(3000)]);
    const report = analyzeDrivingTimes(days, { timeZone: 'Antarctica/Troll' });
    assert.deepEqual(report.infringements, []);
    assert.ok(report.days.some((d) => d.date === '2024-10-27'));
  });

  it('keeps every date in a zone that skips midnight', () => {
    // America/Havana jumps from 00:00 to 01:00 on 2024-03-10.
    const days = timeline('2024-03-08', [rest(360), ...cleanDay(), ...cleanDay(), ...cleanDay(), rest(3000)]);
    const dates = analyzeDrivingTimes(days, { timeZone: 'America/Havana' }).days.map((d) => d.date);
    assert.deepEqual(dates.slice(0, 4), ['2024-03-07', '2024-03-08', '2024-03-09', '2024-03-10']);
  });

  it('flags the daily driving of a period the data ends in', () => {
    const report = analyzeDrivingTimes(timeline('2024-01-01', [rest(360), drive(270), rest(45), drive(270), rest(45), drive(120)]));
    assert.deepEqual(report.infringements.map((i) => [i.rule, i.measuredMinutes]), [['daily_driving', 660]]);
    assert.equal(report.remainingToday, 0);
  });

  it('keeps counting daily driving until a rest of at least 9h', () => {
    // 8h of driving on each side of the 24h mark, with only work between them.
    const days = timeline('2024-01-01', [rest(360), drive(240), rest(45), drive(240), work(915), rest(45), drive(240), rest(45), drive(240), rest(2000)]);
    const found = analyzeDrivingTimes(days).infringements;
    assert.deepEqual(found.map((i) => i.rule).sort(), ['daily_driving', 'daily_rest']);
    assert.equal(found.find((i) => i.rule === 'daily_driving')!.measuredMinutes, 960);
  });

  it('uses up an extension on a day over 10h', () => {
    const elevenHours: Entry[] = [drive(270), rest(45), drive(270), rest(45), drive(120), rest(690)];
    const tenHours: Entry[] = [drive(240), rest(45), drive(240), rest(45), drive(120), rest(750)];
    const days = timeline('2024-01-01', [rest(360), ...elevenHours, ...tenHours, ...tenHours, rest(5000)]);
    const found = analyzeDrivingTimes(days).infringements;
    assert.deepEqual(found.map((i) => [i.rule, i.measuredMinutes, i.limitMinutes]), [
      ['daily_driving', 660, 600],
      ['daily_driving', 600, 540],
    ]);
  });

  it('needs the crew flag on every activity after the first hour', () => {
    const entries: Entry[] = [
      rest(420),
      ['driving', 240, { crew: true }],
      rest(45),
      drive(240),
      work(435),
      rest(540),
      drive(120),
      rest(2400),
    ];
    assert.deepEqual(rules(timeline('2024-01-01', entries)), ['daily_rest']);
  });

  it('flags two reduced weekly rests in a row', () => {
    const week = (weeklyRest: number): Entry[] => [...Array.from({ length: 5 }, () => cleanDay()).flat(), ...cleanDay(weeklyRest)];
    const twice = analyzeDrivingTimes(timeline('2024-01-01', [rest(420), ...week(1440), ...week(1440), drive(60)]));
    assert.deepEqual(twice.weeklyRests.map((r) => r.kind), ['reduced', 'reduced']);
    assert.deepEqual(twice.infringements.map((i) => i.rule), ['weekly_rest_reduced_consecutive']);
    const alternating = analyzeDrivingTimes(timeline('2024-01-01', [rest(420), ...week(1440), ...week(2700), drive(60)]));
    assert.deepEqual(alternating.infringements, []);
  });

  it('counts activities entered manually while the card was out', () => {
    const m: Flags = { cardInserted: false, manual: true };
    const entries: Entry[] = [rest(360), ['driving', 270, m], ['rest', 45, m], ['driving', 270, m], ['rest', 45, m], ['driving', 120, m], rest(1500)];
    assert.deepEqual(rules(timeline('2024-01-01', entries)), ['daily_driving']);
  });
});

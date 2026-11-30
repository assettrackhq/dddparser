import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { analyzeDrivingTimes, dayIntervals, daySummary, parseCard } from '../src/index.ts';

const docs = dirname(decodeURIComponent(new URL(import.meta.url).pathname));
const card = parseCard(readFileSync(resolve(docs, '../test/fixtures/way-platform/005/card.ddd')));
const days = (card.gen2 ?? card.gen1).activity;
if (!days || days.length < 7) throw new Error('Expected at least seven activity days');
const week = days.slice(-7);
const report = analyzeDrivingTimes(days);
const windowStart = `${week[0]!.date}T00:00:00Z`;
const windowEnd = new Date(Date.parse(`${week.at(-1)!.date}T00:00:00Z`) + 86400000).toISOString();
const infringements = report.infringements.filter((item) => item.start >= windowStart && item.start < windowEnd);
const colours = { driving: '#0969da', work: '#bf8700', availability: '#8250df', rest: '#d0d7de' };
const escape = (value: string | number) => String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
const hm = (minutes: number) => `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}`;
const text = (x: number, y: number, value: string | number, attrs = '') => `<text x="${x}" y="${y}" ${attrs}>${escape(value)}</text>`;
const rect = (x: number, y: number, width: number, height: number, attrs = '') => `<rect x="${x}" y="${y}" width="${width}" height="${height}" ${attrs}/>`;
function frame(title: string, subtitle: string, height: number, body: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="${height}" viewBox="0 0 960 ${height}" role="img" aria-labelledby="title description">
<title id="title">${escape(title)}</title><desc id="description">${escape(subtitle)}</desc>
<style>
text { font-family: system-ui, -apple-system, 'Segoe UI', Helvetica, Arial, sans-serif; fill: #1f2328; font-size: 13px; }
.secondary { fill: #656d76; } .heading { font-size: 16px; font-weight: 650; }
.problem { fill: #cf222e; } .green { fill: #1a7f37; }
</style>
${rect(1, 1, 958, height - 2, 'rx="20" fill="#ffffff" stroke="#d0d7de"')}
${text(40, 58, title, 'style="font-size:28px;font-weight:700"')}
${text(40, 87, subtitle, 'class="secondary"')}
${body}
</svg>\n`;
}
function legend(y: number): string {
  return Object.entries(colours).map(([name, colour], i) => rect(40 + i * 160, y, 12, 12, `rx="3" fill="${colour}"`) + text(60 + i * 160, y + 11, name, 'class="secondary"')).join('');
}
function bars(markers: boolean): string {
  const left = 156;
  const width = 600;
  const rowHeight = markers ? 60 : 48;
  let svg = text(40, 135, 'Date · UTC', 'class="secondary"') + text(780, 135, 'Driving · distance', 'class="secondary"');
  for (let hour = 0; hour <= 24; hour += 3) {
    const x = left + hour / 24 * width;
    svg += text(x, 135, String(hour).padStart(2, '0'), 'text-anchor="middle" class="secondary"');
    svg += `<path d="M${x} 143 V${166 + 6 * rowHeight + 24}" stroke="#d8dee4" fill="none"/>`;
  }
  week.forEach((day, row) => {
    const y = 166 + row * rowHeight;
    svg += text(40, y + 16, day.date);
    svg += rect(left, y, width, 24, 'fill="#f6f8fa"');
    for (const iv of dayIntervals(day)) {
      svg += `<g><title>${escape(`${day.date} · ${iv.activity} · ${iv.start}–${iv.end} minutes UTC`)}</title>${rect(left + iv.start / 1440 * width, y, (iv.end - iv.start) / 1440 * width, 24, `fill="${colours[iv.activity]}"`)}</g>`;
    }
    svg += rect(left, y, width, 24, 'fill="none" stroke="#d0d7de"');
    svg += text(780, y + 16, `${hm(daySummary(day).driving)} · ${day.distanceKm} km`);
    if (markers) {
      const items = infringements.map((item, i) => ({ item, number: i + 1 })).filter(({ item }) => item.start.slice(0, 10) === day.date);
      let previous = left - 24;
      for (const { item, number } of items) {
        const minute = (Date.parse(item.start) - Date.parse(`${day.date}T00:00:00Z`)) / 60000;
        const x = left + minute / 1440 * width;
        const labelX = Math.max(x, previous + 24);
        previous = labelX;
        svg += `<g><title>${escape(`${item.rule} · ${item.severity} · ${item.start}–${item.end}: ${item.message}`)}</title><path d="M${x} ${y + 24} V${y + 28} L${labelX} ${y + 34}" fill="none" stroke="#cf222e" stroke-width="1.5"/><circle cx="${labelX}" cy="${y + 42}" r="9" fill="#ffffff" stroke="#cf222e"/>${text(labelX, y + 46, number, 'text-anchor="middle" class="problem" style="font-size:11px;font-weight:650"')}</g>`;
      }
    }
  });
  return svg;
}
const source = `${week[0]!.date} – ${week.at(-1)!.date} · ${card.gen2 ? 'Gen2' : 'Gen1'} · fixture way-platform/005/card.ddd`;
const activity = frame('A week from a driver card', source, 620,
  bars(false) + legend(528) + text(40, 579, '24-hour activity bars · 00–24 UTC · totals from daySummary(), distance from the card', 'class="secondary"'));

// Count every rule in the full report, including zero-count rules documented by the API.
const counts = new Map(['continuous_driving', 'daily_driving', 'daily_rest', 'daily_rest_reduced_limit', 'weekly_driving', 'two_week_driving', 'weekly_rest'].map((rule) => [rule, 0]));
for (const item of report.infringements) counts.set(item.rule, (counts.get(item.rule) ?? 0) + 1);
let details = text(40, 687, `Infringements starting in this window · ${infringements.length}`, 'class="heading"');
infringements.forEach((item, i) => {
  const y = 716 + i * 45;
  details += `<g><title>${escape(item.message)}</title>${text(40, y, `${i + 1} · ${item.rule} · ${item.severity.replaceAll('_', ' ')}`, 'class="problem"')}${text(62, y + 18, `${item.start.replace('T', ' ')} → ${item.end.replace('T', ' ')}`, 'class="secondary"')}</g>`;
});
if (!infringements.length) details += text(40, 716, 'No infringements start in this window.', 'class="green"');
const tableY = 730 + infringements.length * 45;
let summary = `<path d="M40 ${tableY - 20} H920" stroke="#d8dee4"/>` + text(40, tableY + 12, `Whole file · ${days.length} activity days`, 'class="heading"');
summary += rect(40, tableY + 30, 420, 240, 'rx="10" fill="#f6f8fa" stroke="#d0d7de"');
summary += text(58, tableY + 55, 'Rule', 'class="secondary"') + text(438, tableY + 55, 'Count', 'text-anchor="end" class="secondary"');
[...counts].forEach(([rule, count], i) => {
  summary += text(58, tableY + 83 + i * 25, rule) + text(438, tableY + 83 + i * 25, count, 'text-anchor="end"');
});
summary += rect(490, tableY + 30, 430, 160, 'rx="10" fill="#f6f8fa" stroke="#d0d7de"');
summary += text(510, tableY + 57, 'Driving time left at the end of the file', 'class="heading"');
summary += text(510, tableY + 95, 'remainingToday') + text(890, tableY + 95, hm(report.remainingToday), 'text-anchor="end"');
summary += text(510, tableY + 133, 'remainingThisWeek') + text(890, tableY + 133, hm(report.remainingThisWeek), 'text-anchor="end"');
summary += text(40, tableY + 310, 'Indicative: ferries/trains, national derogations and Art. 12 are not considered.', 'class="secondary"');
const compliance = frame('561/2006 check', source, tableY + 343,
  bars(true) + legend(610) + text(700, 621, 'Red numbers: infringement starts', 'class="problem"') + details + summary);
for (const [name, svg] of [['activity-week.svg', activity], ['compliance.svg', compliance]]) {
  const path = resolve(docs, name!);
  writeFileSync(path, svg!);
  console.log(path);
}

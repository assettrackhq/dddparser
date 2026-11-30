#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { daySummary } from './activity.ts';
import { parseDriverCard, ParseError } from './index.ts';

const args = process.argv.slice(2);
const json = args.includes('--json');
const path = args.find((a) => !a.startsWith('-'));

if (!path || args.includes('--help') || args.includes('-h')) {
  console.log('Usage: dddparser <file.ddd> [--json]');
  process.exit(path ? 0 : 1);
}

try {
  const card = parseDriverCard(readFileSync(path));
  if (json) {
    const { files, ...rest } = card;
    console.log(JSON.stringify(rest, null, 2));
  } else {
    printSummary(card);
  }
} catch (e) {
  if (e instanceof ParseError) {
    console.error(`dddparser: ${e.message}`);
    process.exit(2);
  }
  throw e;
}

function printSummary(card: ReturnType<typeof parseDriverCard>): void {
  const app = card.gen2 ?? card.gen1;
  const id = app.identification ?? card.gen1.identification;
  const hm = (m: number) => `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`;

  console.log(`Generation:  ${card.generation}`);
  if (id) {
    console.log(`Driver:      ${id.surname}, ${id.firstNames}`);
    console.log(`Card:        ${id.issuingNation ?? '?'} ${id.cardNumber} (expires ${id.expiryDate?.slice(0, 10) ?? '?'})`);
  }
  if (app.lastDownload) console.log(`Downloaded:  ${app.lastDownload}`);

  const days = app.activity ?? [];
  console.log(`Days:        ${days.length}${days.length ? ` (${days[0]!.date} … ${days.at(-1)!.date})` : ''}`);
  console.log(`Vehicles:    ${app.vehicles?.length ?? 0}`);
  console.log(`Places:      ${app.places?.length ?? 0}`);
  console.log(`Events:      ${app.events?.length ?? 0}, faults: ${app.faults?.length ?? 0}`);

  if (days.length) {
    console.log('\nLast 7 days (UTC):  date        drive   work   avail   rest    km');
    for (const day of days.slice(-7)) {
      const s = daySummary(day);
      console.log(
        `                    ${day.date}  ${hm(s.driving).padStart(5)}  ${hm(s.work).padStart(5)}  ${hm(s.availability).padStart(5)}  ${hm(s.rest).padStart(5)}  ${String(day.distanceKm).padStart(5)}`,
      );
    }
  }
}

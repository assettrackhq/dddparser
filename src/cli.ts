#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import {
  analyzeDrivingTimes,
  anonymize,
  daySummary,
  parseCard,
  ParseError,
  parseVehicleUnit,
  slotActivityDay,
  verifyCard,
  verifyVehicleUnit,
  type ActivityDay,
  type Card,
  type VehicleUnitDownload,
  type VerificationReport,
} from './index.ts';

const USAGE = `Usage: dddparser <file.ddd> [options]

Reads a tachograph driver/workshop/control/company card or vehicle unit download.

Options:
  --json         print the parsed data as JSON
  --verify       check certificate chains and signatures against the EU root keys
  --compliance   check driving and rest times against Regulation (EC) 561/2006
  --anonymize    replace names, card numbers, VINs and plates (with --json)
  -h, --help     show this help`;

const hm = (m: number) => `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`;

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const path = args.find((a) => !a.startsWith('-'));

if (!path || flag('--help') || flag('-h')) {
  console.log(USAGE);
  process.exit(path ? 0 : 1);
}

try {
  const bytes = readFileSync(path);
  const isVu = bytes[0] === 0x76;
  const parsed: Card | VehicleUnitDownload = isVu ? parseVehicleUnit(bytes) : parseCard(bytes);
  const days = isVu ? vuDays(parsed as VehicleUnitDownload) : cardDays(parsed as Card);
  const verification = flag('--verify')
    ? await (isVu ? verifyVehicleUnit(parsed as VehicleUnitDownload) : verifyCard(bytes))
    : undefined;
  const compliance = flag('--compliance') ? analyzeDrivingTimes(days) : undefined;

  if (flag('--json')) {
    const data = flag('--anonymize') ? anonymize(parsed) : withoutBytes(parsed);
    console.log(JSON.stringify({ ...data, verification, compliance }, jsonBytes, 2));
  } else {
    if (isVu) printVu(parsed as VehicleUnitDownload);
    else printCard(parsed as Card);
    printDays(days);
    if (verification) printVerification(verification);
    if (compliance) printCompliance(compliance);
    for (const w of parsed.warnings) console.log(`Warning:     ${w}`);
  }
  if (verification && !verification.valid) process.exitCode = 3;
} catch (e) {
  if (e instanceof ParseError) {
    console.error(`dddparser: ${e.message}`);
    process.exit(2);
  }
  throw e;
}

function cardDays(card: Card): ActivityDay[] {
  return (card.gen2 ?? card.gen1).activity ?? [];
}

function vuDays(vu: VehicleUnitDownload): ActivityDay[] {
  return vu.activities.map((d) => slotActivityDay(d, 'driver'));
}

function withoutBytes<T extends { files?: unknown; transfers?: unknown }>(data: T): Omit<T, 'files' | 'transfers'> {
  const { files, transfers, ...rest } = data;
  return rest;
}

function jsonBytes(_key: string, value: unknown): unknown {
  return value instanceof Uint8Array ? Buffer.from(value).toString('hex') : value;
}


function printCard(card: Card): void {
  const app = card.gen2 ?? card.gen1;
  const id = app.identification ?? card.gen1.identification;
  const version = card.gen2Version === 2 ? ' v2' : '';
  console.log(`Card:        ${card.cardType}, generation ${card.generation}${version}`);
  if (id) {
    const holder = [id.surname, id.firstNames].filter(Boolean).join(', ');
    if (id.organisationName) console.log(`Organisation: ${id.organisationName}`);
    if (holder) console.log(`Holder:      ${holder}`);
    console.log(`Number:      ${id.issuingNation ?? '?'} ${id.cardNumber} (expires ${id.expiryDate?.slice(0, 10) ?? '?'})`);
  }
  if (app.lastDownload) console.log(`Downloaded:  ${app.lastDownload}`);
  console.log(`Vehicles:    ${app.vehicles?.length ?? 0}`);
  console.log(`Places:      ${app.places?.length ?? 0}`);
  console.log(`Events:      ${app.events?.length ?? 0}, faults: ${app.faults?.length ?? 0}`);
  if (app.borderCrossings) console.log(`Borders:     ${app.borderCrossings.length}`);
  if (app.loadUnloadOperations) console.log(`Load/unload: ${app.loadUnloadOperations.length}`);
  if (app.calibrations) console.log(`Calibrations: ${app.calibrations.length}`);
  if (app.controllerActivities) console.log(`Controls:    ${app.controllerActivities.length}`);
  if (app.companyActivities) console.log(`Company activities: ${app.companyActivities.length}`);
}

function printVu(vu: VehicleUnitDownload): void {
  console.log(`Vehicle unit: ${vu.generation}`);
  console.log(`Transfers:   ${vu.transfers.map((t) => t.name).join(', ')}`);
  console.log(`Calibrations: ${vu.technicalData?.calibrations.length ?? 0}`);
}

function printDays(days: ActivityDay[]): void {
  console.log(`Days:        ${days.length}${days.length ? ` (${days[0]!.date} … ${days.at(-1)!.date})` : ''}`);
  if (!days.length) return;
  console.log('\nLast 7 days (UTC):  date        drive   work   avail   rest    km');
  for (const day of days.slice(-7)) {
    const s = daySummary(day);
    console.log(
      `                    ${day.date}  ${hm(s.driving).padStart(5)}  ${hm(s.work).padStart(5)}  ${hm(s.availability).padStart(5)}  ${hm(s.rest).padStart(5)}  ${String(day.distanceKm).padStart(5)}`,
    );
  }
  console.log();
}

function printVerification(report: VerificationReport): void {
  console.log(`Signatures:  ${report.valid ? 'valid' : 'NOT valid'}`);
  for (const g of report.generations) {
    const bad = g.items.filter((i) => !i.ok).length;
    const chain = g.chain.map((s) => `${s.role} ${s.ok ? 'ok' : 'failed'}`).join(' → ');
    console.log(`  Gen${g.generation}: ${chain}; ${g.items.length - bad}/${g.items.length} signed items ok`);
    const firstError = g.error ?? g.chain.find((s) => !s.ok)?.error;
    if (firstError) console.log(`        ${firstError}`);
  }
  if (report.error) console.log(`  ${report.error}`);
}

function printCompliance(report: ReturnType<typeof analyzeDrivingTimes>): void {
  console.log(`561/2006:    ${report.infringements.length} infringements (indicative)`);
  const byRule = new Map<string, number>();
  for (const i of report.infringements) byRule.set(i.rule, (byRule.get(i.rule) ?? 0) + 1);
  for (const [rule, n] of byRule) console.log(`  ${rule.padEnd(26)} ${n}`);
  for (const i of report.infringements.slice(-5)) console.log(`  ${i.start.slice(0, 16)}  ${i.severity.padEnd(12)} ${i.message}`);
  console.log(`  Driving left: today ${hm(report.remainingToday)}, this week ${hm(report.remainingThisWeek)}`);
}

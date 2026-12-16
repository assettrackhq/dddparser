# dddparser

Parse EU digital tachograph downloads (`.ddd`, `.v1b`, `.c1b`, `.tgd`) in Node.js and the browser.

- **All card types**: driver, workshop, control and company cards, generation 1, 2 and 2 version 2
- **Vehicle unit downloads**: overview, activities, events and faults, detailed speed, technical data
- **Signature verification**: Gen1 RSA and Gen2 ECDSA certificate chains up to the embedded EU root keys
- **Driving and rest times** checked against Regulation (EC) 561/2006
- **Anonymization** of names, card numbers, VINs, plates and positions
- **Lenient**: a damaged file returns everything before the damage plus `warnings`
- Zero dependencies, TypeScript types, ES module, MIT

```bash
npm install dddparser
```

## What is in a `.ddd` file

![Structure of a card download](docs/ddd-structure.svg)

A card download is a list of elementary files (EF). Each record carries a 2-byte file id, a byte that tells data from signature and Gen1 from Gen2, and a 2-byte length. Gen2 cards hold both a Gen1 and a Gen2 copy of the data. A vehicle unit download is a list of transfers instead, each starting with `0x76` and a transfer type.

![How a file is processed](docs/pipeline.svg)

## Quick start

```ts
import { readFileSync } from 'node:fs';
import { parseCard, parseVehicleUnit, daySummary } from 'dddparser';

const bytes = readFileSync('driver.ddd');

if (bytes[0] === 0x76) {
  const vu = parseVehicleUnit(bytes);        // vehicle unit download
  console.log(vu.generation, vu.overview?.vin, vu.warnings);
} else {
  const card = parseCard(bytes);             // driver, workshop, control or company card
  const app = card.gen2 ?? card.gen1;
  console.log(card.cardType, app.identification?.surname, card.warnings);

  for (const day of app.activity ?? []) {
    const { driving, work, availability, rest } = daySummary(day); // minutes
    console.log(day.date, driving, work, availability, rest, day.distanceKm);
  }
}
```

In the browser, pass the bytes of a file input:

```ts
const bytes = new Uint8Array(await input.files![0]!.arrayBuffer());
const card = parseCard(bytes);
```

## A week of activity

![A driver's week rendered from the parsed data](docs/activity-week.svg)

Each day is a list of activity changes. `dayIntervals(day)` turns it into contiguous intervals covering 00:00–24:00 UTC, and `daySummary(day)` adds up the minutes. The chart above is drawn by [`docs/render.ts`](docs/render.ts) from the anonymised test card `test/fixtures/way-platform/005/card.ddd`.

## Driving and rest times (561/2006)

```ts
import { analyzeDrivingTimes } from 'dddparser';

const report = analyzeDrivingTimes(app.activity ?? [], { timeZone: 'Europe/Helsinki' });
report.infringements;    // { rule, severity, start, end, measuredMinutes, limitMinutes, message }[]
report.remainingToday;   // driving minutes left in the current daily period
report.remainingThisWeek;
```

![Infringements found in the test card](docs/compliance.svg)

| Rule | Article | Limit |
| --- | --- | --- |
| `continuous_driving` | 7 | 4h30 without a 45 min break (or 15 + 30 min) |
| `daily_driving` | 6(1) | 9h, 10h at most twice a week |
| `weekly_driving` | 6(2) | 56h in a fixed week |
| `two_week_driving` | 6(3) | 90h in two consecutive weeks |
| `daily_rest` | 8(2) | 11h (or 3h + 9h, or reduced 9h) within 24h; 9h within 30h with two drivers |
| `daily_rest_reduced_limit` | 8(4) | at most three reduced daily rests between weekly rests |
| `weekly_rest` | 8(6) | 45h (or reduced 24h) within six 24h periods |
| `weekly_rest_reduced_consecutive` | 8(6) | no two reduced weekly rests in a row |

Severity (`minor`, `serious`, `very_serious`) is a simplified reading of Annex I of Regulation (EU) 2016/403. **The result is indicative, not certified analysis software.** Not handled: ferry/train interruptions (Art. 9), exemptions and derogations (Art. 3, 12, 13), compensation of reduced weekly rests, the two consecutive reduced weekly rests allowed in international goods transport, the 12-day coach exception.

## Signature verification

```ts
import { verifyCard, verifyVehicleUnit } from 'dddparser';

const report = await verifyCard(bytes);               // or verifyVehicleUnit(parseVehicleUnit(bytes))
report.valid;                                          // every chain and every signed item is valid
for (const g of report.generations) {
  g.chain;  // root → (link) → member state CA → card/VU certificate, each { role, ok, error? }
  g.items;  // one result per signed EF or transfer
}
```

![Certificate chains](docs/verification.svg)

- Gen1: RSA-1024 certificates (ISO/IEC 9796-2) and RSASSA-PKCS1-v1_5 SHA-1 signatures.
- Gen2: CV certificates and ECDSA on the six curves of Annex 1C (NIST P-256/384/521, brainpoolP256r1/384r1/512r1).
- The European Root CA keys for Gen1 and Gen2 are embedded (`ERCA_GEN1_ROOT_KEY`, `ERCA_GEN2_ROOT_CERTIFICATE`). Add others with `gen1Roots`, `gen2Roots` and `linkCertificates`.
- Certificate validity dates are checked only when you pass `at` (for example the download time).
- Uses Web Crypto (`crypto.subtle`) for hashing, so it works in Node and modern browsers.

## Anonymization

```ts
import { anonymize } from 'dddparser';

const safe = anonymize(card, { salt: 'project-x', keepCountries: false, gnssPrecision: 1 });
```

Names, organisation names and addresses, birth dates, card and licence numbers, VINs and plates are replaced by pseudonyms. The same input and salt give the same pseudonym, so the data stays joinable across files. Positions are rounded. This is pseudonymization: timing and distance patterns stay in the data.

## Command line

```console
$ npx dddparser test/fixtures/way-platform/005/card.ddd --compliance
Card:        driver, generation 2
Holder:      Doe, John
Number:      FIN DRIVER0000000100 (expires 2024-12-31)
Downloaded:  2026-03-09T17:49:05Z
Vehicles:    200
Places:      112
Events:      2, faults: 6
Days:        402 (2020-01-01 … 2021-02-05)

Last 7 days (UTC):  date        drive   work   avail   rest    km
                    2021-02-04  19h30   3h30   0h00   1h00    374
                    2021-02-05  19h00   4h00   0h00   1h00    169

561/2006:    406 infringements (indicative)
  continuous_driving         134
  daily_rest                 143
  ...
  Driving left: today 0h00, this week 4h30
```

| Option | |
| --- | --- |
| `--json` | Print the parsed data as JSON (byte arrays as hex) |
| `--verify` | Check certificate chains and signatures; exit code 3 when not valid |
| `--compliance` | Check driving and rest times |
| `--anonymize` | Pseudonymize the JSON output |

Exit code 2 means the file could not be parsed at all.

## Output

### Cards

`parseCard(bytes)` returns:

```ts
interface Card {
  cardType: 'driver' | 'workshop' | 'control' | 'company';
  generation: 1 | 2;
  gen2Version?: 1 | 2;          // Gen2 version 2 cards (2023+ smart tachograph)
  gen1: CardApplicationData;
  gen2?: CardApplicationData;
  files: RawFile[];             // every record, signatures and certificates included
  warnings: string[];
}
```

| Field | Card file | Cards | Gen |
| --- | --- | --- | --- |
| `identification` | Identification: number, holder or organisation, validity | all | 1, 2 |
| `drivingLicence` | Driving_Licence_Info | driver | 1, 2 |
| `lastDownload` | Card_Download | driver, workshop | 1, 2 |
| `activity` | Driver_Activity_Data: days, oldest first | driver, workshop | 1, 2 |
| `vehicles` | Vehicles_Used | driver, workshop | 1, 2 (+ VIN) |
| `places` | Places: start and end of daily work | driver, workshop | 1, 2 (+ GNSS) |
| `events`, `faults` | Events_Data, Faults_Data | driver, workshop | 1, 2 |
| `currentUsage`, `controlActivity`, `specificConditions` | | driver, workshop | 1, 2 |
| `vehicleUnits`, `gnssPlaces` | Vehicle_Units_Used, GNSS_Places | driver, workshop | 2 |
| `borderCrossings`, `loadUnloadOperations`, `loadTypeEntries` | Border crossings, load/unload, load type | driver, workshop | 2 v2 |
| `calibrations` | Calibration records | workshop | 1, 2 |
| `controllerActivities` | Controller_Activity_Data | control | 1, 2 |
| `companyActivities` | Company_Activity_Data | company | 1, 2 |

Gen2 version 2 place authentication statuses are merged into `places` and `gnssPlaces` (`authenticated`).

### Vehicle units

`parseVehicleUnit(bytes)` returns `{ generation, overview, activities, eventsAndFaults, detailedSpeed, technicalData, transfers, warnings }` with `generation` one of `gen1`, `gen2`, `gen2v2`. Each activity day has the changes of both slots; `slotActivityDay(day, 'driver')` gives one slot for `dayIntervals` and `daySummary`. A day's distance is its midnight odometer minus the previous day's.

### Conventions

- Times are ISO 8601 strings in UTC; activity minutes count from 00:00 UTC of `date`.
- Cyclic buffers come out in chronological order, empty slots removed.
- Countries are distinguishing signs (`FIN`, `D`, `PL`, `UK`…).
- Unknown values are `null`: unset dates, "unknown" coordinates, odometer `0xFFFFFF`.

### Errors and damaged files

Records that cannot be decoded are skipped and reported in `warnings`; everything else is returned. `ParseError` is thrown only when nothing can be read (not a tachograph file, empty data).

```ts
import { parseCard, ParseError } from 'dddparser';

try {
  const card = parseCard(bytes);
  if (card.warnings.length) console.warn(card.warnings);
} catch (e) {
  if (e instanceof ParseError) console.warn('Not a tachograph file:', e.message);
  else throw e;
}
```

`readFiles(bytes)` gives the raw records `{ fid, generation, signature, data }` and throws on the first framing error.

## Limitations

- Gen2 version 1 vehicle unit downloads are tested against Continental DTCO 4.0 downloads made with test certificates: every transfer signature verifies, the chain to the ERCA root cannot.
- Manufacturer-specific transfers (for example TREP `0x11` in Continental 4 Hz speed downloads) are not decoded: parsing stops there with a warning.
- A vehicle unit download that mixes generations is verified only for the generation of its certificates.
- Compliance analysis is indicative (see above); severity is simplified.
- Anonymization is pseudonymization, not full anonymization.

## Specification

Regulation (EU) 2016/799, Annex 1C, as amended by Regulation (EU) 2021/1228 (Gen2 version 2):

- Appendix 1: data dictionary
- Appendix 7: data downloading protocols
- Appendix 11: common security mechanisms

Regulation (EC) 561/2006, Articles 6–8, and Annex I of Regulation (EU) 2016/403 for infringement severity.

## Development

```bash
npm install
npm test            # node:test against golden JSON
npm run typecheck
npm run build       # emits dist/
node docs/render.ts # redraws docs/activity-week.svg and docs/compliance.svg
```

The source is plain TypeScript run directly by Node (type stripping, Node 22.18 or later), so tests need no build step. The published package needs Node 20 or later.

## Credits

Parts of the vehicle unit and security code are ported from [way-platform/tachograph-go](https://github.com/way-platform/tachograph-go), and the test fixtures in `test/fixtures/way-platform` and `test/fixtures/certs` come from its test data: Copyright (c) 2025 Way Data Technologies Oy, MIT License (see `test/fixtures/way-platform/LICENSE`). The `.ddd` files were assembled from that project's hexdumps with `assemble.py` and `assemble_vu.py`. Fixtures are not included in the published package.

## License

[MIT](LICENSE)

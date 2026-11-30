# dddparser

Parse EU tachograph **driver card** downloads (`.ddd`, `.c1b`, `.tgd`) into plain, typed JSON.

- Gen1 and Gen2 (smart tachograph) cards, both applications of a Gen2 card
- TypeScript types for every structure
- Zero runtime dependencies; runs in Node.js ≥ 18 and in the browser
- Command-line tool for a quick look at a file
- Tested field by field against an independent implementation

```bash
npm install dddparser
```

## Quick start

```ts
import { readFileSync } from 'node:fs';
import { parseDriverCard, daySummary } from 'dddparser';

const card = parseDriverCard(readFileSync('driver.ddd'));
const app = card.gen2 ?? card.gen1; // a Gen2 card carries a Gen1 copy as well

const id = app.identification!;
console.log(`${id.surname}, ${id.firstNames} — card ${id.issuingNation} ${id.cardNumber}`);

for (const day of app.activity ?? []) {
  const m = daySummary(day); // minutes: { rest, availability, work, driving }
  console.log(day.date, `driving ${m.driving} min`, `${day.distanceKm} km`);
}
```

### In the browser

```ts
const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
input.addEventListener('change', async () => {
  const bytes = new Uint8Array(await input.files![0]!.arrayBuffer());
  const card = parseDriverCard(bytes);
});
```

### Errors

Malformed input, truncated files and vehicle unit downloads throw `ParseError`:

```ts
import { parseDriverCard, ParseError } from 'dddparser';

try {
  parseDriverCard(bytes);
} catch (e) {
  if (e instanceof ParseError) console.warn('Not a readable driver card file:', e.message);
  else throw e;
}
```

## Command line

```console
$ npx dddparser driver.ddd
Generation:  2
Driver:      Doe, John
Card:        FIN DRIVER0000000100 (expires 2024-12-31)
Downloaded:  2026-03-09T17:49:05Z
Days:        402 (2020-01-01 … 2021-02-05)
Vehicles:    200
Places:      112
Events:      2, faults: 6

Last 7 days (UTC):  date        drive   work   avail   rest    km
                    2021-02-04  19h30   3h30   0h00   1h00    374
                    2021-02-05  19h00   4h00   0h00   1h00    169
```

`npx dddparser driver.ddd --json` prints the full parsed structure. Exit code 2 means the file could not be parsed.

## Output

`parseDriverCard(bytes)` returns:

```ts
interface DriverCard {
  generation: 1 | 2;            // highest generation in the file
  gen1: CardApplicationData;
  gen2?: CardApplicationData;   // Gen2 cards only
  files: RawFile[];             // every record of the download, signatures and certificates included
}
```

`CardApplicationData` holds one field per card file:

| Field | Card file (EF) | Gen1 | Gen2 |
| --- | --- | :-: | :-: |
| `identification` | Identification: card number, holder, validity | ✔ | ✔ |
| `drivingLicence` | Driving_Licence_Info | ✔ | ✔ |
| `lastDownload` | Card_Download | ✔ | ✔ |
| `activity` | Driver_Activity_Data: days, oldest first | ✔ | ✔ |
| `vehicles` | Vehicles_Used | ✔ | ✔ + VIN |
| `places` | Places: start and end of daily work periods | ✔ | ✔ + GNSS |
| `events`, `faults` | Events_Data, Faults_Data | ✔ | ✔ |
| `currentUsage` | Current_Usage | ✔ | ✔ |
| `controlActivity` | Control_Activity_Data | ✔ | ✔ |
| `specificConditions` | Specific_Conditions: out of scope, ferry/train | ✔ | ✔ |
| `vehicleUnits` | Vehicle_Units_Used | | ✔ |
| `gnssPlaces` | GNSS_Places: position every 3 h of driving | | ✔ |

A day of activity:

```json
{
  "date": "2021-02-05",
  "presenceCounter": 1506,
  "distanceKm": 169,
  "changes": [
    { "minute": 0,  "time": "00:00", "activity": "driving", "slot": "driver", "crew": false, "cardInserted": true },
    { "minute": 30, "time": "00:30", "activity": "work",    "slot": "driver", "crew": false, "cardInserted": true }
  ]
}
```

Conventions:

- Times are ISO 8601 strings in UTC; activity minutes count from 00:00 UTC of `date`.
- Cyclic buffers (activity, vehicles, places, GNSS places, vehicle units) come out in chronological order, empty slots removed.
- Countries are distinguishing signs (`FIN`, `D`, `PL`, `UK`…).
- Coordinates are decimal degrees; `null` when the card stored "unknown".
- Unset dates and times are `null`.

### Helpers

| Function | Returns |
| --- | --- |
| `dayIntervals(day)` | Contiguous intervals `{ activity, slot, cardInserted, start, end }` covering 00:00–24:00 |
| `daySummary(day)` | Minutes per activity: `{ rest, availability, work, driving }` |
| `parseDriverActivity(data)` | Days from a raw Driver_Activity_Data file |
| `readFiles(bytes)` | The download split into raw `{ fid, generation, signature, data }` records |

## Limitations

- **Driver cards only.** Vehicle unit (VU) downloads are detected and rejected with `ParseError`. Workshop, control and company cards are not supported.
- **No signature verification.** The data is read, not authenticated.
- **Gen2 version 2 files** (border crossings, load/unload operations) are kept in `files` but not decoded.
- **No infringement analysis** under Regulation (EC) 561/2006. `daySummary` adds up minutes; it does not apply driving and rest rules.

## Specification

Regulation (EU) 2016/799, Annex 1C:

- Appendix 1 — data dictionary
- Appendix 7 — data downloading protocols

## Development

```bash
npm install
npm test            # node:test against golden JSON
npm run typecheck
npm run build       # emits dist/
```

The source is plain TypeScript run directly by Node (type stripping), so tests need no build step.

## Test data

`test/fixtures/way-platform` contains anonymised card downloads and their expected JSON from [way-platform/tachograph-go](https://github.com/way-platform/tachograph-go). Copyright (c) 2025 Way Data Technologies Oy, MIT License (see `test/fixtures/way-platform/LICENSE`). The `.ddd` files were assembled from that project's per-file hexdumps with `assemble.py`. Fixtures are not included in the published package.

## License

[MIT](LICENSE)

# Changelog

## Unreleased

Fixes from an audit of the parser, the signature checks and the driving time rules:

- Signature verification: a card download that repeats a file fails verification, and the parser keeps the first copy with a warning. A vehicle unit download whose parsing stopped early (`incomplete`, new) is not valid. The unsigned interface version transfer (TREP 0x00) is skipped. The Gen1 overview signature covers the data after the two certificates (Annex 1B Appendix 7, DDP_029). An invalid `at` date throws instead of turning off validity checks.
- Parsing: a card activity ring is read at most once, whatever the record lengths say. Activity changes past minute 1439 and BCD dates that are not on the calendar are dropped. A vehicle unit with tens of thousands of card sessions no longer overflows the stack.
- Activity changes on a card: with the card out, the `c` bit means the activity was entered manually (`manual`, new), not crew. `dayIntervals` carries it as `ActivityInterval.manual`. Manually entered activities count in `analyzeDrivingTimes`.
- Driving times: day boundaries follow the calendar, so a zone that moves its clock by two hours (Antarctica/Troll) no longer hangs, and one that skips midnight (America/Havana) no longer loses a date. A daily period without a daily rest runs on until a rest of at least 9h, instead of resetting after 24h. A period the data ends in is checked for daily driving. A day over 10h uses up one of the two extensions. Multi-manning needs the crew flag on every activity after the first hour. Two reduced weekly rests in a row are reported as `weekly_rest_reduced_consecutive`.

## 0.2.1

Fixes found by testing against Gen2 version 1 vehicle unit downloads from a Continental DTCO 4.0:

- Overview: the vehicle registration is a 14-byte VehicleRegistrationNumber without a nation in version 1 (`nation: null`).
- Technical data: version 1 has seven record arrays (paired sensors, external GNSS, calibrations, cards, ITS consents, power supply interruptions); the last four were read as the signature, so the rest of the file was dropped.
- Signature verification: the overview signature does not cover its MSCA and VU certificate arrays.

## 0.2.0

- Workshop, control and company cards (`parseCard`, `cardType`); `parseDriverCard` stays as an alias.
- Gen2 version 2 cards: border crossings, load/unload operations, load type entries, place authentication.
- Vehicle unit downloads (`parseVehicleUnit`): Gen1, Gen2 and Gen2 version 2 transfers.
- Signature verification (`verifyCard`, `verifyVehicleUnit`): Gen1 RSA and Gen2 ECDSA certificate chains against the embedded ERCA roots.
- Driving and rest time checks under Regulation (EC) 561/2006 (`analyzeDrivingTimes`).
- Pseudonymization of parsed data (`anonymize`).
- Lenient parsing: records that cannot be decoded are reported in `warnings` instead of throwing.
- Odometer value `0xFFFFFF` is returned as `null`.
- CLI: `--verify`, `--compliance`, `--anonymize`.
- Requires Node.js 20 or later.

## 0.1.0

- Driver cards, generation 1 and 2: identification, licence, activity, vehicles, places, events and faults, GNSS places, vehicle units used.
- `dayIntervals`, `daySummary` and the `dddparser` CLI.

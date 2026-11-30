# Changelog

## Unreleased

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

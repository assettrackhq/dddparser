// Removes personal data from a parsed result (driver card or vehicle unit download) before it is shared.
//
// The result is walked generically by field name, so it works on any parsed shape without importing
// its types. A deep copy is returned; the input is never modified.
//
//   - surname, first names, holder names, organisation name and address: replaced by stable tokens,
//   - birth date: replaced by a stable fake date (1950-2000),
//   - card numbers (cardNumber, driverId, controlCardNumber, any `number` below a card field) and
//     driving licence numbers: replaced by random-looking text of the same shape (digits stay digits,
//     letters stay letters, separators stay). The renewal and replacement indexes at the end of a
//     16-character card number are kept; the 14-character driver id part is the same pseudonym in
//     `cardNumber` and `driverId`,
//   - VINs and vehicle registration numbers: same shape-preserving pseudonyms,
//   - nation and country codes: set to null unless `keepCountries` is true,
//   - GNSS latitude and longitude: rounded to `gnssPrecision` decimals (default 1, about 11 km),
//   - raw bytes (Uint8Array and other views, ArrayBuffer, and the `files` list of a driver card with
//     signatures and certificates): dropped.
//
// Pseudonyms are a pure function of (salt, kind, value), so the same value maps to the same pseudonym
// everywhere in one call, and across calls when the same `salt` is given. Without a salt a random
// one is drawn per call. The hash is FNV-1a (sync, not cryptographic): pseudonymisation, not strong
// anonymisation. Anyone who knows the salt can confirm a guess, and activity times, odometer values,
// places and issuing authorities are left as they are, so the data can still identify a driver in
// combination. Keep the salt secret and review the output before publishing.

export interface AnonymizeOptions {
  /** Makes the pseudonyms reproducible. Default: random per call. */
  salt?: string;
  /** Keep nation and country codes. Default false: they become null. */
  keepCountries?: boolean;
  /** Decimals kept in GNSS latitude and longitude. Default 1. */
  gnssPrecision?: number;
}

type Kind = 'surname' | 'firstNames' | 'name' | 'organisation' | 'birthDate' | 'card' | 'licence' | 'vin' | 'plate';

export function anonymize<T>(parsed: T, options: AnonymizeOptions = {}): T {
  const salt = options.salt ?? randomSalt();
  const keepCountries = options.keepCountries ?? false;
  const factor = 10 ** Math.min(10, Math.max(0, Math.trunc(options.gnssPrecision ?? 1)));
  const cache = new Map<string, string>();

  const pseudonym = (kind: Kind, value: string): string => {
    const key = `${kind}\0${value}`;
    let out = cache.get(key);
    if (out === undefined) {
      out = makePseudonym(kind, value, salt);
      cache.set(key, out);
    }
    return out;
  };

  const text = (kind: Kind, value: string, field: string): string => {
    if (value === '') return value;
    if (kind !== 'card') return pseudonym(kind, value);
    // controlCardNumber is "NAT number".
    const prefixed = field.toLowerCase() === 'controlcardnumber' ? /^([A-Z]{1,3}) (.+)$/.exec(value) : null;
    if (prefixed) return `${keepCountries ? `${prefixed[1]} ` : ''}${text('card', prefixed[2]!, '')}`;
    // 14-character driver identification + replacement and renewal index (the indexes are not personal).
    return pseudonym('card', value.slice(0, 14)) + value.slice(14);
  };

  const walk = (value: unknown, parent: string): unknown => {
    if (Array.isArray(value)) return value.filter((v) => !isBytes(v)).map((v) => walk(v, parent));
    if (value instanceof Date) return new Date(value);
    if (value === null || typeof value !== 'object') return value;
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(source)) {
      if (key === 'files' || isBytes(v)) continue;
      const lower = key.toLowerCase();
      if (typeof v === 'number') {
        out[key] = (lower === 'latitude' || lower === 'longitude') && Number.isFinite(v) ? Math.round(v * factor) / factor : v;
      } else if ((typeof v === 'string' || v === null) && isCountryKey(lower)) {
        out[key] = keepCountries ? v : null;
      } else if (typeof v === 'string') {
        const kind = kindOf(lower, parent, source);
        out[key] = kind ? text(kind, v, key) : v;
      } else {
        out[key] = walk(v, key);
      }
    }
    return out;
  };

  return walk(parsed, '') as T;
}

function isBytes(v: unknown): boolean {
  return ArrayBuffer.isView(v) || v instanceof ArrayBuffer;
}

function isCountryKey(lower: string): boolean {
  return lower === 'country' || lower.startsWith('country') || lower.endsWith('nation');
}

/** Maps a (lower-cased) field name to the kind of personal data it holds. `parent` is the name of the enclosing field. */
function kindOf(lower: string, parent: string, owner: Record<string, unknown>): Kind | null {
  if (/surname/.test(lower)) return 'surname';
  if (/firstname/.test(lower)) return 'firstNames';
  if (/holdername/.test(lower)) return 'name';
  if (/^organisation(name|address)$/.test(lower)) return 'organisation';
  if (lower === 'birthdate') return 'birthDate';
  if (lower === 'cardnumber' || lower === 'controlcardnumber' || lower === 'driverid') return 'card';
  if (lower === 'vin' || lower === 'vehicleidentificationnumber') return 'vin';
  if (/registrationnumber/.test(lower) || lower === 'vrn') return 'plate';
  if (lower === 'number') {
    const p = parent.toLowerCase();
    if (/licen[cs]e/.test(p)) return 'licence';
    if (/card/.test(p)) return 'card';
    if ('nation' in owner) return 'plate'; // VehicleRegistration { nation, number }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Pseudonyms

function randomSalt(): string {
  const c = globalThis.crypto;
  if (c?.getRandomValues) return Array.from(c.getRandomValues(new Uint32Array(4)), (n) => n.toString(16)).join('');
  return `${Math.random()}${Math.random()}`;
}

/** 32-bit FNV-1a. */
function fnv1a(s: string, seed = 0x811c9dc5): number {
  let h = seed;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** mulberry32: a small seeded generator returning floats in [0, 1). */
function generator(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makePseudonym(kind: Kind, value: string, salt: string): string {
  const input = `${salt}\0${kind}\0${value}`;
  const h1 = fnv1a(input);
  const h2 = fnv1a(input, 0x9747b28c);
  const next = generator(h1 ^ Math.imul(h2, 0x85ebca6b));
  const hex = (n: number): string => n.toString(16).padStart(8, '0');
  switch (kind) {
    case 'surname':
      return `Surname-${hex(h1)}`;
    case 'firstNames':
      return `Firstnames-${hex(h1)}`;
    case 'name':
      return `Name-${hex(h1)}`;
    case 'organisation':
      return `Organisation-${hex(h1)}`;
    case 'birthDate': {
      const year = 1950 + Math.floor(next() * 51);
      const month = 1 + Math.floor(next() * 12);
      const day = 1 + Math.floor(next() * 28);
      return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
    default:
      // Same shape as the original: digits become digits, letters become letters of the same case.
      return value.replace(/[0-9A-Za-z]/g, (ch) => {
        if (ch >= '0' && ch <= '9') return String(Math.floor(next() * 10));
        const letter = String.fromCharCode(65 + Math.floor(next() * 26));
        return ch >= 'a' ? letter.toLowerCase() : letter;
      });
  }
}

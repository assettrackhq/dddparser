// Low-level decoders for the data types of Regulation (EU) 2016/799, Annex 1C, Appendix 1
// (data dictionary). All integers are big-endian.

import { nationCode } from './codes.ts';

export class ParseError extends Error {
  override name = 'ParseError';
}

export class ByteReader {
  readonly bytes: Uint8Array;
  offset: number;

  constructor(bytes: Uint8Array, offset = 0) {
    this.bytes = bytes;
    this.offset = offset;
  }

  get remaining(): number {
    return this.bytes.length - this.offset;
  }

  private take(n: number): number {
    if (this.offset + n > this.bytes.length) {
      throw new ParseError(`Unexpected end of data at offset ${this.offset} (need ${n} bytes)`);
    }
    const start = this.offset;
    this.offset += n;
    return start;
  }

  u8(): number {
    return this.bytes[this.take(1)]!;
  }

  u16(): number {
    const i = this.take(2);
    return (this.bytes[i]! << 8) | this.bytes[i + 1]!;
  }

  u24(): number {
    const i = this.take(3);
    return (this.bytes[i]! << 16) | (this.bytes[i + 1]! << 8) | this.bytes[i + 2]!;
  }

  u32(): number {
    const i = this.take(4);
    return (
      this.bytes[i]! * 0x1000000 + ((this.bytes[i + 1]! << 16) | (this.bytes[i + 2]! << 8) | this.bytes[i + 3]!)
    );
  }

  /** Signed 24-bit integer (GeoCoordinates). */
  s24(): number {
    const v = this.u24();
    return v & 0x800000 ? v - 0x1000000 : v;
  }

  raw(n: number): Uint8Array {
    const i = this.take(n);
    return this.bytes.subarray(i, i + n);
  }

  skip(n: number): void {
    this.take(n);
  }

  /** TimeReal: seconds since 1970-01-01T00:00:00Z. 0 and 0xFFFFFFFF mean "not set". */
  time(): string | null {
    const v = this.u32();
    if (v === 0 || v === 0xffffffff) return null;
    return new Date(v * 1000).toISOString().replace('.000Z', 'Z');
  }

  /** Datef: BCD yyyy mm dd. */
  date(): string | null {
    const b = this.raw(4);
    const s = Array.from(b, (x) => bcdByte(x)).join('');
    if (!/^\d{8}$/.test(s)) return null;
    const [y, m, d] = [Number(s.slice(0, 4)), Number(s.slice(4, 6)), Number(s.slice(6, 8))];
    const t = new Date(Date.UTC(y, m - 1, d));
    if (m < 1 || d < 1 || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
    return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  }

  /** BCD-encoded unsigned number of n bytes. Returns null if a nibble is not a digit. */
  bcd(n: number): number | null {
    const s = Array.from(this.raw(n), (x) => bcdByte(x)).join('');
    return /^\d+$/.test(s) ? Number(s) : null;
  }

  /** IA5String: fixed-length ASCII, trailing padding removed. */
  ia5(n: number): string {
    return trimPadding(String.fromCharCode(...this.raw(n)));
  }

  /** Name / VehicleRegistrationNumber: one code page byte followed by n characters. */
  text(n: number): string {
    const codePage = this.u8();
    return trimPadding(decodeCodePage(codePage, this.raw(n)));
  }

  nation(): string | null {
    return nationCode(this.u8());
  }

  /** VehicleRegistrationIdentification: nation (1) + code page (1) + number (13). */
  vehicleRegistration(): { nation: string | null; number: string } | null {
    const nation = this.nation();
    const number = this.text(13);
    if (!number && !nation) return null;
    return { nation, number };
  }

  /** OdometerShort: 3-byte unsigned km. */
  odometer(): number {
    return this.u24();
  }
}

function bcdByte(x: number): string {
  const hi = x >> 4;
  const lo = x & 0x0f;
  return (hi > 9 ? 'x' : String(hi)) + (lo > 9 ? 'x' : String(lo));
}

function trimPadding(s: string): string {
  return s.replace(/[\s\u0000ÿ]+$/u, '').replace(/^\u0000+/u, '');
}

const decoders = new Map<string, TextDecoder | null>();

function decoderFor(label: string): TextDecoder | null {
  if (!decoders.has(label)) {
    try {
      decoders.set(label, new TextDecoder(label));
    } catch {
      decoders.set(label, null);
    }
  }
  return decoders.get(label)!;
}

/** Code page byte (Appendix 1, CodePage): 1..16 = ISO/IEC 8859-n, 80 = KOI8-R, 85 = KOI8-U. */
function decodeCodePage(codePage: number, bytes: Uint8Array): string {
  let label = 'iso-8859-1';
  if (codePage >= 1 && codePage <= 16) label = `iso-8859-${codePage}`;
  else if (codePage === 80) label = 'koi8-r';
  else if (codePage === 85) label = 'koi8-u';
  const decoder = decoderFor(label) ?? decoderFor('iso-8859-1');
  return decoder ? decoder.decode(bytes) : String.fromCharCode(...bytes);
}

// Minimal BER-TLV reader for card-verifiable certificates (ISO 7816-4 / ISO 8825-1 DER subset).

export interface Tlv {
  tag: number;
  /** Offset of the first tag byte. */
  start: number;
  /** Offset of the first value byte. */
  valueStart: number;
  /** Offset one past the last value byte. */
  end: number;
}

/** Reads one TLV at `pos`; the value must end at or before `limit`. Tags up to 3 bytes, lengths up to 3 bytes. */
export function readTlv(data: Uint8Array, pos: number, limit: number = data.length): Tlv {
  let p = pos;
  if (p >= limit) throw new Error(`TLV truncated at offset ${pos}`);
  let tag = data[p++]!;
  if ((tag & 0x1f) === 0x1f) {
    let n = 0;
    let b: number;
    do {
      if (p >= limit || ++n > 2) throw new Error(`Invalid TLV tag at offset ${pos}`);
      b = data[p++]!;
      tag = (tag << 8) | b;
    } while (b & 0x80);
  }
  if (p >= limit) throw new Error(`TLV truncated at offset ${pos}`);
  let length = data[p++]!;
  if (length & 0x80) {
    const n = length & 0x7f;
    if (n < 1 || n > 3 || p + n > limit) throw new Error(`Invalid TLV length at offset ${pos}`);
    length = 0;
    for (let i = 0; i < n; i++) length = (length << 8) | data[p++]!;
  }
  if (p + length > limit) throw new Error(`TLV value at offset ${pos} exceeds its container`);
  return { tag, start: pos, valueStart: p, end: p + length };
}

/** Splits a constructed value into its direct children. */
export function readChildren(data: Uint8Array, parent: Tlv): Tlv[] {
  const out: Tlv[] = [];
  let p = parent.valueStart;
  while (p < parent.end) {
    const t = readTlv(data, p, parent.end);
    out.push(t);
    p = t.end;
  }
  return out;
}

/** Dotted notation of a BER OBJECT IDENTIFIER value. */
export function decodeOid(value: Uint8Array): string {
  if (value.length === 0) throw new Error('Empty OBJECT IDENTIFIER');
  const first = value[0]!;
  const parts: number[] = first < 80 ? [Math.floor(first / 40), first % 40] : [2, first - 80];
  let n = 0;
  for (let i = 1; i < value.length; i++) {
    n = n * 128 + (value[i]! & 0x7f);
    if (!(value[i]! & 0x80)) {
      parts.push(n);
      n = 0;
    }
  }
  return parts.join('.');
}

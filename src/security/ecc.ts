// Generation 2 cryptography: BER-TLV card-verifiable certificates (Annex 1C Appendix 11 Part B,
// section 9.3) and ECDSA verification of certificates and data.
//
// Ported in part from way-platform/tachograph-go (MIT, Copyright (c) 2025 Way Data Technologies Oy).

import { ecdsaVerify, curveByOid, decodePoint, type Curve } from './curves.ts';
import { decodeOid, readChildren, readTlv, type Tlv } from './tlv.ts';

export interface Gen2Certificate {
  cpi: number;
  car: Uint8Array;
  cha: Uint8Array;
  chr: Uint8Array;
  curve: Curve;
  /** Uncompressed public point, 04 || X || Y. */
  point: Uint8Array;
  /** Certificate Effective Date, TimeReal seconds. */
  effective: number;
  /** Certificate Expiration Date, TimeReal seconds. */
  expiry: number;
  /** The complete signed body: the whole 7F4E TLV including tag and length. */
  body: Uint8Array;
  /** Signature in plain format, r || s. */
  signature: Uint8Array;
}

function expectLength(name: string, v: Uint8Array, length: number): Uint8Array {
  if (v.length !== length) throw new Error(`Invalid ${name} length ${v.length}, expected ${length}`);
  return v;
}

function u32(v: Uint8Array): number {
  return ((v[0]! << 24) | (v[1]! << 16) | (v[2]! << 8) | v[3]!) >>> 0;
}

/** Parses the structure of a 7F21 certificate. Does not verify the signature. Throws an Error on malformed input. */
export function parseGen2Certificate(raw: Uint8Array): Gen2Certificate {
  const outer = readTlv(raw, 0);
  if (outer.tag !== 0x7f21) throw new Error(`Not a certificate: outer tag is 0x${outer.tag.toString(16)}, expected 0x7f21`);
  if (outer.end !== raw.length) throw new Error('Trailing bytes after the certificate');
  const top = readChildren(raw, outer);
  const bodyTlv = top.find((t) => t.tag === 0x7f4e);
  const sigTlv = top.find((t) => t.tag === 0x5f37);
  if (!bodyTlv || !sigTlv) throw new Error('Certificate lacks its body (7F4E) or signature (5F37)');

  const fields = new Map<number, Tlv>();
  for (const t of readChildren(raw, bodyTlv)) if (!fields.has(t.tag)) fields.set(t.tag, t);
  const value = (tag: number, name: string): Uint8Array => {
    const t = fields.get(tag);
    if (!t) throw new Error(`Certificate lacks ${name}`);
    return raw.subarray(t.valueStart, t.end);
  };

  const cpi = expectLength('CPI', value(0x5f29, 'CPI'), 1)[0]!;
  const car = expectLength('CAR', value(0x42, 'CAR'), 8).slice();
  const cha = expectLength('CHA', value(0x5f4c, 'CHA'), 7).slice();
  const chr = expectLength('CHR', value(0x5f20, 'CHR'), 8).slice();
  const effective = u32(expectLength('effective date', value(0x5f25, 'effective date'), 4));
  const expiry = u32(expectLength('expiration date', value(0x5f24, 'expiration date'), 4));

  const keyTlv = fields.get(0x7f49);
  if (!keyTlv) throw new Error('Certificate lacks the public key (7F49)');
  const keyFields = readChildren(raw, keyTlv);
  const oidTlv = keyFields.find((t) => t.tag === 0x06);
  const pointTlv = keyFields.find((t) => t.tag === 0x86);
  if (!oidTlv || !pointTlv) throw new Error('Public key lacks domain parameters or public point');
  const oid = decodeOid(raw.subarray(oidTlv.valueStart, oidTlv.end));
  const curve = curveByOid(oid);
  if (!curve) throw new Error(`Unsupported domain parameters ${oid}`);
  const point = raw.slice(pointTlv.valueStart, pointTlv.end);
  decodePoint(curve, point);

  return {
    cpi,
    car,
    cha,
    chr,
    curve,
    point,
    effective,
    expiry,
    body: raw.slice(bodyTlv.start, bodyTlv.end),
    signature: raw.slice(sigTlv.valueStart, sigTlv.end),
  };
}

/** Verifies the certificate signature with the issuer's key (hash chosen by the issuer's key size). */
export async function verifyGen2Certificate(cert: Gen2Certificate, issuer: Pick<Gen2Certificate, 'curve' | 'point'>): Promise<boolean> {
  return ecdsaVerify(issuer.curve, issuer.point, cert.body, cert.signature);
}

/** Verifies a data signature (plain r || s) made with the key of `signer`. */
export async function verifyGen2Data(
  data: Uint8Array,
  signature: Uint8Array,
  signer: Pick<Gen2Certificate, 'curve' | 'point'>,
): Promise<boolean> {
  return ecdsaVerify(signer.curve, signer.point, data, signature);
}

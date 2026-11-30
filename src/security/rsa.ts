// Generation 1 cryptography: RSA-1024 certificates with ISO/IEC 9796-2 message recovery
// (Annex 1C Appendix 11 Part A) and PKCS#1 v1.5 / SHA-1 data signatures.
//
// Ported in part from way-platform/tachograph-go (MIT, Copyright (c) 2025 Way Data Technologies Oy).

import { bigIntToBytes, bytesEqual, bytesToBigInt, concat, digest, fromHex, modPow } from './bytes.ts';

export interface RsaPublicKey {
  n: bigint;
  e: bigint;
  /** Modulus length in bytes (128). */
  length: number;
}

/** A Gen1 certificate after signature recovery. */
export interface Gen1Certificate {
  cpi: number;
  /** Certification Authority Reference as signed inside the certificate. */
  car: Uint8Array;
  /** Certificate Holder Authorisation (6-byte application id + equipment type). */
  cha: Uint8Array;
  /** End Of Validity, TimeReal seconds; 0xFFFFFFFF means unlimited. */
  eov: number;
  chr: Uint8Array;
  key: RsaPublicKey;
}

export const GEN1_CERTIFICATE_LENGTH = 194;
const MODULUS_LENGTH = 128;

// DigestInfo prefix for SHA-1 (RFC 8017, section 9.2 note 1).
const SHA1_DIGEST_INFO = fromHex('3021300906052b0e03021a05000414');

function publicKey(modulus: Uint8Array, exponent: Uint8Array): RsaPublicKey {
  const n = bytesToBigInt(modulus);
  const e = bytesToBigInt(exponent);
  if (modulus.length !== MODULUS_LENGTH || (n & 1n) === 0n || n >> BigInt(MODULUS_LENGTH * 8 - 1) !== 1n) {
    throw new Error('Invalid RSA-1024 modulus');
  }
  if (e < 3n || (e & 1n) === 0n || e >= n) throw new Error('Invalid RSA public exponent');
  return { n, e, length: MODULUS_LENGTH };
}

/** Parses an ERCA public key in EC_PK.bin layout: 8-byte key identifier, 128-byte modulus, 8-byte exponent. */
export function parseGen1RootKey(bytes: Uint8Array): { id: Uint8Array; key: RsaPublicKey } {
  if (bytes.length !== 144) throw new Error(`Invalid ERCA public key length: ${bytes.length}, expected 144`);
  return { id: bytes.slice(0, 8), key: publicKey(bytes.subarray(8, 136), bytes.subarray(136, 144)) };
}

/**
 * Recovers and verifies a 194-byte certificate: 128-byte signature, 58-byte Cn' (non-recoverable part)
 * and the 8-byte CAR' that names the signing key. `issuerReference` is the identifier the issuer is
 * known by (the CHR of a CA certificate, or the key identifier of the ERCA key); both the CAR' and the
 * CAR signed inside the certificate must equal it. Throws an Error that says why the certificate is invalid.
 */
export async function recoverGen1Certificate(
  cert: Uint8Array,
  issuer: RsaPublicKey,
  issuerReference: Uint8Array,
): Promise<Gen1Certificate> {
  if (cert.length !== GEN1_CERTIFICATE_LENGTH) {
    throw new Error(`Invalid Gen1 certificate length: ${cert.length}, expected ${GEN1_CERTIFICATE_LENGTH}`);
  }
  if (!bytesEqual(cert.subarray(186), issuerReference)) {
    throw new Error('Certification Authority Reference does not match the issuing certificate');
  }
  const s = bytesToBigInt(cert.subarray(0, MODULUS_LENGTH));
  if (s >= issuer.n) throw new Error('Certificate signature is out of range');
  // The signer outputs min(Sr'^d mod n, n - Sr'^d mod n) (ISO/IEC 9796-2 scheme 1), so test both candidates.
  const x = modPow(s, issuer.e, issuer.n);
  let sr: Uint8Array | null = null;
  for (const candidate of [x, issuer.n - x]) {
    const b = bigIntToBytes(candidate, MODULUS_LENGTH);
    if (b[0] === 0x6a && b[MODULUS_LENGTH - 1] === 0xbc) {
      sr = b;
      break;
    }
  }
  if (!sr) throw new Error('Certificate signature is invalid (bad ISO/IEC 9796-2 padding)');
  const content = concat(sr.subarray(1, 107), cert.subarray(128, 186));
  if (!bytesEqual(await digest('SHA-1', content), sr.subarray(107, 127))) {
    throw new Error('Certificate signature is invalid (hash mismatch)');
  }
  const car = content.slice(1, 9);
  if (!bytesEqual(car, issuerReference)) throw new Error('Signed Certification Authority Reference does not match the issuing certificate');
  const dv = new DataView(content.buffer, content.byteOffset, content.byteLength);
  return {
    cpi: content[0]!,
    car,
    cha: content.slice(9, 16),
    eov: dv.getUint32(16),
    chr: content.slice(20, 28),
    key: publicKey(content.subarray(28, 156), content.subarray(156, 164)),
  };
}

/** RSASSA-PKCS1-v1_5 with SHA-1 (Gen1 data signature), compared against the exact expected encoded message. */
export async function verifyRsaSha1(data: Uint8Array, signature: Uint8Array, key: RsaPublicKey): Promise<boolean> {
  if (signature.length !== key.length) return false;
  const s = bytesToBigInt(signature);
  if (s >= key.n) return false;
  const em = bigIntToBytes(modPow(s, key.e, key.n), key.length);
  const t = concat(SHA1_DIGEST_INFO, await digest('SHA-1', data));
  const expected = new Uint8Array(key.length).fill(0xff);
  expected[0] = 0x00;
  expected[1] = 0x01;
  expected[key.length - t.length - 1] = 0x00;
  expected.set(t, key.length - t.length);
  return bytesEqual(em, expected);
}

// Elliptic curves allowed by Regulation (EU) 2016/799 Annex 1C, Appendix 11, Part B, Table 1,
// with a minimal short-Weierstrass ECDSA verifier on BigInt. WebCrypto cannot be used here: it has
// no brainpool curves. Verification only, so the arithmetic is not constant time.
//
// Domain parameters: RFC 5639 (brainpool) and FIPS 186 / SEC 2 (NIST P-256, P-384, P-521).

import { bitLength, bytesToBigInt, digest, modInv, type HashAlgorithm } from './bytes.ts';

interface CurveSpec {
  name: string;
  oid: string;
  bits: number;
  p: string;
  a: string;
  b: string;
  gx: string;
  gy: string;
  n: string;
}

const SPECS: CurveSpec[] = [
  {
    name: 'brainpoolP256r1',
    oid: '1.3.36.3.3.2.8.1.1.7',
    bits: 256,
    p: 'a9fb57dba1eea9bc3e660a909d838d726e3bf623d52620282013481d1f6e5377',
    a: '7d5a0975fc2c3057eef67530417affe7fb8055c126dc5c6ce94a4b44f330b5d9',
    b: '26dc5c6ce94a4b44f330b5d9bbd77cbf958416295cf7e1ce6bccdc18ff8c07b6',
    gx: '8bd2aeb9cb7e57cb2c4b482ffc81b7afb9de27e1e3bd23c23a4453bd9ace3262',
    gy: '547ef835c3dac4fd97f8461a14611dc9c27745132ded8e545c1d54c72f046997',
    n: 'a9fb57dba1eea9bc3e660a909d838d718c397aa3b561a6f7901e0e82974856a7',
  },
  {
    name: 'brainpoolP384r1',
    oid: '1.3.36.3.3.2.8.1.1.11',
    bits: 384,
    p: '8cb91e82a3386d280f5d6f7e50e641df152f7109ed5456b412b1da197fb71123acd3a729901d1a71874700133107ec53',
    a: '7bc382c63d8c150c3c72080ace05afa0c2bea28e4fb22787139165efba91f90f8aa5814a503ad4eb04a8c7dd22ce2826',
    b: '4a8c7dd22ce28268b39b55416f0447c2fb77de107dcd2a62e880ea53eeb62d57cb4390295dbc9943ab78696fa504c11',
    gx: '1d1c64f068cf45ffa2a63a81b7c13f6b8847a3e77ef14fe3db7fcafe0cbd10e8e826e03436d646aaef87b2e247d4af1e',
    gy: '8abe1d7520f9c2a45cb1eb8e95cfd55262b70b29feec5864e19c054ff99129280e4646217791811142820341263c5315',
    n: '8cb91e82a3386d280f5d6f7e50e641df152f7109ed5456b31f166e6cac0425a7cf3ab6af6b7fc3103b883202e9046565',
  },
  {
    name: 'brainpoolP512r1',
    oid: '1.3.36.3.3.2.8.1.1.13',
    bits: 512,
    p: 'aadd9db8dbe9c48b3fd4e6ae33c9fc07cb308db3b3c9d20ed6639cca703308717d4d9b009bc66842aecda12ae6a380e62881ff2f2d82c68528aa6056583a48f3',
    a: '7830a3318b603b89e2327145ac234cc594cbdd8d3df91610a83441caea9863bc2ded5d5aa8253aa10a2ef1c98b9ac8b57f1117a72bf2c7b9e7c1ac4d77fc94ca',
    b: '3df91610a83441caea9863bc2ded5d5aa8253aa10a2ef1c98b9ac8b57f1117a72bf2c7b9e7c1ac4d77fc94cadc083e67984050b75ebae5dd2809bd638016f723',
    gx: '81aee4bdd82ed9645a21322e9c4c6a9385ed9f70b5d916c1b43b62eef4d0098eff3b1f78e2d0d48d50d1687b93b97d5f7c6d5047406a5e688b352209bcb9f822',
    gy: '7dde385d566332ecc0eabfa9cf7822fdf209f70024a57b1aa000c55b881f8111b2dcde494a5f485e5bca4bd88a2763aed1ca2b2fa8f0540678cd1e0f3ad80892',
    n: 'aadd9db8dbe9c48b3fd4e6ae33c9fc07cb308db3b3c9d20ed6639cca70330870553e5c414ca92619418661197fac10471db1d381085ddaddb58796829ca90069',
  },
  {
    name: 'NIST P-256',
    oid: '1.2.840.10045.3.1.7',
    bits: 256,
    p: 'ffffffff00000001000000000000000000000000ffffffffffffffffffffffff',
    a: 'ffffffff00000001000000000000000000000000fffffffffffffffffffffffc',
    b: '5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b',
    gx: '6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296',
    gy: '4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5',
    n: 'ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551',
  },
  {
    name: 'NIST P-384',
    oid: '1.3.132.0.34',
    bits: 384,
    p: 'fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffeffffffff0000000000000000ffffffff',
    a: 'fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffeffffffff0000000000000000fffffffc',
    b: 'b3312fa7e23ee7e4988e056be3f82d19181d9c6efe8141120314088f5013875ac656398d8a2ed19d2a85c8edd3ec2aef',
    gx: 'aa87ca22be8b05378eb1c71ef320ad746e1d3b628ba79b9859f741e082542a385502f25dbf55296c3a545e3872760ab7',
    gy: '3617de4a96262c6f5d9e98bf9292dc29f8f41dbd289a147ce9da3113b5f0b8c00a60b1ce1d7e819d7a431d7c90ea0e5f',
    n: 'ffffffffffffffffffffffffffffffffffffffffffffffffc7634d81f4372ddf581a0db248b0a77aecec196accc52973',
  },
  {
    name: 'NIST P-521',
    oid: '1.3.132.0.35',
    bits: 521,
    p: '1ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
    a: '1fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffc',
    b: '51953eb9618e1c9a1f929a21a0b68540eea2da725b99b315f3b8b489918ef109e156193951ec7e937b1652c0bd3bb1bf073573df883d2c34f1ef451fd46b503f00',
    gx: 'c6858e06b70404e9cd9e3ecb662395b4429c648139053fb521f828af606b4d3dbaa14b5e77efe75928fe1dc127a2ffa8de3348b3c1856a429bf97e7e31c2e5bd66',
    gy: '11839296a789a3bc0045c8a5fb42c7d1bd998f54449579b446817afbd17273e662c97ee72995ef42640c550b9013fad0761353c7086a272c24088be94769fd16650',
    n: '1fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffa51868783bf2f966b7fcc0148f709a5d03bb5c9b8899c47aebb6fb71e91386409',
  },
];

export interface Curve {
  name: string;
  /** Dotted object identifier used in the Domain Parameters field of certificates. */
  oid: string;
  /** Field size in bits (521 for NIST P-521). */
  bits: number;
  /** Length of one coordinate, and of r and s in a plain-format signature, in bytes. */
  byteLength: number;
  /** Hash linked to this key size (CSM_50, cipher suites CS#1 to CS#3). */
  hash: HashAlgorithm;
  p: bigint;
  a: bigint;
  b: bigint;
  gx: bigint;
  gy: bigint;
  n: bigint;
}

const cache = new Map<string, Curve>();

export function curveByOid(oid: string): Curve | undefined {
  const cached = cache.get(oid);
  if (cached) return cached;
  const s = SPECS.find((c) => c.oid === oid);
  if (!s) return undefined;
  const curve: Curve = {
    name: s.name,
    oid: s.oid,
    bits: s.bits,
    byteLength: Math.ceil(s.bits / 8),
    hash: s.bits <= 256 ? 'SHA-256' : s.bits <= 384 ? 'SHA-384' : 'SHA-512',
    p: BigInt('0x' + s.p),
    a: BigInt('0x' + s.a),
    b: BigInt('0x' + s.b),
    gx: BigInt('0x' + s.gx),
    gy: BigInt('0x' + s.gy),
    n: BigInt('0x' + s.n),
  };
  cache.set(oid, curve);
  return curve;
}

export const SUPPORTED_CURVE_OIDS: readonly string[] = SPECS.map((s) => s.oid);

export interface EcPoint {
  x: bigint;
  y: bigint;
}

/** Decodes an uncompressed point (04 || X || Y) and checks that it lies on the curve (TR-03111 validation). */
export function decodePoint(curve: Curve, bytes: Uint8Array): EcPoint {
  const l = curve.byteLength;
  if (bytes.length !== 1 + 2 * l || bytes[0] !== 0x04) {
    throw new Error(`Public point is not an uncompressed ${curve.name} point`);
  }
  const x = bytesToBigInt(bytes.subarray(1, 1 + l));
  const y = bytesToBigInt(bytes.subarray(1 + l));
  const { p, a, b } = curve;
  if (x >= p || y >= p || (y * y - (x * x * x + a * x + b)) % p !== 0n) {
    throw new Error(`Public point is not on curve ${curve.name}`);
  }
  return { x, y };
}

// Jacobian coordinates (X, Y, Z) with x = X / Z^2, y = Y / Z^3; Z = 0 is the point at infinity.
interface Jac {
  x: bigint;
  y: bigint;
  z: bigint;
}

const INFINITY: Jac = { x: 1n, y: 1n, z: 0n };

function mod(v: bigint, p: bigint): bigint {
  const r = v % p;
  return r < 0n ? r + p : r;
}

function double(c: Curve, P: Jac): Jac {
  const { p, a } = c;
  if (P.z === 0n || P.y === 0n) return INFINITY;
  const yy = (P.y * P.y) % p;
  const s = (4n * P.x * yy) % p;
  const zz = (P.z * P.z) % p;
  const m = mod(3n * P.x * P.x + a * zz * zz, p);
  const x = mod(m * m - 2n * s, p);
  const y = mod(m * (s - x) - 8n * yy * yy, p);
  const z = (2n * P.y * P.z) % p;
  return { x, y, z };
}

function add(c: Curve, P: Jac, Q: Jac): Jac {
  const { p } = c;
  if (P.z === 0n) return Q;
  if (Q.z === 0n) return P;
  const z1z1 = (P.z * P.z) % p;
  const z2z2 = (Q.z * Q.z) % p;
  const u1 = (P.x * z2z2) % p;
  const u2 = (Q.x * z1z1) % p;
  const s1 = (P.y * Q.z * z2z2) % p;
  const s2 = (Q.y * P.z * z1z1) % p;
  const h = mod(u2 - u1, p);
  const r = mod(s2 - s1, p);
  if (h === 0n) return r === 0n ? double(c, P) : INFINITY;
  const hh = (h * h) % p;
  const hhh = (h * hh) % p;
  const v = (u1 * hh) % p;
  const x = mod(r * r - hhh - 2n * v, p);
  const y = mod(r * (v - x) - s1 * hhh, p);
  const z = (((h * P.z) % p) * Q.z) % p;
  return { x, y, z };
}

/** u1 * G + u2 * Q by simultaneous double-and-add (Shamir's trick). Returns the affine x, or null for infinity. */
function mulAddX(c: Curve, u1: bigint, u2: bigint, Q: EcPoint): bigint | null {
  const G: Jac = { x: c.gx, y: c.gy, z: 1n };
  const Qj: Jac = { x: Q.x, y: Q.y, z: 1n };
  const GQ = add(c, G, Qj);
  let R = INFINITY;
  for (let i = Math.max(bitLength(u1), bitLength(u2)) - 1; i >= 0; i--) {
    R = double(c, R);
    const b1 = (u1 >> BigInt(i)) & 1n;
    const b2 = (u2 >> BigInt(i)) & 1n;
    if (b1 && b2) R = add(c, R, GQ);
    else if (b1) R = add(c, R, G);
    else if (b2) R = add(c, R, Qj);
  }
  if (R.z === 0n) return null;
  const zInv = modInv(R.z, c.p);
  return (((R.x * zInv) % c.p) * zInv) % c.p;
}

/** ECDSA verification (FIPS 186-4) of an already hashed message. */
export function ecdsaVerifyHash(curve: Curve, Q: EcPoint, hash: Uint8Array, r: bigint, s: bigint): boolean {
  const { n } = curve;
  if (r <= 0n || r >= n || s <= 0n || s >= n) return false;
  let e = bytesToBigInt(hash);
  const excess = hash.length * 8 - bitLength(n);
  if (excess > 0) e >>= BigInt(excess);
  const w = modInv(s, n);
  const x = mulAddX(curve, (e * w) % n, (r * w) % n, Q);
  return x !== null && x % n === r;
}

/**
 * ECDSA over `message`, hashed with the algorithm linked to the key size, signature in plain
 * format (r || s, TR-03111). `publicPoint` is the uncompressed point 04 || X || Y.
 */
export async function ecdsaVerify(
  curve: Curve,
  publicPoint: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array,
): Promise<boolean> {
  const l = curve.byteLength;
  if (signature.length !== 2 * l) return false;
  const Q = decodePoint(curve, publicPoint);
  const hash = await digest(curve.hash, message);
  return ecdsaVerifyHash(curve, Q, hash, bytesToBigInt(signature.subarray(0, l)), bytesToBigInt(signature.subarray(l)));
}

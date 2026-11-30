// Certificate chain resolution: ERCA (trust anchor) -> MSCA -> card or vehicle unit, per generation.
//
// Ported in part from way-platform/tachograph-go (MIT, Copyright (c) 2025 Way Data Technologies Oy).

import { bytesEqual, fromHex, toHex } from './bytes.ts';
import { parseGen2Certificate, verifyGen2Certificate, type Gen2Certificate } from './ecc.ts';
import { decodeKeyIdentifier, describeKeyIdentifier, equipmentTypeName, timeRealToIso } from './keyid.ts';
import { recoverGen1Certificate, type Gen1Certificate, type RsaPublicKey } from './rsa.ts';
import type { CertificateInfo, CertificateRole, CertificateStep } from './types.ts';

const GEN1_CHA_PREFIX = fromHex('ff544143484f');
const GEN2_CHA_PREFIX = fromHex('ff534d524454');

// Equipment types in the Certificate Holder Authorisation (CSM_234, Appendix 1 EquipmentType).
export const CA_TYPE_GEN1 = [0] as const;
export const CA_TYPE_GEN2 = [14] as const;
export const ROOT_TYPE_GEN2 = [13] as const;
export const GEN1_CARD_TYPES = [1, 2, 3, 4, 5] as const;
export const GEN1_VU_TYPES = [6] as const;
export const GEN2_CARD_SIGN_TYPES = [3, 4, 5, 17, 18] as const;
export const GEN2_VU_SIGN_TYPES = [19] as const;

export interface ChainResult<S> {
  steps: CertificateStep[];
  /** Every step is ok. */
  trusted: boolean;
  /** Public key of the signing equipment, null when its certificate is missing or could not be read. */
  signer: S | null;
}

export interface Gen2Signer {
  curve: Gen2Certificate['curve'];
  point: Uint8Array;
}

// ---------------------------------------------------------------------------------------------
// Shared helpers

function makeInfo(
  generation: 1 | 2,
  p: { keyType: string; chr: Uint8Array; car: Uint8Array; cha: Uint8Array | null; from: number | null; until: number | null },
): CertificateInfo {
  const type = p.cha ? p.cha[6]! : null;
  const holderIsAuthority = type === null || type === 0 || type === 13 || type === 14;
  const holder = decodeKeyIdentifier(p.chr, holderIsAuthority);
  const authority = decodeKeyIdentifier(p.car, true);
  return {
    generation,
    keyType: p.keyType,
    chr: holder.hex,
    car: authority.hex,
    holder,
    authority,
    nation: holderIsAuthority ? holder.nation : authority.nation,
    equipmentType: type,
    equipmentTypeName: type === null ? null : equipmentTypeName(type),
    validFrom: p.from === null ? null : timeRealToIso(p.from),
    validUntil: p.until === null ? null : timeRealToIso(p.until),
    selfSigned: bytesEqual(p.chr, p.car),
  };
}

function gen1Info(c: Gen1Certificate): CertificateInfo {
  return makeInfo(1, { keyType: 'RSA-1024', chr: c.chr, car: c.car, cha: c.cha, from: null, until: c.eov });
}

function gen2Info(c: Gen2Certificate): CertificateInfo {
  return makeInfo(2, { keyType: c.curve.name, chr: c.chr, car: c.car, cha: c.cha, from: c.effective, until: c.expiry });
}

function step(role: CertificateRole, info: CertificateInfo, error: string | null): CertificateStep {
  return {
    role,
    subject: describeKeyIdentifier(info.holder),
    authority: describeKeyIdentifier(info.authority),
    ok: error === null,
    ...(error === null ? {} : { error }),
    certificate: info,
  };
}

function unreadableStep(role: CertificateRole, error: string, authority = 'unknown'): CertificateStep {
  return { role, subject: 'unknown', authority, ok: false, error, certificate: null };
}

function chaError(cha: Uint8Array, prefix: Uint8Array, allowed: readonly number[]): string | null {
  if (!bytesEqual(cha.subarray(0, 6), prefix)) return 'Invalid Certificate Holder Authorisation';
  const type = cha[6]!;
  if (allowed.includes(type)) return null;
  const name = equipmentTypeName(type);
  return `Unexpected equipment type ${type}${name ? ` (${name})` : ''}, expected ${allowed.join(' or ')}`;
}

/** Validity period check; only enforced when `at` is given. */
function validityError(from: number | null, until: number | null, at: Date | undefined): string | null {
  if (!at) return null;
  const t = Math.floor(at.getTime() / 1000);
  if (from !== null && from !== 0 && from !== 0xffffffff && t < from) return `Certificate is not valid before ${timeRealToIso(from)}`;
  if (until !== null && until !== 0 && until !== 0xffffffff && t > until) return `Certificate expired on ${timeRealToIso(until)}`;
  return null;
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// ---------------------------------------------------------------------------------------------
// Generation 1

export interface Gen1Anchor {
  /** 8-byte key identifier. */
  id: Uint8Array;
  key: RsaPublicKey;
}

export interface Gen1ChainInput {
  anchors: readonly Gen1Anchor[];
  /** 194-byte MSCA certificate, null when absent. */
  ca: Uint8Array | null;
  /** 194-byte card or vehicle unit certificate, null when absent. */
  equipment: Uint8Array | null;
  caLabel: string;
  equipmentLabel: string;
  equipmentTypes: readonly number[];
  at?: Date;
}

export async function verifyGen1Chain(input: Gen1ChainInput): Promise<ChainResult<RsaPublicKey>> {
  const steps: CertificateStep[] = [];
  let ca: Gen1Certificate | null = null;

  if (!input.ca) {
    steps.push(unreadableStep('ca', `${input.caLabel} missing`));
  } else if (input.ca.length !== 194) {
    steps.push(unreadableStep('ca', `${input.caLabel} has ${input.ca.length} bytes, expected 194`));
  } else {
    const reference = input.ca.subarray(186);
    const anchor = input.anchors.find((a) => bytesEqual(a.id, reference));
    if (!anchor) {
      steps.push(
        unreadableStep('ca', `No trusted ERCA key with identifier ${toHex(reference)} (see the gen1Roots option)`, toHex(reference)),
      );
    } else {
      const rootInfo = makeInfo(1, { keyType: 'RSA-1024', chr: anchor.id, car: anchor.id, cha: null, from: null, until: null });
      steps.push(step('root', rootInfo, null));
      try {
        ca = await recoverGen1Certificate(input.ca, anchor.key, anchor.id);
        const info = gen1Info(ca);
        steps.push(step('ca', info, chaError(ca.cha, GEN1_CHA_PREFIX, CA_TYPE_GEN1) ?? validityError(null, ca.eov, input.at)));
      } catch (e) {
        steps.push(unreadableStep('ca', `${input.caLabel}: ${message(e)}`, describeKeyIdentifier(rootInfo.holder)));
      }
    }
  }

  let equipment: Gen1Certificate | null = null;
  if (!input.equipment) {
    steps.push(unreadableStep('equipment', `${input.equipmentLabel} missing`));
  } else if (!ca) {
    steps.push(unreadableStep('equipment', `${input.equipmentLabel} cannot be verified: the CA certificate is not available`));
  } else {
    try {
      equipment = await recoverGen1Certificate(input.equipment, ca.key, ca.chr);
      const info = gen1Info(equipment);
      steps.push(
        step('equipment', info, chaError(equipment.cha, GEN1_CHA_PREFIX, input.equipmentTypes) ?? validityError(null, equipment.eov, input.at)),
      );
    } catch (e) {
      steps.push(unreadableStep('equipment', `${input.equipmentLabel}: ${message(e)}`, describeKeyIdentifier(gen1Info(ca).holder)));
    }
  }

  return { steps, trusted: steps.every((s) => s.ok), signer: equipment?.key ?? null };
}

// ---------------------------------------------------------------------------------------------
// Generation 2

/** A trusted root or link certificate, with the steps that lead from the embedded or supplied root to it. */
export interface Gen2Anchor {
  cert: Gen2Certificate;
  path: CertificateStep[];
}

async function safeVerify2(cert: Gen2Certificate, issuer: Gen2Certificate): Promise<boolean> {
  try {
    return await verifyGen2Certificate(cert, issuer);
  } catch {
    return false;
  }
}

/**
 * Builds the set of trusted Gen2 anchors. Roots are trusted as given; a link certificate joins the set
 * only after its signature verifies against an anchor already in the set. Unreadable link certificates
 * are ignored, since they are usually just stray card data.
 */
export async function buildGen2Pool(roots: readonly Uint8Array[], links: readonly Uint8Array[], at?: Date): Promise<Gen2Anchor[]> {
  const pool: Gen2Anchor[] = [];
  roots.forEach((raw, i) => {
    let cert: Gen2Certificate;
    try {
      cert = parseGen2Certificate(raw);
    } catch (e) {
      throw new Error(`Invalid Gen2 root certificate #${i}: ${message(e)}`);
    }
    if (!bytesEqual(cert.car, cert.chr)) throw new Error(`Gen2 root certificate #${i} is not self-signed (CAR differs from CHR)`);
    const error = chaError(cert.cha, GEN2_CHA_PREFIX, ROOT_TYPE_GEN2) ?? validityError(cert.effective, cert.expiry, at);
    pool.push({ cert, path: [step('root', gen2Info(cert), error)] });
  });

  const pending: Gen2Certificate[] = [];
  for (const raw of links) {
    try {
      pending.push(parseGen2Certificate(raw));
    } catch {
      // not a usable link certificate
    }
  }
  let progress = true;
  while (progress && pending.length > 0) {
    progress = false;
    for (let i = pending.length - 1; i >= 0; i--) {
      const link = pending[i]!;
      if (chaError(link.cha, GEN2_CHA_PREFIX, ROOT_TYPE_GEN2) !== null) {
        pending.splice(i, 1);
        continue;
      }
      for (const issuer of pool.filter((a) => bytesEqual(a.cert.chr, link.car))) {
        if (!(await safeVerify2(link, issuer.cert))) continue;
        const known = pool.some((a) => bytesEqual(a.cert.chr, link.chr) && bytesEqual(a.cert.point, link.point));
        if (!known) pool.push({ cert: link, path: [...issuer.path, step('link', gen2Info(link), validityError(link.effective, link.expiry, at))] });
        pending.splice(i, 1);
        progress = true;
        break;
      }
    }
  }
  return pool;
}

export interface Gen2ChainInput {
  pool: readonly Gen2Anchor[];
  ca: Uint8Array | null;
  equipment: Uint8Array | null;
  caLabel: string;
  equipmentLabel: string;
  equipmentTypes: readonly number[];
  at?: Date;
}

export async function verifyGen2Chain(input: Gen2ChainInput): Promise<ChainResult<Gen2Signer>> {
  const steps: CertificateStep[] = [];
  let ca: Gen2Certificate | null = null;

  if (!input.ca) {
    steps.push(unreadableStep('ca', `${input.caLabel} missing`));
  } else {
    try {
      ca = parseGen2Certificate(input.ca);
    } catch (e) {
      steps.push(unreadableStep('ca', `${input.caLabel}: ${message(e)}`));
    }
  }
  if (ca) {
    const info = gen2Info(ca);
    const anchors = input.pool.filter((a) => bytesEqual(a.cert.chr, ca!.car));
    if (anchors.length === 0) {
      steps.push(step('ca', info, `No trusted root or link certificate with CHR ${toHex(ca.car)} (see the gen2Roots and linkCertificates options)`));
    } else {
      let issuer: Gen2Anchor | null = null;
      for (const a of anchors) {
        if (await safeVerify2(ca, a.cert)) {
          issuer = a;
          break;
        }
      }
      if (issuer) {
        steps.push(...issuer.path);
        steps.push(step('ca', info, chaError(ca.cha, GEN2_CHA_PREFIX, CA_TYPE_GEN2) ?? validityError(ca.effective, ca.expiry, input.at)));
      } else {
        steps.push(...anchors[0]!.path);
        steps.push(step('ca', info, 'Certificate signature is invalid'));
      }
    }
  }

  let equipment: Gen2Certificate | null = null;
  if (!input.equipment) {
    steps.push(unreadableStep('equipment', `${input.equipmentLabel} missing`));
  } else {
    try {
      equipment = parseGen2Certificate(input.equipment);
    } catch (e) {
      steps.push(unreadableStep('equipment', `${input.equipmentLabel}: ${message(e)}`));
    }
  }
  if (equipment) {
    const info = gen2Info(equipment);
    let error: string | null = null;
    if (!ca) error = `${input.equipmentLabel} cannot be verified: the CA certificate is not available`;
    else if (!bytesEqual(equipment.car, ca.chr)) error = 'Certification Authority Reference does not match the CA certificate';
    else if (!(await safeVerify2(equipment, ca))) error = 'Certificate signature is invalid';
    else error = chaError(equipment.cha, GEN2_CHA_PREFIX, input.equipmentTypes) ?? validityError(equipment.effective, equipment.expiry, input.at);
    steps.push(step('equipment', info, error));
  }

  return {
    steps,
    trusted: steps.every((s) => s.ok) && ca !== null && equipment !== null,
    signer: equipment ? { curve: equipment.curve, point: equipment.point } : null,
  };
}

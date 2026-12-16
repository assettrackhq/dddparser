import assert from 'node:assert/strict';
import { createPrivateKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { FID, type RawFile } from '../src/card.ts';
import { bigIntToBytes, bytesToBigInt, concat, fromHex, modPow, toHex } from '../src/security/bytes.ts';
import { buildGen2Pool, verifyGen1Chain, verifyGen2Chain } from '../src/security/chain.ts';
import { curveByOid, ecdsaVerify, SUPPORTED_CURVE_OIDS } from '../src/security/curves.ts';
import { parseGen2Certificate } from '../src/security/ecc.ts';
import { ERCA_GEN1_ROOT_KEY, ERCA_GEN2_ROOT_CERTIFICATE } from '../src/security/roots.ts';
import { parseGen1RootKey, verifyRsaSha1 } from '../src/security/rsa.ts';
import { verifyCard, verifyVehicleUnit, type VehicleUnitSignatureInput } from '../src/security/index.ts';

const cert = (name: string): Uint8Array => new Uint8Array(readFileSync(new URL(`./fixtures/certs/${name}.bin`, import.meta.url)));
const timeReal = (iso: string): number => Math.floor(Date.parse(iso) / 1000);
const u32 = (n: number): Uint8Array => bigIntToBytes(BigInt(n), 4);

function flip(bytes: Uint8Array, index: number): Uint8Array {
  const copy = bytes.slice();
  copy[index] = copy[index]! ^ 0x01;
  return copy;
}

function randomBytes(length: number, seed: number): Uint8Array {
  const out = new Uint8Array(length);
  let x = seed >>> 0 || 1;
  for (let i = 0; i < length; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Real certificates (Finnish MSCA, copied from way-platform/tachograph-go testdata), embedded ERCA roots

describe('real Finnish MSCA certificates', () => {
  const gen1Anchors = [parseGen1RootKey(ERCA_GEN1_ROOT_KEY)];

  for (const [file, chr] of [
    ['finland_tcc37', '1246494e28ffff01'],
    ['finland_tcc38', '1246494e29ffff01'],
  ] as const) {
    it(`Gen1 ${file} verifies against the embedded ERCA key`, async () => {
      const r = await verifyGen1Chain({
        anchors: gen1Anchors,
        ca: cert(file),
        equipment: null,
        caLabel: 'ca',
        equipmentLabel: 'card',
        equipmentTypes: [1],
      });
      assert.deepEqual(
        r.steps.map((s) => [s.role, s.ok]),
        [['root', true], ['ca', true], ['equipment', false]],
      );
      const ca = r.steps[1]!.certificate!;
      assert.equal(ca.chr, chr);
      assert.equal(ca.car, 'fd45432000ffff01');
      assert.equal(ca.nation, 'FIN');
      assert.equal(ca.keyType, 'RSA-1024');
      assert.equal(ca.equipmentType, 0);
      assert.equal(ca.validUntil, '2031-03-01T00:00:00Z');
      assert.equal(r.steps[0]!.certificate!.nation, 'EC');
    });
  }

  for (const [file, chr] of [
    ['finland_msca_card42', '1246494e2affff01'],
    ['finland_msca_card43', '1246494e2bffff01'],
  ] as const) {
    it(`Gen2 ${file} verifies against the embedded ERCA root`, async () => {
      const pool = await buildGen2Pool([ERCA_GEN2_ROOT_CERTIFICATE], []);
      const r = await verifyGen2Chain({ pool, ca: cert(file), equipment: null, caLabel: 'ca', equipmentLabel: 'card', equipmentTypes: [17] });
      assert.deepEqual(
        r.steps.map((s) => [s.role, s.ok]),
        [['root', true], ['ca', true], ['equipment', false]],
      );
      const ca = r.steps[1]!.certificate!;
      assert.equal(ca.chr, chr);
      assert.equal(ca.nation, 'FIN');
      assert.equal(ca.keyType, 'NIST P-256');
      assert.equal(ca.equipmentType, 14);
      assert.equal(ca.validFrom, '2024-03-15T00:00:00Z');
      assert.equal(ca.validUntil, '2031-04-14T23:59:59Z');
      assert.equal(r.steps[0]!.certificate!.keyType, 'brainpoolP256r1');
      assert.equal(r.steps[0]!.certificate!.selfSigned, true);
    });
  }

  it('rejects tampered real certificates', async () => {
    const g1 = await verifyGen1Chain({
      anchors: gen1Anchors,
      ca: flip(cert('finland_tcc37'), 10),
      equipment: null,
      caLabel: 'ca',
      equipmentLabel: 'card',
      equipmentTypes: [1],
    });
    assert.equal(g1.steps.find((s) => s.role === 'ca')!.ok, false);
    assert.match(g1.steps.find((s) => s.role === 'ca')!.error!, /invalid/);

    const pool = await buildGen2Pool([ERCA_GEN2_ROOT_CERTIFICATE], []);
    const raw = cert('finland_msca_card42');
    const g2 = await verifyGen2Chain({ pool, ca: flip(raw, raw.length - 3), equipment: null, caLabel: 'ca', equipmentLabel: 'card', equipmentTypes: [17] });
    assert.equal(g2.steps.find((s) => s.role === 'ca')!.ok, false);
    assert.match(g2.steps.find((s) => s.role === 'ca')!.error!, /signature is invalid/);
    // a signed field changed: the body no longer matches the signature
    const body = await verifyGen2Chain({ pool, ca: flip(raw, 16), equipment: null, caLabel: 'ca', equipmentLabel: 'card', equipmentTypes: [17] });
    assert.equal(body.steps.find((s) => s.role === 'ca')!.ok, false);
  });

  it('enforces validity periods only when `at` is given', async () => {
    const pool = await buildGen2Pool([ERCA_GEN2_ROOT_CERTIFICATE], []);
    const run = (at?: Date) =>
      verifyGen2Chain({ pool, ca: cert('finland_msca_card42'), equipment: null, caLabel: 'ca', equipmentLabel: 'card', equipmentTypes: [17], at });
    assert.equal((await run()).steps[1]!.ok, true);
    assert.equal((await run(new Date('2026-01-01T00:00:00Z'))).steps[1]!.ok, true);
    assert.match((await run(new Date('2040-01-01T00:00:00Z'))).steps[1]!.error!, /expired on 2031-04-14/);
    assert.match((await run(new Date('2020-01-01T00:00:00Z'))).steps[1]!.error!, /not valid before 2024-03-15/);
  });

  it('an unknown root is not trusted', async () => {
    const pool = await buildGen2Pool([], []);
    const r = await verifyGen2Chain({ pool, ca: cert('finland_msca_card42'), equipment: null, caLabel: 'ca', equipmentLabel: 'card', equipmentTypes: [17] });
    assert.match(r.steps[0]!.error!, /No trusted root or link certificate with CHR fd45432001ffff01/);
    const g1 = await verifyGen1Chain({ anchors: [], ca: cert('finland_tcc37'), equipment: null, caLabel: 'ca', equipmentLabel: 'card', equipmentTypes: [1] });
    assert.match(g1.steps[0]!.error!, /No trusted ERCA key/);
  });

  it('parses embedded roots', () => {
    const root = parseGen2Certificate(ERCA_GEN2_ROOT_CERTIFICATE);
    assert.equal(toHex(root.car), toHex(root.chr));
    assert.equal(parseGen1RootKey(ERCA_GEN1_ROOT_KEY).key.length, 128);
  });
});

// ---------------------------------------------------------------------------------------------
// ECDSA cross-check against node:crypto

const CURVES = [
  { node: 'brainpoolP256r1', oid: '1.3.36.3.3.2.8.1.1.7', oidHex: '2b24030302080101' + '07', hash: 'sha256' },
  { node: 'brainpoolP384r1', oid: '1.3.36.3.3.2.8.1.1.11', oidHex: '2b24030302080101' + '0b', hash: 'sha384' },
  { node: 'brainpoolP512r1', oid: '1.3.36.3.3.2.8.1.1.13', oidHex: '2b24030302080101' + '0d', hash: 'sha512' },
  { node: 'prime256v1', oid: '1.2.840.10045.3.1.7', oidHex: '2a8648ce3d030107', hash: 'sha256' },
  { node: 'secp384r1', oid: '1.3.132.0.34', oidHex: '2b81040022', hash: 'sha384' },
  { node: 'secp521r1', oid: '1.3.132.0.35', oidHex: '2b81040023', hash: 'sha512' },
] as const;
type CurveCase = (typeof CURVES)[number];

interface EcKey {
  priv: KeyObject;
  point: Uint8Array;
  spec: CurveCase;
}

function ecKey(spec: CurveCase): EcKey {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: spec.node });
  const spki = new Uint8Array(publicKey.export({ type: 'spki', format: 'der' }));
  const curve = curveByOid(spec.oid)!;
  return { priv: privateKey, point: spki.slice(spki.length - (1 + 2 * curve.byteLength)), spec };
}

const ecSign = (key: EcKey, message: Uint8Array): Uint8Array =>
  new Uint8Array(sign(key.spec.hash, message, { key: key.priv, dsaEncoding: 'ieee-p1363' }));

describe('ECDSA against node:crypto', () => {
  it('supports exactly the six Annex 1C curves', () => {
    assert.deepEqual([...SUPPORTED_CURVE_OIDS].sort(), CURVES.map((c) => c.oid).sort());
  });

  for (const spec of CURVES) {
    it(`${spec.node}: accepts valid signatures, rejects tampering`, async () => {
      const curve = curveByOid(spec.oid)!;
      assert.equal(curve.hash, `SHA-${spec.hash.slice(3)}`);
      const key = ecKey(spec);
      for (let i = 0; i < 3; i++) {
        const message = randomBytes(50 + i * 70, i + 1);
        const signature = ecSign(key, message);
        assert.equal(signature.length, 2 * curve.byteLength);
        assert.equal(await ecdsaVerify(curve, key.point, message, signature), true);
        assert.equal(await ecdsaVerify(curve, key.point, flip(message, 3), signature), false);
        assert.equal(await ecdsaVerify(curve, key.point, message, flip(signature, 5)), false);
        assert.equal(await ecdsaVerify(curve, key.point, message, flip(signature, signature.length - 1)), false);
        assert.equal(await ecdsaVerify(curve, key.point, message, signature.subarray(1)), false);
      }
    });
  }

  it('rejects a signature made with another key and points that are not on the curve', async () => {
    const spec = CURVES[0];
    const curve = curveByOid(spec.oid)!;
    const a = ecKey(spec);
    const b = ecKey(spec);
    const message = randomBytes(64, 9);
    assert.equal(await ecdsaVerify(curve, b.point, message, ecSign(a, message)), false);
    await assert.rejects(ecdsaVerify(curve, flip(a.point, 40), message, ecSign(a, message)), /not on curve/);
    await assert.rejects(ecdsaVerify(curve, a.point.subarray(0, 64), message, ecSign(a, message)), /uncompressed/);
  });
});

// ---------------------------------------------------------------------------------------------
// Gen1 RSA

interface RsaKey {
  priv: KeyObject;
  n: bigint;
  e: bigint;
  d: bigint;
}

function rsaKey(): RsaKey {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 1024, publicExponent: 65537 });
  const jwk = privateKey.export({ format: 'jwk' });
  const b64 = (s: string | undefined): bigint => bytesToBigInt(new Uint8Array(Buffer.from(s!, 'base64url')));
  return { priv: createPrivateKey({ key: jwk, format: 'jwk' }), n: b64(jwk.n), e: b64(jwk.e), d: b64(jwk.d) };
}

const rsaPub = (k: RsaKey) => ({ n: k.n, e: k.e, length: 128 });
const rsaSign = (k: RsaKey, message: Uint8Array): Uint8Array => new Uint8Array(sign('sha1', message, k.priv));

const GEN1_CHA = fromHex('ff544143484f');
const GEN2_CHA = fromHex('ff534d524454');

/** ISO/IEC 9796-2 certificate as produced by an MSCA: signature || Cn' || CAR'. */
async function gen1Cert(p: { signer: RsaKey; car: Uint8Array; chr: Uint8Array; type: number; eov: number; subject: RsaKey; carPrime?: Uint8Array }): Promise<Uint8Array> {
  const content = concat(
    Uint8Array.of(0x01),
    p.car,
    GEN1_CHA,
    Uint8Array.of(p.type),
    u32(p.eov),
    p.chr,
    bigIntToBytes(p.subject.n, 128),
    bigIntToBytes(p.subject.e, 8),
  );
  assert.equal(content.length, 164);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-1', content as BufferSource));
  const sr = concat(Uint8Array.of(0x6a), content.subarray(0, 106), hash, Uint8Array.of(0xbc));
  const s = modPow(bytesToBigInt(sr), p.signer.d, p.signer.n);
  const signature = bigIntToBytes(s < p.signer.n - s ? s : p.signer.n - s, 128);
  return concat(signature, content.subarray(106), p.carPrime ?? p.car);
}

const authorityId = (nation: number, alpha: string, serial: number): Uint8Array =>
  Uint8Array.of(nation, ...[...alpha.padEnd(3, ' ')].map((c) => c.charCodeAt(0)), serial, 0xff, 0xff, 0x01);
const equipmentId = (serial: number, type: number): Uint8Array => Uint8Array.of(0, 0, 0, serial, 0x05, 0x24, type, 0x01);

describe('Gen1 RSA', () => {
  it('verifies RSASSA-PKCS1-v1_5 SHA-1 signatures made by node:crypto', async () => {
    const key = rsaKey();
    const message = randomBytes(300, 4);
    const signature = rsaSign(key, message);
    assert.equal(await verifyRsaSha1(message, signature, rsaPub(key)), true);
    assert.equal(await verifyRsaSha1(flip(message, 7), signature, rsaPub(key)), false);
    assert.equal(await verifyRsaSha1(message, flip(signature, 0), rsaPub(key)), false);
    assert.equal(await verifyRsaSha1(message, signature.subarray(1), rsaPub(key)), false);
    assert.equal(await verifyRsaSha1(message, rsaSign(rsaKey(), message), rsaPub(key)), false);
  });

  it('rejects a data signature padded with another hash', async () => {
    const key = rsaKey();
    const message = randomBytes(40, 5);
    const sha256Signature = new Uint8Array(sign('sha256', message, key.priv));
    assert.equal(await verifyRsaSha1(message, sha256Signature, rsaPub(key)), false);
  });
});

// ---------------------------------------------------------------------------------------------
// Synthetic cards: Gen1

function encodeDdd(files: RawFile[]): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const f of files) {
    const appendix = (f.generation === 1 ? 0 : 2) + (f.signature ? 1 : 0);
    parts.push(Uint8Array.of(f.fid >> 8, f.fid & 0xff, appendix, f.data.length >> 8, f.data.length & 0xff), f.data);
  }
  return concat(...parts);
}

const file = (fid: number, generation: 1 | 2, data: Uint8Array, signature = false): RawFile => ({ fid, generation, signature, data });

const DATA_FIDS = [FID.APPLICATION_IDENTIFICATION, FID.EVENTS_DATA, FID.DRIVER_ACTIVITY_DATA, FID.VEHICLES_USED];

interface Gen1Pki {
  erca: RsaKey;
  ercaId: Uint8Array;
  msca: RsaKey;
  card: RsaKey;
  mscaCert: Uint8Array;
  cardCert: Uint8Array;
}

async function gen1Pki(over: { cardType?: number; eov?: number } = {}): Promise<Gen1Pki> {
  const erca = rsaKey();
  const msca = rsaKey();
  const card = rsaKey();
  const ercaId = authorityId(0xfd, 'EC', 7);
  const mscaId = authorityId(0x12, 'FIN', 99);
  const eov = over.eov ?? timeReal('2035-01-01T00:00:00Z');
  const mscaCert = await gen1Cert({ signer: erca, car: ercaId, chr: mscaId, type: 0, eov, subject: msca });
  const cardCert = await gen1Cert({ signer: msca, car: mscaId, chr: equipmentId(7, over.cardType ?? 1), type: over.cardType ?? 1, eov, subject: card });
  return { erca, ercaId, msca, card, mscaCert, cardCert };
}

function gen1Card(pki: Gen1Pki, opts: { omit?: number[]; tamper?: number } = {}): RawFile[] {
  const files: RawFile[] = [file(FID.ICC, 1, randomBytes(25, 1)), file(FID.IC, 1, randomBytes(8, 2))];
  files.push(file(FID.CARD_CERTIFICATE, 1, pki.cardCert), file(FID.CA_CERTIFICATE, 1, pki.mscaCert));
  DATA_FIDS.forEach((fid, i) => {
    const data = randomBytes(120 + i * 30, 10 + i);
    files.push(file(fid, 1, opts.tamper === fid ? flip(data, 17) : data));
    files.push(file(fid, 1, rsaSign(pki.card, data), true));
  });
  return files.filter((f) => !opts.omit?.includes(f.fid));
}

function gen1Options(pki: Gen1Pki) {
  return { embeddedRoots: false, gen1Roots: [concat(pki.ercaId, bigIntToBytes(pki.erca.n, 128), bigIntToBytes(pki.erca.e, 8))] };
}

describe('verifyCard, synthetic Gen1 card', () => {
  it('verifies a valid card from bytes and from raw files', async () => {
    const pki = await gen1Pki();
    const files = gen1Card(pki);
    for (const input of [encodeDdd(files), files, encodeDdd(files).buffer as ArrayBuffer]) {
      const r = await verifyCard(input, gen1Options(pki));
      assert.equal(r.error, undefined);
      assert.equal(r.valid, true);
      assert.equal(r.generations.length, 1);
      const g = r.generations[0]!;
      assert.equal(g.generation, 1);
      assert.deepEqual(g.chain.map((s) => [s.role, s.ok]), [['root', true], ['ca', true], ['equipment', true]]);
      assert.equal(g.items.length, DATA_FIDS.length);
      assert.ok(g.items.every((i) => i.ok));
      assert.deepEqual(g.items.map((i) => i.name), ['application_identification', 'events_data', 'driver_activity_data', 'vehicles_used']);
    }
  });

  it('exposes certificate details', async () => {
    const pki = await gen1Pki();
    const r = await verifyCard(gen1Card(pki), gen1Options(pki));
    const [root, ca, card] = r.generations[0]!.chain.map((s) => s.certificate!);
    assert.equal(root!.nation, 'EC');
    assert.equal(ca!.nation, 'FIN');
    assert.equal(ca!.holder.kind, 'authority');
    assert.equal(ca!.chr, toHex(authorityId(0x12, 'FIN', 99)));
    assert.equal(card!.chr, toHex(equipmentId(7, 1)));
    assert.equal(card!.car, ca!.chr);
    assert.equal(card!.holder.kind, 'equipment');
    assert.equal(card!.holder.serialNumber, 7);
    assert.equal(card!.holder.manufactured, '2024-05');
    assert.equal(card!.equipmentType, 1);
    assert.equal(card!.equipmentTypeName, 'driver card');
    assert.equal(card!.keyType, 'RSA-1024');
    assert.equal(card!.validUntil, '2035-01-01T00:00:00Z');
    assert.equal(card!.nation, 'FIN');
  });

  it('flipping a data byte fails exactly that EF and leaves the chain valid', async () => {
    const pki = await gen1Pki();
    const r = await verifyCard(gen1Card(pki, { tamper: FID.DRIVER_ACTIVITY_DATA }), gen1Options(pki));
    assert.equal(r.valid, false);
    const g = r.generations[0]!;
    assert.equal(g.valid, false);
    assert.ok(g.chain.every((s) => s.ok));
    const bad = g.items.filter((i) => !i.ok);
    assert.deepEqual(bad.map((i) => [i.fid, i.name, i.error]), [[FID.DRIVER_ACTIVITY_DATA, 'driver_activity_data', 'Signature does not match the data']]);
    assert.equal(g.items.filter((i) => i.ok).length, DATA_FIDS.length - 1);
  });

  it('reports a missing signature, a missing card certificate and a missing CA certificate', async () => {
    const pki = await gen1Pki();
    const noSig = gen1Card(pki).filter((f) => !(f.signature && f.fid === FID.EVENTS_DATA));
    const a = await verifyCard(noSig, gen1Options(pki));
    assert.equal(a.valid, false);
    assert.deepEqual(a.generations[0]!.items.filter((i) => !i.ok).map((i) => [i.name, i.error]), [['events_data', 'Signature missing']]);

    const b = await verifyCard(gen1Card(pki, { omit: [FID.CARD_CERTIFICATE] }), gen1Options(pki));
    const eq = b.generations[0]!.chain.find((s) => s.role === 'equipment')!;
    assert.equal(eq.ok, false);
    assert.match(eq.error!, /card certificate \(EF 0xC100\) missing/);
    assert.ok(b.generations[0]!.items.every((i) => !i.ok && i.error === 'Signing certificate not available'));

    const c = await verifyCard(gen1Card(pki, { omit: [FID.CA_CERTIFICATE] }), gen1Options(pki));
    assert.match(c.generations[0]!.chain[0]!.error!, /CA certificate \(EF 0xC108\) missing/);
    assert.equal(c.generations[0]!.chain.find((s) => s.role === 'equipment')!.ok, false);
    assert.equal(c.valid, false);
  });

  it('is not trusted without the matching ERCA key', async () => {
    const pki = await gen1Pki();
    const other = await gen1Pki();
    const r = await verifyCard(gen1Card(pki), gen1Options(other));
    assert.equal(r.valid, false);
    // same key identifier, different key: the CA certificate signature does not verify, so nothing is trusted
    assert.match(r.generations[0]!.chain.find((s) => s.role === 'ca')!.error!, /invalid/);
    assert.ok(r.generations[0]!.items.every((i) => !i.ok));
  });

  it('rejects a certificate signed by the wrong key and a CHA of the wrong type', async () => {
    const pki = await gen1Pki();
    const forged = await gen1Cert({
      signer: rsaKey(),
      car: authorityId(0x12, 'FIN', 99),
      chr: equipmentId(7, 1),
      type: 1,
      eov: timeReal('2035-01-01T00:00:00Z'),
      subject: pki.card,
    });
    const r1 = await verifyCard(gen1Card({ ...pki, cardCert: forged }), gen1Options(pki));
    assert.equal(r1.valid, false);
    assert.match(r1.generations[0]!.chain.find((s) => s.role === 'equipment')!.error!, /invalid/);

    const vuTyped = await gen1Pki({ cardType: 6 });
    const r2 = await verifyCard(gen1Card(vuTyped), gen1Options(vuTyped));
    assert.equal(r2.valid, false);
    assert.match(r2.generations[0]!.chain.find((s) => s.role === 'equipment')!.error!, /Unexpected equipment type 6/);
  });

  it('refuses an `at` that is not a valid date', async () => {
    const pki = await gen1Pki();
    await assert.rejects(verifyCard(encodeDdd(gen1Card(pki)), { ...gen1Options(pki), at: new Date('not a date') }), /Invalid options.at/);
  });

  it('fails a download that repeats a signed file', async () => {
    const pki = await gen1Pki();
    const other = randomBytes(90, 99);
    const files = [...gen1Card(pki), file(FID.DRIVER_ACTIVITY_DATA, 1, other), file(FID.DRIVER_ACTIVITY_DATA, 1, rsaSign(pki.card, other), true)];
    const r = await verifyCard(encodeDdd(files), gen1Options(pki));
    assert.equal(r.valid, false);
    const items = r.generations[0]!.items.filter((i) => i.name === 'driver_activity_data');
    assert.ok(items.length > 0 && items.every((i) => !i.ok && i.error === 'File appears more than once in the download'));
  });

  it('enforces End Of Validity when `at` is given', async () => {
    const pki = await gen1Pki({ eov: timeReal('2030-01-01T00:00:00Z') });
    const ok = await verifyCard(gen1Card(pki), { ...gen1Options(pki), at: new Date('2029-12-31T00:00:00Z') });
    assert.equal(ok.valid, true);
    const late = await verifyCard(gen1Card(pki), { ...gen1Options(pki), at: new Date('2030-06-01T00:00:00Z') });
    assert.equal(late.valid, false);
    assert.match(late.generations[0]!.chain.find((s) => s.role === 'ca')!.error!, /expired on 2030-01-01/);
    assert.equal(late.generations[0]!.items.every((i) => i.ok), true);
  });
});

// ---------------------------------------------------------------------------------------------
// Synthetic cards: Gen2

function derLength(n: number): Uint8Array {
  if (n < 0x80) return Uint8Array.of(n);
  if (n < 0x100) return Uint8Array.of(0x81, n);
  return Uint8Array.of(0x82, n >> 8, n & 0xff);
}
const tlv = (tag: number[], value: Uint8Array): Uint8Array => concat(Uint8Array.from(tag), derLength(value.length), value);

function gen2Cert(p: { signer: EcKey; subject: EcKey; car: Uint8Array; chr: Uint8Array; type: number; from?: string; until?: string }): Uint8Array {
  const body = tlv(
    [0x7f, 0x4e],
    concat(
      tlv([0x5f, 0x29], Uint8Array.of(0)),
      tlv([0x42], p.car),
      tlv([0x5f, 0x4c], concat(GEN2_CHA, Uint8Array.of(p.type))),
      tlv([0x7f, 0x49], concat(tlv([0x06], fromHex(p.subject.spec.oidHex)), tlv([0x86], p.subject.point))),
      tlv([0x5f, 0x20], p.chr),
      tlv([0x5f, 0x25], u32(timeReal(p.from ?? '2020-01-01T00:00:00Z'))),
      tlv([0x5f, 0x24], u32(timeReal(p.until ?? '2040-01-01T00:00:00Z'))),
    ),
  );
  return tlv([0x7f, 0x21], concat(body, tlv([0x5f, 0x37], ecSign(p.signer, body))));
}

interface Gen2Pki {
  root: EcKey;
  rootId: Uint8Array;
  rootCert: Uint8Array;
  msca: EcKey;
  mscaId: Uint8Array;
  mscaCert: Uint8Array;
  card: EcKey;
  cardCert: Uint8Array;
}

function gen2Pki(over: { rootCurve?: CurveCase; mscaCurve?: CurveCase; cardCurve?: CurveCase; cardType?: number; serial?: number; signedBy?: { key: EcKey; id: Uint8Array } } = {}): Gen2Pki {
  const root = ecKey(over.rootCurve ?? CURVES[0]);
  const msca = ecKey(over.mscaCurve ?? CURVES[3]);
  const card = ecKey(over.cardCurve ?? CURVES[3]);
  const rootId = authorityId(0xfd, 'EC', over.serial ?? 2);
  const mscaId = authorityId(0x12, 'FIN', 50);
  const rootCert = gen2Cert({ signer: root, subject: root, car: rootId, chr: rootId, type: 13 });
  const issuer = over.signedBy ?? { key: root, id: rootId };
  const mscaCert = gen2Cert({ signer: issuer.key, subject: msca, car: issuer.id, chr: mscaId, type: 14 });
  const cardCert = gen2Cert({ signer: msca, subject: card, car: mscaId, chr: equipmentId(9, 17), type: over.cardType ?? 17 });
  return { root, rootId, rootCert, msca, mscaId, mscaCert, card, cardCert };
}

function gen2Card(pki: Gen2Pki, opts: { tamper?: number; link?: Uint8Array } = {}): RawFile[] {
  const files: RawFile[] = [
    file(FID.CARD_CERTIFICATE, 2, randomBytes(204, 3)),
    file(FID.CARD_SIGN_CERTIFICATE, 2, pki.cardCert),
    file(FID.CA_CERTIFICATE, 2, pki.mscaCert),
  ];
  if (opts.link) files.push(file(FID.LINK_CERTIFICATE, 2, opts.link));
  DATA_FIDS.forEach((fid, i) => {
    const data = randomBytes(200 + i * 41, 30 + i);
    files.push(file(fid, 2, opts.tamper === fid ? flip(data, 100) : data));
    files.push(file(fid, 2, ecSign(pki.card, data), true));
  });
  return files;
}

describe('verifyCard, synthetic Gen2 card', () => {
  for (const [name, over] of [
    ['brainpoolP256r1 root, NIST P-256 MSCA and card', {}],
    ['brainpoolP384r1 chain', { rootCurve: CURVES[1], mscaCurve: CURVES[1], cardCurve: CURVES[1] }],
    ['brainpoolP512r1 chain', { rootCurve: CURVES[2], mscaCurve: CURVES[2], cardCurve: CURVES[2] }],
    ['NIST P-384 root, P-521 MSCA, brainpoolP256r1 card', { rootCurve: CURVES[4], mscaCurve: CURVES[5], cardCurve: CURVES[0] }],
  ] as const) {
    it(`verifies ${name}`, async () => {
      const pki = gen2Pki(over);
      const r = await verifyCard(encodeDdd(gen2Card(pki)), { embeddedRoots: false, gen2Roots: [pki.rootCert] });
      assert.equal(r.valid, true, JSON.stringify(r.generations[0]!.chain.map((s) => s.error)));
      const g = r.generations[0]!;
      assert.equal(g.generation, 2);
      assert.deepEqual(g.chain.map((s) => [s.role, s.ok]), [['root', true], ['ca', true], ['equipment', true]]);
      assert.equal(g.chain[2]!.certificate!.keyType, curveByOid(('cardCurve' in over ? over.cardCurve : CURVES[3]).oid)!.name);
      assert.equal(g.items.length, DATA_FIDS.length);
      assert.ok(g.items.every((i) => i.ok));
    });
  }

  it('exposes certificate details', async () => {
    const pki = gen2Pki();
    const r = await verifyCard(gen2Card(pki), { embeddedRoots: false, gen2Roots: [pki.rootCert] });
    const [root, ca, card] = r.generations[0]!.chain.map((s) => s.certificate!);
    assert.equal(root!.selfSigned, true);
    assert.equal(root!.nation, 'EC');
    assert.equal(ca!.nation, 'FIN');
    assert.equal(ca!.equipmentTypeName, 'MSCA');
    assert.equal(card!.equipmentType, 17);
    assert.equal(card!.holder.serialNumber, 9);
    assert.equal(card!.validFrom, '2020-01-01T00:00:00Z');
    assert.equal(card!.validUntil, '2040-01-01T00:00:00Z');
    assert.equal(card!.car, ca!.chr);
  });

  it('flipping a data byte fails exactly that EF and leaves the chain valid', async () => {
    const pki = gen2Pki();
    const r = await verifyCard(gen2Card(pki, { tamper: FID.EVENTS_DATA }), { embeddedRoots: false, gen2Roots: [pki.rootCert] });
    assert.equal(r.valid, false);
    const g = r.generations[0]!;
    assert.ok(g.chain.every((s) => s.ok));
    assert.deepEqual(g.items.filter((i) => !i.ok).map((i) => i.fid), [FID.EVENTS_DATA]);
    assert.equal(g.items.filter((i) => i.ok).length, DATA_FIDS.length - 1);
  });

  it('rejects an MSCA certificate signed by an untrusted root and a CHA of the wrong type', async () => {
    const pki = gen2Pki();
    const stranger = gen2Pki({ serial: 3 });
    const r = await verifyCard(gen2Card(pki), { embeddedRoots: false, gen2Roots: [stranger.rootCert] });
    assert.equal(r.valid, false);
    assert.match(r.generations[0]!.chain.find((s) => s.role === 'ca')!.error!, /No trusted root or link certificate/);

    // same CHR as the real root, different key
    const impostor = gen2Pki({ serial: 2 });
    const r2 = await verifyCard(gen2Card(pki), { embeddedRoots: false, gen2Roots: [impostor.rootCert] });
    assert.equal(r2.valid, false);
    assert.match(r2.generations[0]!.chain.find((s) => s.role === 'ca')!.error!, /signature is invalid/);

    const wrongType = gen2Pki({ cardType: 19 });
    const r3 = await verifyCard(gen2Card(wrongType), { embeddedRoots: false, gen2Roots: [wrongType.rootCert] });
    assert.match(r3.generations[0]!.chain.find((s) => s.role === 'equipment')!.error!, /Unexpected equipment type 19/);
    assert.equal(r3.valid, false);
  });

  it('reports missing certificates and signatures without throwing', async () => {
    const pki = gen2Pki();
    const options = { embeddedRoots: false, gen2Roots: [pki.rootCert] };
    const noCard = gen2Card(pki).filter((f) => f.fid !== FID.CARD_SIGN_CERTIFICATE);
    const a = await verifyCard(noCard, options);
    assert.equal(a.valid, false);
    assert.match(a.generations[0]!.chain.find((s) => s.role === 'equipment')!.error!, /card signing certificate \(EF 0xC101\) missing/);
    assert.ok(a.generations[0]!.items.every((i) => i.error === 'Signing certificate not available'));

    const noCa = gen2Card(pki).filter((f) => f.fid !== FID.CA_CERTIFICATE);
    const b = await verifyCard(noCa, options);
    assert.equal(b.valid, false);
    assert.match(b.generations[0]!.chain[0]!.error!, /CA certificate \(EF 0xC108\) missing/);

    const noSigs = gen2Card(pki).filter((f) => !f.signature);
    const c = await verifyCard(noSigs, options);
    assert.equal(c.valid, false);
    assert.ok(c.generations[0]!.items.every((i) => i.error === 'Signature missing'));

    const orphan = gen2Card(pki).filter((f) => f.signature || f.fid !== FID.VEHICLES_USED);
    const d = await verifyCard(orphan, options);
    assert.deepEqual(d.generations[0]!.items.filter((i) => !i.ok).map((i) => [i.fid, i.error]), [[FID.VEHICLES_USED, 'Signed data missing']]);

    const garbage = await verifyCard(Uint8Array.of(1, 2, 3));
    assert.equal(garbage.valid, false);
    assert.ok(garbage.error);
    const nothing = await verifyCard(new Uint8Array(0));
    assert.equal(nothing.valid, false);
    assert.equal(nothing.error, 'No signed data to verify');
    const vu = await verifyCard(Uint8Array.of(0x76, 0x01, 0, 0, 0));
    assert.match(vu.error!, /verifyVehicleUnit/);
  });

  it('follows an ERCA link certificate (root rollover) from options or from the card', async () => {
    const oldRoot = gen2Pki({ serial: 1 });
    // the new root: key pair on another curve, certified by the old root through a link certificate
    const newRootKey = ecKey(CURVES[1]);
    const newRootId = authorityId(0xfd, 'EC', 2);
    const link = gen2Cert({ signer: oldRoot.root, subject: newRootKey, car: oldRoot.rootId, chr: newRootId, type: 13 });
    const pki = gen2Pki({ signedBy: { key: newRootKey, id: newRootId } });
    const options = { embeddedRoots: false, gen2Roots: [oldRoot.rootCert] };

    const without = await verifyCard(gen2Card(pki), options);
    assert.equal(without.valid, false);
    assert.match(without.generations[0]!.chain.find((s) => s.role === 'ca')!.error!, /No trusted root or link certificate/);

    for (const r of [
      await verifyCard(gen2Card(pki), { ...options, linkCertificates: [link] }),
      await verifyCard(gen2Card(pki, { link }), options),
    ]) {
      assert.equal(r.valid, true, JSON.stringify(r.generations[0]!.chain.map((s) => s.error)));
      assert.deepEqual(r.generations[0]!.chain.map((s) => [s.role, s.ok]), [['root', true], ['link', true], ['ca', true], ['equipment', true]]);
      assert.equal(r.generations[0]!.chain[1]!.certificate!.car, toHex(oldRoot.rootId));
      assert.equal(r.generations[0]!.chain[1]!.certificate!.chr, toHex(newRootId));
    }

    // a link certificate that the trusted root did not sign must not create trust
    const forged = gen2Cert({ signer: ecKey(CURVES[0]), subject: newRootKey, car: oldRoot.rootId, chr: newRootId, type: 13 });
    const bad = await verifyCard(gen2Card(pki, { link: forged }), options);
    assert.equal(bad.valid, false);
  });

  it('rejects invalid options', async () => {
    const pki = gen2Pki();
    await assert.rejects(verifyCard(gen2Card(pki), { embeddedRoots: false, gen2Roots: [new Uint8Array(10)] }), /Invalid Gen2 root certificate #0/);
    await assert.rejects(verifyCard(gen1Card(await gen1Pki()), { gen1Roots: [new Uint8Array(10)] }), /Invalid Gen1 root key #0/);
    // a non-self-signed certificate is no root
    await assert.rejects(verifyCard(gen2Card(pki), { embeddedRoots: false, gen2Roots: [pki.mscaCert] }), /not self-signed/);
  });

  it('verifies a card with Gen1 and Gen2 applications, each against its own chain', async () => {
    const p1 = await gen1Pki();
    const p2 = gen2Pki();
    const r = await verifyCard([...gen1Card(p1), ...gen2Card(p2)], {
      embeddedRoots: false,
      gen1Roots: gen1Options(p1).gen1Roots,
      gen2Roots: [p2.rootCert],
    });
    assert.equal(r.valid, true);
    assert.deepEqual(r.generations.map((g) => [g.generation, g.valid]), [[1, true], [2, true]]);
  });

  it('an invalid Gen2 chain does not hide a valid Gen1 result', async () => {
    const p1 = await gen1Pki();
    const p2 = gen2Pki();
    const r = await verifyCard([...gen1Card(p1), ...gen2Card(p2)], { embeddedRoots: false, gen1Roots: gen1Options(p1).gen1Roots });
    assert.equal(r.valid, false);
    assert.deepEqual(r.generations.map((g) => [g.generation, g.valid]), [[1, true], [2, false]]);
  });
});

// ---------------------------------------------------------------------------------------------
// Vehicle units

describe('verifyVehicleUnit', () => {
  async function gen1Vu() {
    const pki = await gen1Pki({ cardType: 6 });
    const transfers = [0x01, 0x02, 0x03].map((trep, i) => {
      const signedData = randomBytes(150 + i * 20, 60 + i);
      return { trep, generation: 'gen1' as const, name: `overview_${trep}`, signedData, signature: rsaSign(pki.card, signedData) };
    });
    const download: VehicleUnitSignatureInput = { transfers, overview: { mscaCertificate: pki.mscaCert, vuCertificate: pki.cardCert } };
    return { pki, download };
  }

  it('verifies Gen1 transfers and names the one that failed', async () => {
    const { pki, download } = await gen1Vu();
    const options = gen1Options(pki);
    const ok = await verifyVehicleUnit(download, options);
    assert.equal(ok.valid, true);
    // The unsigned interface version transfer that opens a 2nd version download is not a failure.
    const versioned = { ...download, transfers: [{ trep: 0x00, generation: 'gen1' as const, name: 'interface_version', signedData: Uint8Array.of(1, 1), signature: null }, ...download.transfers] };
    assert.equal((await verifyVehicleUnit(versioned, options)).valid, true);
    const cut = await verifyVehicleUnit({ ...download, incomplete: 'activities transfer: truncated' }, options);
    assert.equal(cut.valid, false);
    assert.match(cut.error!, /Download incomplete/);
    assert.deepEqual(ok.generations[0]!.chain.map((s) => [s.role, s.ok]), [['root', true], ['ca', true], ['equipment', true]]);
    assert.equal(ok.generations[0]!.chain[2]!.certificate!.equipmentType, 6);

    const tampered: VehicleUnitSignatureInput = {
      ...download,
      transfers: download.transfers.map((t) => (t.trep === 0x02 ? { ...t, signedData: flip(t.signedData, 0) } : t)),
    };
    const bad = await verifyVehicleUnit(tampered, options);
    assert.equal(bad.valid, false);
    assert.deepEqual(bad.generations[0]!.items.map((i) => [i.trep, i.name, i.ok]), [[1, 'overview_1', true], [2, 'overview_2', false], [3, 'overview_3', true]]);
    assert.ok(bad.generations[0]!.chain.every((s) => s.ok));

    const unsigned = { ...download, transfers: download.transfers.map((t) => (t.trep === 3 ? { ...t, signature: null } : t)) };
    const missing = await verifyVehicleUnit(unsigned, options);
    assert.equal(missing.generations[0]!.items[2]!.error, 'Signature missing');
  });

  it('verifies Gen2 and Gen2 version 2 transfers', async () => {
    const pki = gen2Pki({ cardType: 19, mscaCurve: CURVES[1], cardCurve: CURVES[1] });
    const mk = (trep: number, generation: 'gen2' | 'gen2v2') => {
      const signedData = randomBytes(300, trep);
      return { trep, generation, name: `t${trep}`, signedData, signature: ecSign(pki.card, signedData) };
    };
    const download: VehicleUnitSignatureInput = {
      transfers: [mk(0x21, 'gen2'), mk(0x22, 'gen2v2')],
      overview: { mscaCertificate: pki.mscaCert, vuCertificate: pki.cardCert },
    };
    const options = { embeddedRoots: false, gen2Roots: [pki.rootCert] };
    const r = await verifyVehicleUnit(download, options);
    assert.equal(r.valid, true, JSON.stringify(r.generations[0]!.chain.map((s) => s.error)));
    assert.equal(r.generations[0]!.items.length, 2);
    assert.equal(r.generations[0]!.chain[2]!.certificate!.equipmentType, 19);

    const bad = await verifyVehicleUnit(
      { ...download, transfers: download.transfers.map((t) => (t.trep === 0x22 ? { ...t, signature: flip(t.signature!, 9) } : t)) },
      options,
    );
    assert.equal(bad.valid, false);
    assert.deepEqual(bad.generations[0]!.items.map((i) => [i.trep, i.ok]), [[0x21, true], [0x22, false]]);
  });

  it('reports missing certificates without throwing', async () => {
    const { pki, download } = await gen1Vu();
    const options = gen1Options(pki);
    const noVu = await verifyVehicleUnit({ ...download, overview: { ...download.overview!, vuCertificate: null } }, options);
    assert.equal(noVu.valid, false);
    assert.match(noVu.generations[0]!.chain.find((s) => s.role === 'equipment')!.error!, /VU certificate missing/);
    assert.ok(noVu.generations[0]!.items.every((i) => i.error === 'Signing certificate not available'));

    const none = await verifyVehicleUnit({ ...download, overview: { mscaCertificate: null, vuCertificate: null } }, options);
    assert.equal(none.valid, false);
    assert.match(none.generations[0]!.chain[0]!.error!, /MSCA certificate missing/);

    const empty = await verifyVehicleUnit({ transfers: [], overview: { mscaCertificate: null, vuCertificate: null } });
    assert.equal(empty.valid, false);
    assert.ok(empty.error);
  });

  it('a transfer of the generation that has no certificates in the overview fails, the other still verifies', async () => {
    const { pki, download } = await gen1Vu();
    const g2data = randomBytes(64, 1);
    const mixed: VehicleUnitSignatureInput = {
      ...download,
      transfers: [...download.transfers, { trep: 0x31, generation: 'gen2', name: 'overview_gen2', signedData: g2data, signature: randomBytes(64, 2) }],
    };
    const r = await verifyVehicleUnit(mixed, gen1Options(pki));
    assert.equal(r.valid, false);
    assert.deepEqual(r.generations.map((g) => [g.generation, g.valid]), [[1, true], [2, false]]);
    assert.match(r.generations[1]!.chain[0]!.error!, /Gen2 MSCA certificate missing/);
  });
});

// ---------------------------------------------------------------------------------------------
// Existing fixture without signatures

describe('verifyCard on an unsigned golden fixture', () => {
  it('reports the missing signatures and certificates', async () => {
    const bytes = new Uint8Array(readFileSync(new URL('./fixtures/way-platform/000/card.ddd', import.meta.url)));
    const r = await verifyCard(bytes);
    assert.equal(r.valid, false);
    const g = r.generations[0]!;
    assert.equal(g.valid, false);
    assert.ok(g.chain.every((s) => !s.ok && /missing/.test(s.error!)));
    assert.ok(g.items.length > 0 && g.items.every((i) => !i.ok && i.error === 'Signature missing'));
  });
});

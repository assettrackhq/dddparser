// Embedded European Root CA (ERCA) trust anchors.
//
// Origin: JRC ERCA, https://dtc.jrc.ec.europa.eu (European Root Certification Authority of the
// digital tachograph system). The bytes are the files `EC_PK.bin` and `ERCA_Gen2_Root_Certificate.bin`
// as distributed by the JRC and bundled by way-platform/tachograph-go (MIT,
// Copyright (c) 2025 Way Data Technologies Oy), internal/cert/certcache/root/.
//
// Rollover keys published later by the ERCA (and their link certificates) are not embedded; pass them
// through the `gen1Roots`, `gen2Roots` and `linkCertificates` verification options.

import { fromHex } from './bytes.ts';

/**
 * ERCA first-generation public key (Annex 1C Appendix 11, Part A, section 2.1): 144 bytes,
 * 8-byte key identifier, 128-byte modulus, 8-byte public exponent.
 */
const EC_PK_HEX = [
  'fd45432000ffff01e980763a444a95250a958782d1d54acfc323d25f3946b816e92fcf9d32b42a2613d1a363b4e43532',
  'a026686329c89663ccc001f7278206b6ab65ad2871848a680f6a57d8fda1d782c9b5812903ea5b66e2a9be1d85bdd0fd',
  'ae76a46088d71a6176b1f6a98419100424dc56d0846aa3c84390d3517a0f1192dedff740924cdba70000000000010001',
].join('');

/**
 * ERCA second-generation root certificate (self-signed, BER-TLV tag 7F21), 205 bytes,
 * brainpoolP256r1 public key.
 */
const ERCA_GEN2_ROOT_HEX = [
  '7f2181c97f4e81825f2901004208fd45432001ffff015f4c07ff534d5244540d7f494e06092b24030302080101078641',
  '0408c04e3926c8de85544240cde40dab70d2b47e0f83762522d7b0b8543b9b29dc80e5c67b82a62d55e3483ab4b00a24',
  'c2a2566c3786797a1a052822ab4bf1f2925f2008fd45432001ffff015f25045b21b0005f24049b8fae805f374065c62a',
  'c13ded147fa8d1d11a8f5bf2cf9e95db1b43d253b48b615b2fe70b3fd82aa8d33d27f0f4d7367c04903bbbe6375b643a',
  '19c5b83d19fc7485db476c7067',
].join('');

export const ERCA_GEN1_ROOT_KEY: Uint8Array = fromHex(EC_PK_HEX);
export const ERCA_GEN2_ROOT_CERTIFICATE: Uint8Array = fromHex(ERCA_GEN2_ROOT_HEX);

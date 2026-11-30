// Public types of the signature and certificate chain verification API.

/** Decoded 8-byte KeyIdentifier (Annex 1C Appendix 1, 2.86): the CHR or CAR of a certificate. */
export interface KeyIdentifier {
  /** The 8 bytes as lower-case hex. */
  hex: string;
  /** "authority" for ERCA and MSCA keys, "equipment" for card, vehicle unit and sensor keys. */
  kind: 'authority' | 'equipment';
  /** Authority keys: distinguishing sign of the nation ("FIN"), "EC" for the European root. */
  nation: string | null;
  /** Authority keys: serial number distinguishing the keys of one authority. */
  keySerial?: number;
  /** Equipment keys: manufacturer specific serial number. */
  serialNumber?: number;
  /** Equipment keys: manufacturing month "YYYY-MM" (null when the BCD value is malformed). */
  manufactured?: string | null;
  equipmentType?: number;
  manufacturerCode?: number;
}

export interface CertificateInfo {
  generation: 1 | 2;
  /** "RSA-1024", "brainpoolP256r1", "NIST P-256", and so on. */
  keyType: string;
  /** Certificate Holder Reference, 8 bytes as hex. */
  chr: string;
  /** Certification Authority Reference, 8 bytes as hex. */
  car: string;
  holder: KeyIdentifier;
  authority: KeyIdentifier;
  /** Nation of the holder for authority certificates, otherwise of the issuing authority. */
  nation: string | null;
  /** Equipment type from the Certificate Holder Authorisation (Appendix 1, EquipmentType), null when absent. */
  equipmentType: number | null;
  equipmentTypeName: string | null;
  /** Gen2 only (Certificate Effective Date), ISO "YYYY-MM-DDTHH:MM:SSZ". */
  validFrom: string | null;
  /** Gen1: End Of Validity, Gen2: Certificate Expiration Date. Null when unlimited. */
  validUntil: string | null;
  /** CAR equals CHR (ERCA root certificate). */
  selfSigned: boolean;
}

export type CertificateRole = 'root' | 'link' | 'ca' | 'equipment';

/** One link of a certificate chain, ordered from the trust anchor to the signing equipment. */
export interface CertificateStep {
  role: CertificateRole;
  /** Readable form of the certificate holder reference, "unknown" when the certificate could not be read. */
  subject: string;
  /** Readable form of the certification authority reference. */
  authority: string;
  ok: boolean;
  error?: string;
  /** Null when the certificate is missing or unreadable. */
  certificate: CertificateInfo | null;
}

/**
 * A signed data item: a card EF (fid) or a vehicle unit transfer (trep). `ok` means the signature
 * verifies under the public key of the signing certificate; whether that certificate is trusted is
 * told by the chain of the generation.
 */
export interface SignedItemResult {
  fid?: number;
  trep?: number;
  name: string;
  ok: boolean;
  error?: string;
}

export interface GenerationReport {
  generation: 1 | 2;
  /** The chain is trusted, at least one item was checked and every item verified. */
  valid: boolean;
  chain: CertificateStep[];
  items: SignedItemResult[];
  /** Set when nothing could be checked for this generation. */
  error?: string;
}

export interface VerificationReport {
  valid: boolean;
  generations: GenerationReport[];
  /** Set when the input could not be processed at all (malformed container, nothing to verify). */
  error?: string;
}

export interface VerifyOptions {
  /** Additional trusted Gen1 ERCA public keys in EC_PK.bin format (8-byte key id, 128-byte modulus, 8-byte exponent). */
  gen1Roots?: Uint8Array[];
  /** Additional trusted Gen2 ERCA root certificates (self-signed, tag 7F21). */
  gen2Roots?: Uint8Array[];
  /**
   * Gen2 ERCA link certificates (tag 7F21). A link certificate becomes a trust anchor only after it
   * verifies against an already trusted root. Link certificates stored on the card are used as well.
   */
  linkCertificates?: Uint8Array[];
  /** Use the embedded ERCA roots. Default true. */
  embeddedRoots?: boolean;
  /**
   * Instant at which every certificate must be temporally valid (for example the download time).
   * When omitted, validity periods are reported but not enforced, so that old downloads still verify.
   */
  at?: Date;
}

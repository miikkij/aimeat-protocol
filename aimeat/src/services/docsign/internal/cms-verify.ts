/**
 * @file src/services/docsign/internal/cms-verify.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Verifies a CMS SignedData (RFC 5652) the way PAdES and CAdES use it: the content
 *   digest against the messageDigest attribute, the signer's signature over the signed attributes,
 *   the ESS signing-certificate binding, and an RFC 3161 timestamp token either over the signature
 *   (a signature timestamp) or over the document (a document timestamp).
 *
 *   THE SIGNED ATTRIBUTES ARE VERIFIED AS RECEIVED. The signature covers the encoding of the
 *   signed attributes with the outer tag changed from [0] to SET. Re-encoding a parsed structure
 *   can change bytes (a BER length, an attribute order), so the raw bytes are taken from the BER
 *   tree (ber.ts, over asn1js) and only the first byte is replaced. The typed fields are read with
 *   @peculiar/asn1-cms. Both are MIT.
 *
 *   THIS FILE DECIDES NOTHING ABOUT TRUST. It answers "is this signature intact and made with the
 *   key in this certificate". Whether that certificate belongs to someone trusted is
 *   trust-chain.ts's question, and whether it was revoked is revocation.ts's.
 *
 *   ONE TREE, ONE SIGNER RECORD. The CMS is decoded once, its elements are taken by their place in the
 *   RFC 5652 structure (an element too many, or out of place, is not read), and everything said about
 *   a signer comes from that signer's own record in the tree. Two readers of the same bytes can choose
 *   different records, and then the digest of one is reported with the signature of the other.
 * @structure CmsCheck · TimestampCheck · verifyCmsSigners · verifyCms · verifyTimestampToken · digestName · OIDs
 * @usage const checks = verifyCmsSigners(cmsDer, signedBytes);
 * @version-history
 *   2026-12-23 — One signer record is chosen once (readSignedData, F-4cb41b29a6): verifyCmsSigners
 *     answers for each record, verifyCms for the first, and a timestamp token has exactly one. A signer
 *     named by its subject key identifier verifies: the reader took that identifier for the signed
 *     attributes, both being tagged [0]. What the file makes this reader do draws on the check's budget
 *     (check-budget.ts), and one CMS holds at most MAX_SIGNERS records (F-da814b2482). WEAK_DIGEST
 *     is also said of SHA-1 in the signature algorithm, and in a timestamp's signature or imprint
 *     (F-9bc6f69cd7). The content and the signature value are read also when they are written in
 *     pieces, as a program that signs a stream writes them (octetsOf). Security review portion 51.
 *   2026-12-23 — Security review portion 51, third round: a certificate that reads while its key does not
 *     is KEY_UNREADABLE, never a failed signature and never a throw; TimestampCheck.unchecked says the
 *     same of a token. A signer record that does not read is SIGNER_UNREADABLE, apart from a file that is
 *     no CMS.
 *   2026-12-23 — The same review, fourth round: everything is decoded by ber.ts, which knows damaged from
 *     too large. A SignedData that is damaged, or is not in the RFC 5652 form, is SIGNER_UNREADABLE and
 *     no longer passes for no CMS; revocation data in it with a date that is none does not spoil the signature.
 *   2026-12-24 — A record without signed attributes over content that is a signer's signed attributes is
 *     NO_MESSAGE_DIGEST and not a valid signature (areSignedAttributes, which decides from the outer form
 *     and not from the values). A file that names SignedData and does not begin as one is no signature (beginsAs).
 *   v1.0.0 — 2026-10-09 — Initial (wish-virallisen-dokumentin-allekirjoitus-ja-allekirjoituksen-tark).
 */
import { createHash, createPublicKey, publicDecrypt, verify as cryptoVerify, constants, type X509Certificate, type KeyObject } from 'node:crypto';
import * as asn1js from 'asn1js';
import { AsnConvert } from '@peculiar/asn1-schema';
import { Attribute, EncapsulatedContentInfo, SignerInfo } from '@peculiar/asn1-cms';
import { TSTInfo } from '@peculiar/asn1-tsp';
import { asType, berRoot, openCertificate, outlineAt, readAs, readBer, type Block, type StandsAlone } from './ber.js';
import { spendWork, tooComplex } from './check-budget.js';
import { readCert, verifyCost } from './x509-info.js';
import { isoOrNull } from './revocation-answer.js';
import { logger } from '../../../utils/logger.js';

export const CMS_OID = {
  signedData: '1.2.840.113549.1.7.2',
  data: '1.2.840.113549.1.7.1',
  tstInfo: '1.2.840.113549.1.9.16.1.4',
  messageDigest: '1.2.840.113549.1.9.4',
  signingTime: '1.2.840.113549.1.9.5',
  contentType: '1.2.840.113549.1.9.3',
  signingCertificate: '1.2.840.113549.1.9.16.2.12',
  signingCertificateV2: '1.2.840.113549.1.9.16.2.47',
  signatureTimeStamp: '1.2.840.113549.1.9.16.2.14',
  adbeRevocation: '1.2.840.113583.1.1.8',
} as const;

const DIGESTS: Record<string, string> = {
  '1.3.14.3.2.26': 'sha1',
  '2.16.840.1.101.3.4.2.4': 'sha224',
  '2.16.840.1.101.3.4.2.1': 'sha256',
  '2.16.840.1.101.3.4.2.2': 'sha384',
  '2.16.840.1.101.3.4.2.3': 'sha512',
  '2.16.840.1.101.3.4.2.8': 'sha3-256',
  '2.16.840.1.101.3.4.2.9': 'sha3-384',
  '2.16.840.1.101.3.4.2.10': 'sha3-512',
};

/** Signature algorithm OID → [kind, digest or null when the digest comes from digestAlgorithm]. */
const SIG_ALGS: Record<string, [kind: 'rsa' | 'pss' | 'ecdsa' | 'ed25519' | 'ed448', digest: string | null]> = {
  '1.2.840.113549.1.1.1': ['rsa', null],
  '1.2.840.113549.1.1.5': ['rsa', 'sha1'],
  '1.2.840.113549.1.1.14': ['rsa', 'sha224'],
  '1.2.840.113549.1.1.11': ['rsa', 'sha256'],
  '1.2.840.113549.1.1.12': ['rsa', 'sha384'],
  '1.2.840.113549.1.1.13': ['rsa', 'sha512'],
  '2.16.840.1.101.3.4.3.14': ['rsa', 'sha3-256'],
  '2.16.840.1.101.3.4.3.15': ['rsa', 'sha3-384'],
  '2.16.840.1.101.3.4.3.16': ['rsa', 'sha3-512'],
  '1.2.840.113549.1.1.10': ['pss', null],
  '1.2.840.10045.2.1': ['ecdsa', null],
  '1.2.840.10045.4.1': ['ecdsa', 'sha1'],
  '1.2.840.10045.4.3.1': ['ecdsa', 'sha224'],
  '1.2.840.10045.4.3.2': ['ecdsa', 'sha256'],
  '1.2.840.10045.4.3.3': ['ecdsa', 'sha384'],
  '1.2.840.10045.4.3.4': ['ecdsa', 'sha512'],
  '2.16.840.1.101.3.4.3.10': ['ecdsa', 'sha3-256'],
  '2.16.840.1.101.3.4.3.11': ['ecdsa', 'sha3-384'],
  '2.16.840.1.101.3.4.3.12': ['ecdsa', 'sha3-512'],
  '1.3.101.112': ['ed25519', null],
  '1.3.101.113': ['ed448', null],
};

export function digestName(oid: string): string | null {
  return DIGESTS[oid] ?? null;
}

/** Why a check could not pass. Codes, so the report and the tests read the same thing. */
export type CmsProblem =
  | 'CMS_UNPARSABLE' | 'NOT_SIGNED_DATA' | 'NO_SIGNER' | 'MULTIPLE_SIGNERS'
  | 'SIGNER_CERT_MISSING' | 'DIGEST_ALGORITHM_UNSUPPORTED' | 'SIGNATURE_ALGORITHM_UNSUPPORTED'
  | 'NO_MESSAGE_DIGEST' | 'DIGEST_MISMATCH' | 'SIGNATURE_INVALID' | 'SIGNING_CERT_ATTR_MISMATCH'
  | 'WEAK_DIGEST' | 'TIMESTAMP_IMPRINT_MISMATCH' | 'TIMESTAMP_INVALID' | 'NOT_A_TIMESTAMP'
  /** The signer's certificate reads and the key in it does not (a curve this node does not know): nothing was verified. */
  | 'KEY_UNREADABLE'
  /** The input is a SignedData, and a signer's record in it or a value the decoder needs does not read. */
  | 'SIGNER_UNREADABLE';

export interface TimestampCheck {
  genTime: string | null;
  /** The imprint in the token equals the hash of what it claims to timestamp. */
  imprintMatches: boolean;
  /** The TSA's signature over the token is intact. */
  signatureValid: boolean;
  /**
   * Why the signature or the imprint could not be checked, where nothing that was checked fails: the
   * token is then neither valid nor invalid. Null when both were checked, and when one of them fails.
   */
  unchecked: 'KEY_UNREADABLE' | 'ALGORITHM_UNSUPPORTED' | 'SIGNER_CERT_MISSING' | null;
  tsaCert: Buffer | null;
  certificates: Buffer[];
  problems: CmsProblem[];
}

export interface CmsCheck {
  /** The content digest equals the signed messageDigest (or, without signed attributes, the signature covers the content). */
  integrity: boolean;
  /** The signature over the signed attributes verifies with the signer certificate's key. */
  signatureValid: boolean;
  signerCert: Buffer | null;
  /** Every certificate the CMS carries, DER. */
  certificates: Buffer[];
  digestAlgorithm: string | null;
  signatureAlgorithm: string | null;
  /** The signing-time signed attribute: the signer's own clock, claimed and not proved. */
  claimedSigningTime: string | null;
  /** ESS signing-certificate(-v2) present and naming the signer certificate. null = absent. */
  signingCertificateBound: boolean | null;
  /** A signature timestamp from the unsigned attributes, when there is one. */
  timestamp: TimestampCheck | null;
  /** Revocation evidence the signer embedded (adbe-revocationInfoArchival, CMS crls): DER blobs. */
  embeddedOcsp: Buffer[];
  embeddedCrls: Buffer[];
  /** For a CMS that encapsulates its content (adbe.pkcs7.sha1, an attached .p7m): those bytes. */
  encapsulated: Buffer | null;
  problems: CmsProblem[];
}

// ── the decoded elements (ber.ts) ──

function children(b: Block | undefined): Block[] {
  return (b?.valueBlock?.value ?? []) as Block[];
}
const raw = (b: Block): Buffer => Buffer.from(b.valueBeforeDecodeView);
const isContext = (b: Block, n: number) => b.idBlock.tagClass === 3 && b.idBlock.tagNumber === n;

/** Tag numbers of the universal types the CMS structure uses. */
const INTEGER = 2, OCTETS = 4, OBJECT_ID = 6, SEQUENCE = 16, SET = 17;
const isUniversal = (b: Block | undefined, n: number) => !!b && b.idBlock.tagClass === 1 && b.idBlock.tagNumber === n;

/**
 * The value of an OCTET STRING. BER also allows it in pieces, each an OCTET STRING of its own and
 * possibly in pieces again (X.690 section 8.7.3): a program that signs a stream writes the content so,
 * and the value is what the pieces hold, without their headers. Null when a piece is anything else.
 */
function octetsOf(b: Block): Buffer | null {
  const chunks: Uint8Array[] = [];
  for (const open = [b]; open.length;) {
    const piece = open.pop()!;
    if (!isUniversal(piece, OCTETS)) return null;
    if (piece.idBlock.isConstructed) for (const inner of children(piece).reverse()) open.push(inner);
    else chunks.push((piece as unknown as asn1js.OctetString).valueBlock.valueHexView);
  }
  const value = Buffer.concat(chunks);
  spendWork(chunks.length + value.length / 1000);
  return value;
}

/** One signer: the fields of its SignerInfo and the exact bytes its signature covers, from one record. */
interface SignerRecord {
  info: SignerInfo;
  /** The signature value. */
  signature: Buffer;
  /** The signed attributes, re-tagged as the SET that was signed; null when the record has none. */
  signedAttrs: Buffer | null;
  /** Those same attributes, read from the same element. */
  signed: Attribute[];
  unsigned: Attribute[];
}

interface ReadSignedData {
  certificates: Buffer[];
  crls: Buffer[];
  /** The content the CMS carries inside it, or null when it is detached. */
  encapsulated: Buffer | null;
  /** In their order; null for a record that does not read. */
  signers: (SignerRecord | null)[];
}

const SIGNED_DATA_OID = Buffer.from('06092a864886f70d010702', 'hex');
/** Where the content of the element at `at` begins: after the tag, and one length byte or the count of the length bytes and those. */
const contentAt = (b: Buffer, at: number): number => at + 2 + (b[at + 1]! > 0x80 ? b[at + 1]! & 0x7f : 0);
/**
 * How far the input begins as a signature, whatever state the rest is in: a ContentInfo that names
 * SignedData, and then also the SignedData itself, with its version.
 */
function beginsAs(cms: Buffer): 'nothing' | 'its-name' | 'signed-data' {
  const name = contentAt(cms, 0);
  if (cms[0] !== 0x30 || !cms.subarray(name, name + SIGNED_DATA_OID.length).equals(SIGNED_DATA_OID)) return 'nothing';
  const explicit = name + SIGNED_DATA_OID.length;
  const sd = contentAt(cms, explicit);
  return cms[explicit] === 0xa0 && cms[sd] === 0x30 && cms[contentAt(cms, sd)] === 0x02 ? 'signed-data' : 'its-name';
}

/** A subject key identifier is a hash, some tens of bytes. */
const MAX_KEY_ID_BYTES = 1_024;

/**
 * What readSignedData takes only the bytes of, by its place under ContentInfo, [0] and SignedData: each
 * certificate and each CRL, and each value of an attribute of a signer.
 */
const standsAloneInCms: StandsAlone = (path) => {
  const eitherContext = (at: number) => path[at] === 0xa0 || path[at] === 0xa1;
  if (path[0] !== 0x30 || path[1] !== 0xa0 || path[2] !== 0x30) return false;
  if (path.length === 5) return eitherContext(3);
  // The signers' SET, a signer, its signed or unsigned attributes, an attribute, its values' SET.
  return path.length === 9 && path[3] === 0x31 && path[4] === 0x30 && eitherContext(5) && path[6] === 0x30 && path[7] === 0x31;
};
/** And adbeRevocation: each list and each answer. */
const standsAloneInAdbe: StandsAlone = (path) => path.length === 4 && path[0] === 0x30 && (path[1] === 0xa0 || path[1] === 0xa1) && path[2] === 0x30;

/** How many signers one CMS may name. They are checked in one block; a document people sign together has some tens. */
const MAX_SIGNERS = 100;

/**
 * What the input is. Null: not a signature, also when it names SignedData and holds none.
 * SIGNER_UNREADABLE: it begins as SignedData and cannot be read as one, so it may not pass for a file
 * without signatures. One that holds more than ber.ts decodes is refused as TOO_COMPLEX.
 */
function readSignedData(cms: Buffer): ReadSignedData | 'NOT_SIGNED_DATA' | 'SIGNER_UNREADABLE' | null {
  const read = readBer(cms, false, standsAloneInCms);
  const unreadable = beginsAs(cms) === 'signed-data' ? 'SIGNER_UNREADABLE' : null;
  if ('fault' in read) return read.fault === 'too-much' && beginsAs(cms) !== 'nothing' ? tooComplex() : unreadable;
  const [type, explicit, ...more] = children(read.root);
  if (!isUniversal(type, OBJECT_ID)) return null;
  if ((type as unknown as asn1js.ObjectIdentifier).valueBlock.toString() !== CMS_OID.signedData) return more.length ? null : 'NOT_SIGNED_DATA';
  return (!more.length && signedDataIn(explicit)) || unreadable;
}

/**
 * SignedData (RFC 5652 section 5.1) from one decoding: version, digest algorithms, content, then [0]
 * certificates and [1] CRLs when present, and the SET of signer records, which is last and only once.
 * Null for any other form: a second list of records or certificates is a second answer to who signed.
 */
function signedDataIn(explicit: Block | undefined): ReadSignedData | null {
  const [sd, ...others] = children(explicit);
  if (!explicit || !isContext(explicit, 0) || !isUniversal(sd, SEQUENCE) || others.length) return null;
  const [version, digests, content, ...rest] = children(sd);
  if (!isUniversal(version, INTEGER) || !isUniversal(digests, SET) || !isUniversal(content, SEQUENCE)) return null;
  const certificates = rest[0] && isContext(rest[0], 0) ? rest.shift() : undefined;
  const crls = rest[0] && isContext(rest[0], 1) ? rest.shift() : undefined;
  if (rest.length !== 1 || !isUniversal(rest[0], SET)) return null;
  if (children(rest[0]).length > MAX_SIGNERS) tooComplex();
  try {
    const [held, ...beside] = children(children(content)[1]);
    let inside: Buffer | null = null;
    if (isUniversal(held, OCTETS)) {
      inside = beside.length ? null : octetsOf(held!);
      if (!inside) return null;
    } else {
      const other = asType(content!, EncapsulatedContentInfo).eContent?.any;
      inside = other ? Buffer.from(other) : null;
    }
    return {
      certificates: children(certificates).filter((c) => isUniversal(c, SEQUENCE)).map(raw),
      crls: children(crls).filter((c) => c.idBlock.tagClass === 1).map(raw),
      encapsulated: inside,
      signers: children(rest[0]).map(signerRecord),
    };
  } catch {
    // eslint-disable-next-line aimeat/no-silent-catch -- null is reported as CMS_UNPARSABLE: bytes from an uploaded file that are not a CMS are the finding, not a lost error
    return null;
  }
}

/** readSignerRecord, and null too for a record whose fields are not what the schema says. The other signers are still read. */
function signerRecord(record: Block): SignerRecord | null {
  try {
    return readSignerRecord(record);
  } catch (err) {
    logger.info('docsign: a signer record of an uploaded signature could not be read', { error: String(err) });
    return null;
  }
}

/**
 * One SignerInfo: version, signer identifier, digest algorithm, [0] signed attributes when present,
 * signature algorithm, signature, [1] unsigned attributes when present. The elements are taken by
 * place, because a signer named by its subject key identifier is tagged [0] too. Null when the record
 * holds anything else.
 */
function readSignerRecord(record: Block): SignerRecord | null {
  const [version, sid, digest, ...rest] = children(record);
  if (!isUniversal(record, SEQUENCE) || !isUniversal(version, INTEGER) || !isUniversal(digest, SEQUENCE)) return null;
  if (!sid || !(isUniversal(sid, SEQUENCE) || (isContext(sid, 0) && sid.valueBeforeDecodeView.length <= MAX_KEY_ID_BYTES))) return null;
  const signed = rest[0] && isContext(rest[0], 0) ? rest.shift() : undefined;
  if (!isUniversal(rest[0], SEQUENCE) || !isUniversal(rest[1], OCTETS)) return null;
  const unsigned = rest[2] && isContext(rest[2], 1) ? rest[2] : undefined;
  const signature = octetsOf(rest[1]!);
  if (rest.length !== (unsigned ? 3 : 2) || !signature) return null;
  // The schema below knows a signature value in one piece only.
  if (rest[1]!.idBlock.isConstructed) {
    const items = children(record);
    items[items.indexOf(rest[1]!)] = new asn1js.OctetString({ valueHex: new Uint8Array(signature) }) as unknown as Block;
  }
  const attributes = (set: Block | undefined) => children(set).map((a) => asType(a, Attribute));
  const signedAttrs = signed ? raw(signed) : null;
  if (signedAttrs) signedAttrs[0] = 0x31; // [0] IMPLICIT → SET OF, which is what was signed
  return { info: asType(record, SignerInfo), signature, signedAttrs, signed: attributes(signed), unsigned: attributes(unsigned) };
}

// ── signature verification ──

/** RSASSA-PSS parameters: hash, and salt length (RFC 4055 defaults: sha1, 20). */
function pssParams(params: ArrayBuffer | null | undefined): { hash: string; salt: number } {
  const out = { hash: 'sha1', salt: 20 };
  if (!params) return out;
  const read = readBer(params);
  if ('fault' in read) return out;
  for (const field of children(read.root)) {
    if (isContext(field, 0)) {
      const oid = (children(field)[0] as unknown as { valueBlock: { value: Block[] } })?.valueBlock?.value?.[0] as unknown as asn1js.ObjectIdentifier;
      const name = oid ? DIGESTS[oid.valueBlock.toString()] : undefined;
      if (name) out.hash = name;
    } else if (isContext(field, 2)) {
      const int = children(field)[0] as unknown as asn1js.Integer;
      if (int) out.salt = int.valueBlock.valueDec;
    }
  }
  return out;
}

/**
 * Verify `signature` over `data` with `cert`'s key, by signature algorithm OID. Also used for OCSP and
 * CRL signatures. `digest` is the hash the signature rests on, which the algorithm may name itself.
 * Never throws for what the certificate or the signature holds: a certificate may read while its key does
 * not, and that is KEY_UNREADABLE, not a signature that fails.
 */
export function verifySignature(
  cert: X509Certificate, sigAlgOid: string, sigAlgParams: ArrayBuffer | null | undefined,
  digestAlgOid: string, data: Buffer, signature: Buffer,
): { ok: boolean; algorithm: string | null; digest?: string; problem?: CmsProblem } {
  const alg = SIG_ALGS[sigAlgOid];
  if (!alg) return { ok: false, algorithm: null, problem: 'SIGNATURE_ALGORITHM_UNSUPPORTED' };
  const [kind, fixedDigest] = alg;
  spendWork(200);
  let key: KeyObject;
  try {
    key = createPublicKey(cert.publicKey.export({ format: 'pem', type: 'spki' }));
  } catch (err) {
    logger.info('docsign: the key in a certificate could not be read', { error: String(err) });
    return { ok: false, algorithm: null, problem: 'KEY_UNREADABLE' };
  }
  spendWork(verifyCost(key) + data.length / 1000);
  try {
    if (kind === 'ed25519' || kind === 'ed448') {
      return { ok: cryptoVerify(null, data, key, signature), algorithm: kind };
    }
    if (kind === 'pss') {
      const p = pssParams(sigAlgParams);
      return {
        ok: cryptoVerify(p.hash, data, { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: p.salt }, signature),
        algorithm: `rsa-pss-${p.hash}`, digest: p.hash,
      };
    }
    const digest = fixedDigest ?? DIGESTS[digestAlgOid];
    if (!digest) return { ok: false, algorithm: null, problem: 'DIGEST_ALGORITHM_UNSUPPORTED' };
    if (kind === 'ecdsa') {
      return { ok: cryptoVerify(digest, data, { key, dsaEncoding: 'der' }, signature), algorithm: `ecdsa-${digest}`, digest };
    }
    if (cryptoVerify(digest, data, { key, padding: constants.RSA_PKCS1_PADDING }, signature)) return { ok: true, algorithm: `rsa-${digest}`, digest };
    spendWork(verifyCost(key));
    return { ok: digestInfoWithoutNull(key, digest, data, signature), algorithm: `rsa-${digest}`, digest };
  } catch {
    return { ok: false, algorithm: kind };
  }
}

const DIGEST_OID_BY_NAME: Record<string, string> = Object.fromEntries(Object.entries(DIGESTS).map(([oid, name]) => [name, oid]));

/**
 * RFC 8017 §9.2 note 1: the DigestInfo's AlgorithmIdentifier parameters may be absent instead of
 * NULL, and some signers (Poland's trusted-profile seal among them) write it that way. node's verify
 * accepts only the NULL form, so the other is checked here: the recovered block must equal, byte
 * for byte, the DER of DigestInfo { algorithm, digest } with no parameters. An exact comparison,
 * never a parse, because lenient DigestInfo parsing is what made the e=3 signature forgeries work.
 */
function digestInfoWithoutNull(key: ReturnType<typeof createPublicKey>, digest: string, data: Buffer, signature: Buffer): boolean {
  const oid = DIGEST_OID_BY_NAME[digest];
  if (!oid) return false;
  let recovered: Buffer;
  // eslint-disable-next-line aimeat/no-silent-catch -- a signature block that does not unpad is a signature that does not verify; false is the answer, not a lost error
  try { recovered = publicDecrypt({ key, padding: constants.RSA_PKCS1_PADDING }, signature); } catch { return false; }
  const hash = createHash(digest).update(data).digest();
  const expected = Buffer.from(new asn1js.Sequence({
    value: [
      new asn1js.Sequence({ value: [new asn1js.ObjectIdentifier({ value: oid })] }),
      new asn1js.OctetString({ valueHex: hash }),
    ],
  }).toBER(false));
  return recovered.equals(expected);
}

/** The signer's certificate: by issuer and serial number, or by subject key identifier. */
function findSignerCert(si: SignerInfo, certs: Buffer[]): Buffer | null {
  const ias = si.sid.issuerAndSerialNumber;
  const ski = si.sid.subjectKeyIdentifier ? Buffer.from(si.sid.subjectKeyIdentifier.buffer).toString('hex') : null;
  for (const der of certs) {
    spendWork(100);
    let x: X509Certificate;
    // eslint-disable-next-line aimeat/no-silent-catch -- the CMS came from an uploaded file; an unreadable certificate in it is not the signer's
    try { x = openCertificate(der); } catch { continue; }
    if (ias) {
      const serial = Buffer.from(ias.serialNumber).toString('hex').replace(/^0+/, '').toLowerCase();
      if (x.serialNumber.toLowerCase().replace(/^0+/, '') === serial) {
        // Same serial from another issuer is possible in principle; compare the issuer's DER too.
        spendWork(500);
        const issuerDer = Buffer.from(AsnConvert.serialize(ias.issuer));
        if (rawIssuer(der).equals(issuerDer)) return der;
      }
    } else if (ski) {
      // eslint-disable-next-line aimeat/no-silent-catch -- as above: an unreadable certificate is not the signer's, and SIGNER_CERT_MISSING reports the outcome
      try { if (readCert(der).subjectKeyId === ski) return der; } catch { /* not a readable certificate */ }
    }
  }
  return null;
}

/** The issuer Name of a certificate, as the DER it was written in. */
function rawIssuer(certDer: Buffer): Buffer {
  const tbs = children(berRoot(certDer))[0];
  const fields = children(tbs);
  // tbsCertificate: [0] version (optional), serialNumber, signature, issuer, …
  const offset = fields[0] && isContext(fields[0], 0) ? 1 : 0;
  return fields[offset + 2] ? raw(fields[offset + 2]!) : Buffer.alloc(0);
}

/** Read the ESS signing-certificate(-v2) attribute and compare its hash with the signer cert. */
function signingCertBinding(attrValue: ArrayBuffer, v2: boolean, signerDer: Buffer): boolean {
  const read = readBer(attrValue);
  if ('fault' in read) return false;
  // SigningCertificateV2 ::= SEQ { certs SEQ OF ESSCertIDv2, policies OPTIONAL }
  // ESSCertIDv2 ::= SEQ { hashAlgorithm AlgId DEFAULT sha256, certHash OCTET, issuerSerial OPTIONAL }
  const first = children(children(children(read.root)[0])[0]);
  let hash = v2 ? 'sha256' : 'sha1';
  let certHash: Buffer | null = null;
  for (const f of first) {
    if (f.idBlock.tagClass === 1 && f.idBlock.tagNumber === 16 && v2 && !certHash) {
      const oid = children(f)[0] as unknown as asn1js.ObjectIdentifier;
      hash = DIGESTS[oid.valueBlock.toString()] ?? hash;
    } else if (f.idBlock.tagClass === 1 && f.idBlock.tagNumber === 4 && !certHash) {
      certHash = Buffer.from((f as unknown as asn1js.OctetString).valueBlock.valueHexView);
    }
  }
  if (!certHash) return false;
  return createHash(hash).update(signerDer).digest().equals(certHash);
}

/** adbe-revocationInfoArchival: SEQ { [0] crls SEQ OF CRL, [1] ocsps SEQ OF OCSPResponse, [2] other }. */
function adbeRevocation(attrValue: ArrayBuffer): { ocsp: Buffer[]; crls: Buffer[] } {
  const out = { ocsp: [] as Buffer[], crls: [] as Buffer[] };
  const read = readBer(attrValue, false, standsAloneInAdbe);
  for (const field of 'fault' in read ? [] : children(read.root)) {
    const list = children(children(field)[0]);
    // One at a time here and below: a list from a file can be longer than a call takes arguments.
    const into = isContext(field, 0) ? out.crls : isContext(field, 1) ? out.ocsp : null;
    if (into) for (const item of list) into.push(raw(item));
  }
  return out;
}

/** `data` hashed once per algorithm, however many signer records state a digest of it. */
type DigestOf = (algorithm: string) => Buffer;
function digester(data: Buffer): DigestOf {
  const done = new Map<string, Buffer>();
  return (algorithm) => {
    const known = done.get(algorithm);
    if (known) return known;
    spendWork(data.length / 1000);
    const made = createHash(algorithm).update(data).digest();
    done.set(algorithm, made);
    return made;
  };
}

const emptyCheck = (problems: CmsProblem[]): CmsCheck => ({
  integrity: false, signatureValid: false, signerCert: null, certificates: [], digestAlgorithm: null,
  signatureAlgorithm: null, claimedSigningTime: null, signingCertificateBound: null, timestamp: null,
  embeddedOcsp: [], embeddedCrls: [], encapsulated: null, problems,
});

/**
 * Verify a SignedData over `content` (the PDF's signed byte ranges, or a detached file), one answer
 * per signer record in the order they stand, never an empty list. When `content` is null the
 * encapsulated content is used. With more than one record each answer carries MULTIPLE_SIGNERS.
 */
export function verifyCmsSigners(cms: Buffer, content: Buffer | null): CmsCheck[] {
  return checkSigners(cms, content, true);
}

/** The first signer record's answer: for a caller that reads a CMS with one signer. */
export function verifyCms(cms: Buffer, content: Buffer | null): CmsCheck {
  return verifyCmsSigners(cms, content)[0]!;
}

function checkSigners(cms: Buffer, content: Buffer | null, withTimestamps: boolean): CmsCheck[] {
  const sd = readSignedData(cms);
  if (!sd) return [emptyCheck(['CMS_UNPARSABLE'])];
  if (typeof sd === 'string') return [emptyCheck([sd])];
  const carried = { certificates: sd.certificates, embeddedCrls: sd.crls, encapsulated: sd.encapsulated };
  if (!sd.signers.length) return [{ ...emptyCheck(['NO_SIGNER']), ...carried }];
  const data = content ?? sd.encapsulated;
  const digestOf = data ? digester(data) : null;
  const areAttributes = areSignedAttributes(data);
  return sd.signers.map((signer) => {
    const several: CmsProblem[] = sd.signers.length > 1 ? ['MULTIPLE_SIGNERS'] : [];
    const unreadable: CmsCheck = { ...emptyCheck([...several, 'SIGNER_UNREADABLE']), ...carried };
    if (!signer) return unreadable;
    const result: CmsCheck = { ...emptyCheck(several), ...carried, embeddedCrls: [...sd.crls] };
    try {
      checkSigner(signer, data, areAttributes, digestOf, withTimestamps, result);
      return result;
    } catch (err) {
      // An attribute of an uploaded file that will not read is the finding, reported as SIGNER_UNREADABLE.
      logger.info('docsign: a signer of an uploaded signature could not be read', { error: String(err) });
      return unreadable;
    }
  });
}

/** contentType and messageDigest, as the content of an OBJECT IDENTIFIER. */
const REQUIRED_ATTRIBUTES = [Buffer.from('2a864886f70d010903', 'hex'), Buffer.from('2a864886f70d010904', 'hex')];

/**
 * Is the content itself a signer's signed attributes: exactly one SET of attributes, a contentType or a
 * messageDigest among them (RFC 5652 section 11 requires both)? A signature over attributes and one
 * directly over content differ in nothing but the record, so a record without its attributes would turn
 * the signer's approval of a document into a signature over the attributes as a document. No signer
 * writes such a document, so a signature directly over one is not taken for theirs.
 *
 * The outer form decides: a SET as long as the content, of SEQUENCEs that begin with an object identifier.
 * What an attribute's values hold is the signer's choice, damaged or not, and is not looked at.
 */
function areSignedAttributes(data: Buffer | null): boolean {
  if (data?.[0] !== 0x31) return false;
  const set = outlineAt(data, 0, data.length);
  if (set?.end !== data.length) return false;
  let found = false;
  let n = 0;
  for (let at = set.from; at < set.to; n++) {
    const attribute = outlineAt(data, at, set.to);
    const type = attribute?.tag === 0x30 ? outlineAt(data, attribute.from, attribute.to) : null;
    if (!attribute || type?.tag !== 0x06) return false;
    found ||= REQUIRED_ATTRIBUTES.some((oid) => type.to - type.from === oid.length && data.compare(oid, 0, oid.length, type.from, type.to) === 0);
    at = attribute.end;
  }
  spendWork(n / 10);
  return found;
}

/** One signer record into `result`. Everything about the signer is read from `signer` alone. `areAttributes`: areSignedAttributes(data). */
function checkSigner(signer: SignerRecord, data: Buffer | null, areAttributes: boolean, digestOf: DigestOf | null, withTimestamps: boolean, result: CmsCheck): void {
  const si = signer.info;
  const digest = DIGESTS[si.digestAlgorithm.algorithm] ?? null;
  result.digestAlgorithm = digest;
  if (!digest) { result.problems.push('DIGEST_ALGORITHM_UNSUPPORTED'); return; }
  if (digest === 'sha1') result.problems.push('WEAK_DIGEST');

  const signerDer = findSignerCert(si, result.certificates);
  result.signerCert = signerDer;
  if (!signerDer) result.problems.push('SIGNER_CERT_MISSING');

  let signedData: Buffer;
  if (signer.signedAttrs) {
    const md = signer.signed.find((a) => a.attrType === CMS_OID.messageDigest);
    if (!md || !md.attrValues[0]) {
      result.problems.push('NO_MESSAGE_DIGEST');
    } else {
      const claimed = Buffer.from((berRoot(md.attrValues[0]) as unknown as asn1js.OctetString).valueBlock.valueHexView);
      if (digestOf) {
        result.integrity = digestOf(digest).equals(claimed);
        if (!result.integrity) result.problems.push('DIGEST_MISMATCH');
      }
    }
    const st = signer.signed.find((a) => a.attrType === CMS_OID.signingTime);
    if (st?.attrValues[0]) {
      const t = berRoot(st.attrValues[0]) as unknown as { toDate?: () => Date };
      // The signer's own clock, and only that: a time that does not read is no time stated.
      if (typeof t.toDate === 'function') result.claimedSigningTime = isoOrNull(t.toDate());
    }
    const scv2 = signer.signed.find((a) => a.attrType === CMS_OID.signingCertificateV2);
    const scv1 = signer.signed.find((a) => a.attrType === CMS_OID.signingCertificate);
    if (signerDer && (scv2 || scv1)) {
      result.signingCertificateBound = signingCertBinding((scv2 ?? scv1)!.attrValues[0]!, !!scv2, signerDer);
      if (!result.signingCertificateBound) result.problems.push('SIGNING_CERT_ATTR_MISMATCH');
    }
    signedData = signer.signedAttrs;
  } else {
    // No signed attributes: the signature is directly over the content, so it decides both answers.
    signedData = data ?? Buffer.alloc(0);
    if (areAttributes) result.problems.push('NO_MESSAGE_DIGEST');
  }

  if (signerDer) {
    const v = verifySignature(openCertificate(signerDer), si.signatureAlgorithm.algorithm,
      si.signatureAlgorithm.parameters, si.digestAlgorithm.algorithm, signedData, signer.signature);
    result.signatureAlgorithm = v.algorithm;
    result.signatureValid = v.ok && (!!signer.signedAttrs || !areAttributes);
    if (v.digest === 'sha1' && digest !== 'sha1') result.problems.push('WEAK_DIGEST');
    if (v.problem) result.problems.push(v.problem);
    else if (!v.ok) result.problems.push('SIGNATURE_INVALID');
    if (!signer.signedAttrs) result.integrity = result.signatureValid && !!data;
  }

  for (const attr of withTimestamps ? signer.unsigned : []) {
    if (attr.attrType === CMS_OID.signatureTimeStamp && attr.attrValues[0] && !result.timestamp) {
      result.timestamp = verifyTimestampToken(Buffer.from(attr.attrValues[0]), signer.signature);
    }
  }
  for (const attr of [...signer.signed, ...signer.unsigned]) {
    if (attr.attrType === CMS_OID.adbeRevocation && attr.attrValues[0]) {
      const rev = adbeRevocation(attr.attrValues[0]);
      for (const o of rev.ocsp) result.embeddedOcsp.push(o);
      for (const c of rev.crls) result.embeddedCrls.push(c);
    }
  }
}

/**
 * An RFC 3161 timestamp token over `imprintedData`: for a signature timestamp the signature value,
 * for a document timestamp the PDF's signed byte ranges. The token holds its authority's signature and
 * no other (section 2.4.2), so one with more signer records does not verify.
 */
export function verifyTimestampToken(token: Buffer, imprintedData: Buffer): TimestampCheck {
  const out: TimestampCheck = { genTime: null, imprintMatches: false, signatureValid: false, unchecked: null, tsaCert: null, certificates: [], problems: [] };
  const signers = checkSigners(token, null, false);
  const cms = signers[0]!;
  out.certificates = cms.certificates;
  out.tsaCert = cms.signerCert;
  out.signatureValid = signers.length === 1 && cms.signatureValid && cms.integrity;
  if (!out.signatureValid) out.problems.push('TIMESTAMP_INVALID');
  const says = (...some: CmsProblem[]): boolean => some.some((p) => cms.problems.includes(p));
  if (signers.length === 1 && !says('DIGEST_MISMATCH', 'NO_MESSAGE_DIGEST')) {
    if (says('KEY_UNREADABLE')) out.unchecked = 'KEY_UNREADABLE';
    else if (says('SIGNATURE_ALGORITHM_UNSUPPORTED', 'DIGEST_ALGORITHM_UNSUPPORTED')) out.unchecked = 'ALGORITHM_UNSUPPORTED';
    else if (says('SIGNER_CERT_MISSING')) out.unchecked = 'SIGNER_CERT_MISSING';
  }
  if (cms.problems.includes('WEAK_DIGEST')) out.problems.push('WEAK_DIGEST');
  if (!cms.encapsulated) { out.problems.push('NOT_A_TIMESTAMP'); out.unchecked = null; return out; }
  try {
    const tst = readAs(cms.encapsulated, TSTInfo);
    out.genTime = tst.genTime.toISOString();
    const alg = DIGESTS[tst.messageImprint.hashAlgorithm.algorithm];
    if (alg === 'sha1' && !out.problems.includes('WEAK_DIGEST')) out.problems.push('WEAK_DIGEST');
    if (alg) {
      spendWork(imprintedData.length / 1000);
      out.imprintMatches = createHash(alg).update(imprintedData).digest()
        .equals(Buffer.from(tst.messageImprint.hashedMessage.buffer));
      if (!out.imprintMatches) out.problems.push('TIMESTAMP_IMPRINT_MISMATCH');
    } else if (out.signatureValid) {
      out.unchecked = 'ALGORITHM_UNSUPPORTED';
    }
  // eslint-disable-next-line aimeat/no-silent-catch -- surfaced as NOT_A_TIMESTAMP in the report: content that is not a TSTInfo is the finding
  } catch {
    out.problems.push('NOT_A_TIMESTAMP');
  }
  if (out.problems.includes('NOT_A_TIMESTAMP') || out.problems.includes('TIMESTAMP_IMPRINT_MISMATCH')) out.unchecked = null;
  return out;
}

/**
 * @file src/services/docsign/internal/x509-info.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a certificate says about its holder and about how to check it: the subject's
 *   names and identifiers, the issuer, the validity period, the key usages, the eIDAS qualified
 *   certificate statements (ETSI EN 319 412-5), and where its issuer and revocation status are
 *   published (AIA, CRL distribution points).
 *
 *   node:crypto's X509Certificate does the cryptography (signature checks, the public key, the
 *   raw bytes). The extensions it does not decode are read with @peculiar/asn1-x509 (MIT).
 * @structure CertInfo · readCert · inForceAt · mayIssue · safeVerify · nameParts · OID
 * @usage const info = readCert(der);
 * @version-history
 *   2026-12-23 — Security review portion 51: mayIssue() and the fields it reads (version, pathLen,
 *     hasKeyUsage; F-376050b7b4), and unreadCritical, the critical extensions this reader does not
 *     know or could not read (F-b0da9f35dd). A certificate is read once per check, and each reading
 *     and verification draws on the check's budget (check-budget.ts, F-da814b2482), at what each kind
 *     of key was measured to cost; one certificate's signature is verified once (isSignedBy). The bytes
 *     are decoded by ber.ts.
 *   v1.0.0 — 2026-10-09 — Initial (wish-virallisen-dokumentin-allekirjoitus-ja-allekirjoituksen-tark).
 */
import { createHash, type X509Certificate, type KeyObject } from 'node:crypto';
import {
  Certificate, Name, AuthorityInfoAccessSyntax, CRLDistributionPoints, KeyUsage, KeyUsageFlags,
  SubjectKeyIdentifier, AuthorityKeyIdentifier, BasicConstraints, CertificatePolicies, ExtendedKeyUsage,
} from '@peculiar/asn1-x509';
import type * as asn1js from 'asn1js';
import { openCertificate, readAs, readBer } from './ber.js';
import { checkMemo, spendWork } from './check-budget.js';

export const OID = {
  qcStatements: '1.3.6.1.5.5.7.1.3',
  qcCompliance: '0.4.0.1862.1.1',
  qcSscd: '0.4.0.1862.1.4',
  qcType: '0.4.0.1862.1.6',
  qcTypeEsign: '0.4.0.1862.1.6.1',
  qcTypeEseal: '0.4.0.1862.1.6.2',
  qcTypeWeb: '0.4.0.1862.1.6.3',
  qcPds: '0.4.0.1862.1.5',
  aia: '1.3.6.1.5.5.7.1.1',
  ocsp: '1.3.6.1.5.5.7.48.1',
  caIssuers: '1.3.6.1.5.5.7.48.2',
  crlDp: '2.5.29.31',
  keyUsage: '2.5.29.15',
  extKeyUsage: '2.5.29.37',
  ski: '2.5.29.14',
  aki: '2.5.29.35',
  basicConstraints: '2.5.29.19',
  certPolicies: '2.5.29.32',
  ocspNoCheck: '1.3.6.1.5.5.7.48.1.5',
  subjectAltName: '2.5.29.17',
  issuerAltName: '2.5.29.18',
  inhibitAnyPolicy: '2.5.29.54',
  ekuOcspSigning: '1.3.6.1.5.5.7.3.9',
  ekuTimeStamping: '1.3.6.1.5.5.7.3.8',
} as const;

const NAME_OIDS: Record<string, string> = {
  '2.5.4.3': 'CN', '2.5.4.4': 'SN', '2.5.4.42': 'G', '2.5.4.5': 'serialNumber', '2.5.4.6': 'C',
  '2.5.4.7': 'L', '2.5.4.8': 'ST', '2.5.4.10': 'O', '2.5.4.11': 'OU', '2.5.4.12': 'T',
  '2.5.4.97': 'organizationIdentifier', '1.2.840.113549.1.9.1': 'E', '2.5.4.46': 'dnQualifier',
  '2.5.4.65': 'pseudonym',
};

export interface NameParts {
  /** The whole name, RFC 4514 style, most significant last as certificates write it. */
  text: string;
  commonName: string | null;
  givenName: string | null;
  surname: string | null;
  organization: string | null;
  /** ETSI EN 319 412-1 semantics identifier for a legal person (e.g. VATFI-12345678, NTRFI-…). */
  organizationIdentifier: string | null;
  /** For a natural person: e.g. PNOFI-…, IDCFI-…, or a vendor's opaque value. */
  serialNumber: string | null;
  country: string | null;
  email: string | null;
}

export interface QcInfo {
  /** QcCompliance: the issuer states this is an EU qualified certificate. */
  compliance: boolean;
  /** QcSSCD: the private key is on a qualified signature/seal creation device. */
  sscd: boolean;
  /** QcType: what it is for. */
  type: 'esign' | 'eseal' | 'web' | null;
  /** Whether a qcStatements extension was present at all. */
  present: boolean;
}

export interface CertInfo {
  der: Buffer;
  x509: X509Certificate;
  subject: NameParts;
  issuer: NameParts;
  serialNumber: string;
  notBefore: string;
  notAfter: string;
  sha256: string;
  selfSigned: boolean;
  isCa: boolean;
  /** X.509 version, 1 to 3. A version 1 certificate has no extensions, so it cannot say it is a CA. */
  version: number;
  /** basicConstraints pathLenConstraint: how many authorities may stand below this one; null when unlimited. */
  pathLen: number | null;
  keyUsage: string[];
  /** A keyUsage extension is present, read or not. */
  hasKeyUsage: boolean;
  /**
   * Critical extensions this reader does not know or could not read, by OID. RFC 5280 section 4.2: a
   * critical extension limits what the certificate may be used for, so one that is not understood
   * leaves the use undecided.
   */
  unreadCritical: string[];
  extKeyUsage: string[];
  qc: QcInfo;
  ocspUrls: string[];
  caIssuerUrls: string[];
  crlUrls: string[];
  subjectKeyId: string | null;
  authorityKeyId: string | null;
  policies: string[];
  ocspNoCheck: boolean;
}

function decodeAttrValue(value: unknown): string {
  // AttributeValue is an ASN.1 ANY; asn1-x509 gives the DER of a DirectoryString or a typed choice.
  const v = value as { toString?: () => string; utf8String?: string; printableString?: string; ia5String?: string; teletexString?: string; bmpString?: string; universalString?: string; anyValue?: ArrayBuffer };
  for (const k of ['utf8String', 'printableString', 'ia5String', 'teletexString', 'bmpString', 'universalString'] as const) {
    if (typeof v?.[k] === 'string') return v[k]!;
  }
  if (v?.anyValue) {
    const read = readBer(v.anyValue);
    const value: unknown = 'fault' in read ? undefined : read.root.valueBlock?.value;
    if (typeof value === 'string') return value;
  }
  return typeof v?.toString === 'function' ? v.toString() : '';
}

export function nameParts(name: Name): NameParts {
  const pairs: [string, string][] = [];
  for (const rdn of name) {
    for (const atv of rdn) {
      pairs.push([NAME_OIDS[atv.type] ?? atv.type, decodeAttrValue(atv.value)]);
    }
  }
  const first = (k: string) => pairs.find(([key]) => key === k)?.[1] ?? null;
  return {
    text: pairs.map(([k, v]) => `${k}=${v}`).join(', '),
    commonName: first('CN'),
    givenName: first('G'),
    surname: first('SN'),
    organization: first('O'),
    organizationIdentifier: first('organizationIdentifier'),
    serialNumber: first('serialNumber'),
    country: first('C'),
    email: first('E'),
  };
}

function readQc(extValue: ArrayBuffer): QcInfo {
  const out: QcInfo = { compliance: false, sscd: false, type: null, present: true };
  const read = readBer(extValue);
  if ('fault' in read) return out;
  const seq = read.root as unknown as asn1js.Sequence;
  for (const statement of seq.valueBlock.value as asn1js.Sequence[]) {
    const items = statement.valueBlock?.value ?? [];
    const id = (items[0] as asn1js.ObjectIdentifier | undefined)?.valueBlock?.toString?.();
    if (id === OID.qcCompliance) out.compliance = true;
    else if (id === OID.qcSscd) out.sscd = true;
    else if (id === OID.qcType) {
      const types = (items[1] as asn1js.Sequence | undefined)?.valueBlock?.value ?? [];
      for (const t of types as asn1js.ObjectIdentifier[]) {
        const tid = t.valueBlock.toString();
        if (tid === OID.qcTypeEsign) out.type = 'esign';
        else if (tid === OID.qcTypeEseal) out.type = 'eseal';
        else if (tid === OID.qcTypeWeb) out.type = 'web';
      }
    }
  }
  return out;
}

const KEY_USAGE_NAMES: [number, string][] = [
  [KeyUsageFlags.digitalSignature, 'digitalSignature'], [KeyUsageFlags.nonRepudiation, 'nonRepudiation'],
  [KeyUsageFlags.keyEncipherment, 'keyEncipherment'], [KeyUsageFlags.dataEncipherment, 'dataEncipherment'],
  [KeyUsageFlags.keyAgreement, 'keyAgreement'], [KeyUsageFlags.keyCertSign, 'keyCertSign'],
  [KeyUsageFlags.cRLSign, 'cRLSign'],
];

/** Read one DER certificate. Throws on bytes that are not a certificate. Read once per certificate within one signature check. */
export function readCert(der: Buffer): CertInfo {
  return checkMemo(`certificate:${createHash('sha256').update(der).digest('hex')}`, () => {
    spendWork(500 + Math.min(der.length, 20_000) * 1.5);
    return parseCert(der);
  });
}

function parseCert(der: Buffer): CertInfo {
  const x509 = openCertificate(der);
  const cert = readAs(der, Certificate);
  const tbs = cert.tbsCertificate;
  const info: CertInfo = {
    der,
    x509,
    subject: nameParts(tbs.subject),
    issuer: nameParts(tbs.issuer),
    serialNumber: x509.serialNumber.toLowerCase(),
    notBefore: new Date(x509.validFrom).toISOString(),
    notAfter: new Date(x509.validTo).toISOString(),
    sha256: createHash('sha256').update(der).digest('hex'),
    selfSigned: false,
    isCa: false,
    version: Number(tbs.version) + 1,
    pathLen: null,
    keyUsage: [],
    hasKeyUsage: false,
    unreadCritical: [],
    extKeyUsage: [],
    qc: { compliance: false, sscd: false, type: null, present: false },
    ocspUrls: [],
    caIssuerUrls: [],
    crlUrls: [],
    subjectKeyId: null,
    authorityKeyId: null,
    policies: [],
    ocspNoCheck: false,
  };
  for (const ext of tbs.extensions ?? []) {
    const value = ext.extnValue.buffer;
    try {
      switch (ext.extnID) {
        case OID.qcStatements: info.qc = readQc(value); break;
        case OID.aia: {
          const aia = readAs(value, AuthorityInfoAccessSyntax);
          for (const ad of aia) {
            const uri = ad.accessLocation.uniformResourceIdentifier;
            if (!uri) continue;
            if (ad.accessMethod === OID.ocsp) info.ocspUrls.push(uri);
            else if (ad.accessMethod === OID.caIssuers) info.caIssuerUrls.push(uri);
          }
          break;
        }
        case OID.crlDp: {
          const dps = readAs(value, CRLDistributionPoints);
          for (const dp of dps) {
            for (const gn of dp.distributionPoint?.fullName ?? []) {
              if (gn.uniformResourceIdentifier) info.crlUrls.push(gn.uniformResourceIdentifier);
            }
          }
          break;
        }
        case OID.keyUsage: {
          info.hasKeyUsage = true;
          const ku = readAs(value, KeyUsage);
          info.keyUsage = KEY_USAGE_NAMES.filter(([flag]) => ku.toNumber() & flag).map(([, n]) => n);
          break;
        }
        case OID.extKeyUsage:
          info.extKeyUsage = [...readAs(value, ExtendedKeyUsage)].map(String);
          break;
        case OID.ski:
          info.subjectKeyId = Buffer.from(readAs(value, SubjectKeyIdentifier).buffer).toString('hex');
          break;
        case OID.aki: {
          const aki = readAs(value, AuthorityKeyIdentifier);
          if (aki.keyIdentifier) info.authorityKeyId = Buffer.from(aki.keyIdentifier.buffer).toString('hex');
          break;
        }
        case OID.basicConstraints: {
          const bc = readAs(value, BasicConstraints);
          info.isCa = bc.cA === true;
          info.pathLen = bc.pathLenConstraint ?? null;
          break;
        }
        case OID.certPolicies:
          info.policies = [...readAs(value, CertificatePolicies)].map((p) => p.policyIdentifier);
          break;
        case OID.ocspNoCheck:
          info.ocspNoCheck = true;
          break;
        // Further names of the holder or the issuer limit nothing, and anyPolicy matters only where a
        // policy is required, which policyConstraints says (and that one is not read).
        case OID.subjectAltName: case OID.issuerAltName: case OID.inhibitAnyPolicy:
          break;
        default:
          if (ext.critical) info.unreadCritical.push(ext.extnID);
          break;
      }
    } catch {
      // A malformed optional extension in an uploaded certificate reads as absent, and a critical one is
      // named in unreadCritical; the signature checks still run. A keyUsage that will not read is a limit
      // on the key whether or not it is marked critical.
      if (ext.critical || ext.extnID === OID.keyUsage) info.unreadCritical.push(ext.extnID);
    }
  }
  info.selfSigned = x509.subject === x509.issuer && safeVerify(x509, x509);
  return info;
}

/** The certificate's validity period holds the time `t`. */
export const inForceAt = (c: CertInfo, t: number): boolean => Date.parse(c.notBefore) <= t && t <= Date.parse(c.notAfter);

/**
 * May this certificate sign others (RFC 5280 section 6.1.4 k and n): it says it is a certification
 * authority, and a keyUsage extension, when there is one, says keyCertSign. OpenSSL's checkIssued
 * compares names and a present keyUsage only, so the holder of an ordinary certificate would pass it.
 * A self-signed version 1 certificate has no place to say it is an authority; it issues only where the
 * operator's bundle or a trusted list names it, which the caller asks before it trusts the chain.
 */
export function mayIssue(c: CertInfo): boolean {
  if (c.version === 1) return c.selfSigned;
  return c.isCa && (!c.hasKeyUsage || c.keyUsage.includes('keyCertSign'));
}

/**
 * What one verification costs per elliptic curve, in check-budget.ts steps (a microsecond each).
 * Measured with node:crypto (2026-12-23): P-256 0.05 ms, the 384-bit curves 0.6 ms, the 512 and
 * 521-bit ones 1.3 ms, sect571r1 2.8 ms. The charges are 1.6 times that and more, for a slower server.
 */
const CURVE_STEPS: Record<string, number> = {
  prime256v1: 100, secp224r1: 600, secp256k1: 600, brainpoolP256r1: 600, brainpoolP256t1: 600,
  secp384r1: 1_000, brainpoolP384r1: 1_200, brainpoolP384t1: 1_200,
  secp521r1: 2_200, brainpoolP512r1: 2_200, brainpoolP512t1: 2_200,
};
/** A curve not in the list, or one the certificate describes by its parameters. */
const OTHER_CURVE_STEPS = 6_000;

/**
 * What one signature verification with `key` costs in check-budget.ts steps. An RSA key's cost grows
 * with the square of its size and with the length of its exponent; the certificate chooses both.
 * Measured: RSA-2048 0.05 ms, RSA-4096 0.13 ms, and with the longest exponent OpenSSL takes 9.4 ms.
 */
export function verifyCost(key: KeyObject): number {
  const d = key.asymmetricKeyDetails;
  const size = d?.modulusLength ?? 2048;
  switch (key.asymmetricKeyType) {
    case 'rsa': case 'rsa-pss': {
      const exponentBits = (d?.publicExponent ?? 65_537n).toString(2).length;
      return 80 * Math.max(1, (size / 2048) ** 2) * Math.max(1, exponentBits / 17);
    }
    case 'ec': return CURVE_STEPS[d?.namedCurve ?? ''] ?? OTHER_CURVE_STEPS;
    case 'dsa': return 2_000 * Math.max(1, (size / 3072) ** 2);
    case 'ed25519': return 100;
    default: return 400;
  }
}

/** Did `issuer` sign `cert`? Verified once per pair in a check: one authority stands above many signatures of a file. */
export function isSignedBy(cert: CertInfo, issuer: CertInfo): boolean {
  return checkMemo(`signed:${cert.sha256}:${issuer.sha256}`, () => safeVerify(cert.x509, issuer.x509));
}

/** Did `issuer` sign `cert`? False on any error rather than a throw. */
export function safeVerify(cert: X509Certificate, issuer: X509Certificate): boolean {
  try {
    const key = issuer.publicKey;
    spendWork(verifyCost(key));
    return cert.verify(key);
  } catch {
    // eslint-disable-next-line aimeat/no-silent-catch -- a key node cannot use cannot have signed the certificate; false is the answer
    return false;
  }
}

/** A short human label for a holder: the person's or the organisation's name. */
export function holderLabel(n: NameParts): string {
  if (n.givenName && n.surname) return `${n.givenName} ${n.surname}`;
  return n.commonName ?? n.organization ?? n.text;
}

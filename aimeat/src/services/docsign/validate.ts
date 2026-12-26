/**
 * @file src/services/docsign/validate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Validates the signatures on a document signed somewhere else: a PDF with PAdES or
 *   adbe.pkcs7 signatures and document timestamps, or a CMS signature file (.p7s next to the
 *   document it signs, or a .p7m that carries it). One report per document, one entry per
 *   signature, each with a verdict in the three ETSI EN 319 102-1 terms:
 *
 *   - valid: intact, made with the key in the certificate, the certificate chains to a trusted
 *     anchor, was in force at signing time and not revoked before it, and nothing but later
 *     signatures or validation data was added to the file after it.
 *   - invalid: a check failed in a way no further information can repair (the bytes changed, the
 *     signature does not verify, the certificate was revoked or expired before the proven signing
 *     time).
 *   - indeterminate: intact, but something needed to call it valid could not be established (the
 *     chain reaches no trusted anchor, revocation could not be checked, content was added later).
 *
 *   Every reason is a code from REASONS, so the app, the MCP tool and a test read the same thing,
 *   and each entry carries an English `summary` an AI can repeat.
 *
 *   THE eIDAS READING (`level`). From the EU trusted list entry of the service that issued the
 *   signer's certificate, at the signing time: `qualified` (a qualified certificate on a
 *   qualified signature or seal creation device: a QES or a qualified seal), `advanced-qc`
 *   (a qualified certificate without the device), `advanced` (a trusted chain, not qualified),
 *   `unknown`. Simplified from ETSI TS 119 615; trust-list.ts says what is left out.
 * @structure Verdict · SignatureReport · ValidationReport · validatePdf · validateCmsFile · REASONS
 * @usage const report = await validatePdf(config, pdfBuffer);
 * @version-history
 *   v1.0.0 — 2026-10-09 — Initial (wish-virallisen-dokumentin-allekirjoitus-ja-allekirjoituksen-tark).
 *   v1.1.0 — 2026-10-10 — A chain that ends at an EU reference wallet test CA: trust source
 *     eudi-test-anchor, reason TEST_TRUST_ANCHOR, level unknown (wish-allekirjoitus-eudi-lompakolla).
 *   v1.2.0 — 2026-10-25 — secaudit2026oct22: a SignedData with no SignerInfo (NO_SIGNER) or a
 *     SignerInfo with no messageDigest (NO_MESSAGE_DIGEST) is invalid, and a check that established
 *     neither integrity nor the signature is never valid by default.
 *   v1.2.1 — 2026-10-25 — secaudit2026oct22: a signature or document timestamp proves the signing
 *     time only when its authority is on a trusted list or chains to an operator anchor.
 *   v1.2.2 — 2026-10-25 — secaudit2026oct22: the proven signing time goes to checkRevocation, which
 *     uses an embedded good OCSP answer only when it was made at or after that time.
 *   2026-10-27 — secaudit2026oct26: one validatePdf or validateCmsFile call runs inside an outbound
 *     budget of docsign.max_fetches requests (online-budget.ts), and a PDF with more than
 *     docsign.max_signatures signature fields is refused as TOO_MANY_SIGNATURES before any is read.
 *   2026-10-31 — secaudit2026oct31w2 round 10: a signature or document timestamp proves a time only
 *     when its signer certificate carries id-kp-timeStamping and was in force at genTime; otherwise
 *     the reason is TIMESTAMP_NOT_TSA and the time is a stated one.
 *   2026-12-23 — Security review portion 51:
 *     - each signer record of a CMS has an entry of its own (F-4cb41b29a6);
 *     - a critical extension the node cannot read, on the signer or an authority below the trust
 *       anchor, leaves the verdict open (F-b0da9f35dd);
 *     - the authorities between the signer and the trust anchor are in force and not revoked, and a
 *       timestamp proves a time only when the same holds for its authority (certificate-path.ts,
 *       timestamp-authority.ts, F-6ff1293737);
 *     - one check has a processing budget for what the file carries (check-budget.ts, F-da814b2482);
 *     - a document timestamp proves the time of a signature only when it covers it (F-85ecdfaf2b), and
 *       stands in for a timestamp of the signature's own that proves nothing;
 *     - without a proven time the trusted service must be granted at the time of the check too
 *       (signer-trust.ts, F-94875b2270);
 *     - a rule of the trusted list this node cannot decide leaves the level unknown (F-206ca0e4f7), and
 *       SHA-1 is named in a timestamp and in adbe.pkcs7.sha1 too (F-9bc6f69cd7, F-8b98b30b7a);
 *     - an update after a signature is ordinary beside a later signature only when that one verifies,
 *       so every signature is verified before any is judged;
 *     - a certificate that cannot be read, or whose key cannot, leaves the verdict open
 *       (SIGNER_CERT_UNREADABLE, TIMESTAMP_CERT_UNREADABLE), a document timestamp that could not be
 *       checked is not called invalid, and a keyUsage that names no signing use is KEY_USAGE;
 *     - a signature file is NOT_A_SIGNATURE only when it does not begin as one: one that does, and whose
 *       signer record does not read, is an invalid signature;
 *     - a timestamp by an authority whose certificate does not read is also TIMESTAMP_UNTRUSTED;
 *     - `test` on every entry says that it hangs from a test authority (coherence item C4);
 *     - the reasons moved to validate-reasons.ts, ValidationInputError to check-budget.ts.
 */
import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import { extractPdfSignatures, PdfExtractError, type PdfSignatureField } from './internal/pdf-extract.js';
import { verifyCmsSigners, verifyTimestampToken, type CmsCheck, type TimestampCheck } from './internal/cms-verify.js';
import type { BuiltChain } from './internal/chain.js';
import type { TrustMatch } from './internal/trust-list.js';
import { judgeSigner, type Level, type Purpose } from './internal/signer-trust.js';
import { checkRevocation, type RevocationResult } from './internal/revocation.js';
import { inForceAt, readCert, holderLabel, OID, type CertInfo } from './internal/x509-info.js';
import { withOnlineBudget } from './internal/online-budget.js';
import { breathe, grantWork, ValidationInputError, withCheckBudget } from './internal/check-budget.js';
import { REASONS, byWeight, type Reason } from './internal/validate-reasons.js';
import { belowAnchor, judgeIssuers, responderTrust } from './internal/certificate-path.js';
import { judgeTsa } from './internal/timestamp-authority.js';

export { REASONS, ValidationInputError, type Reason };

export type Verdict = 'valid' | 'invalid' | 'indeterminate';

export interface PartyName {
  name: string;
  commonName: string | null;
  organization: string | null;
  organizationIdentifier: string | null;
  serialNumber: string | null;
  country: string | null;
  email: string | null;
  subject: string;
}

export interface SignatureReport {
  index: number;
  kind: 'signature' | 'document-timestamp';
  verdict: Verdict;
  /** Why the verdict is what it is: codes from REASONS, worst first. */
  reasons: Reason[];
  /** One English sentence for an AI to repeat. */
  summary: string;
  level: Level;
  /** What the certificate says it is for (QcType), when it says. */
  purpose: Purpose;
  signer: PartyName | null;
  issuer: PartyName | null;
  certificate: { serialNumber: string; notBefore: string; notAfter: string; sha256: string; qcCompliance: boolean; qcSscd: boolean } | null;
  signedAt: { time: string | null; source: 'qualified-timestamp' | 'timestamp' | 'claimed' | null; timestampAuthority: string | null };
  integrity: { contentIntact: boolean; signatureValid: boolean; algorithm: string | null; digestAlgorithm: string | null; signingCertificateBound: boolean | null };
  coverage: { wholeFile: boolean; laterSignatures: number; validationDataAdded: boolean; otherContentAdded: boolean; addedObjectTypes: string[] } | null;
  /**
   * A test with no legal effect, whatever `verdict` and `trust` say: the certificate comes from a test
   * authority of the EU reference wallet. A reader that calls a signature trusted asks this first.
   */
  test: boolean;
  trust: {
    trusted: boolean;
    source: 'eu-trusted-list' | 'operator-anchor' | 'eudi-test-anchor' | null;
    service: { territory: string; provider: string; name: string; type: string; statusAtSigning: string | null; qualifiers: string[] } | null;
    chain: { subject: string; issuer: string; sha256: string }[];
    territoriesChecked: string[];
    errors: string[];
  };
  revocation: RevocationResult;
  pdf: { subFilter: string | null; name: string | null; reason: string | null; location: string | null; claimedTime: string | null } | null;
}

export interface ValidationReport {
  document: { sha256: string; size: number; mediaType: string };
  verdict: Verdict | 'unsigned';
  checkedAt: string;
  online: boolean;
  signatures: SignatureReport[];
  /** What this validation does not do, stated once so nobody reads more into a "valid" than it says. */
  limits: string[];
}

const LIMITS = [
  'Long-term validation data embedded in the PDF (/DSS) is not used; revocation is checked online or from what the signature itself carries.',
  'Changes after a signature are compared with the signed version object by object. Validation data, metadata, a later signature\'s own field and form fields the signed version allows to be filled are ordinary; any other change, or one that cannot be read, is reported as added content, without saying how it looks on the page.',
  'The EU qualification is read from the trusted list in a simplified form of ETSI TS 119 615.',
  'XAdES, JAdES and ASiC containers are not validated.',
];

function party(c: CertInfo | null): PartyName | null {
  if (!c) return null;
  const n = c.subject;
  return {
    name: holderLabel(n), commonName: n.commonName, organization: n.organization,
    organizationIdentifier: n.organizationIdentifier, serialNumber: n.serialNumber, country: n.country,
    email: n.email, subject: n.text,
  };
}

function issuerParty(c: CertInfo | null): PartyName | null {
  if (!c) return null;
  const n = c.issuer;
  return {
    name: holderLabel(n), commonName: n.commonName, organization: n.organization,
    organizationIdentifier: n.organizationIdentifier, serialNumber: n.serialNumber, country: n.country,
    email: n.email, subject: n.text,
  };
}

const RANK: Record<Verdict, number> = { valid: 0, indeterminate: 1, invalid: 2 };

function summarize(r: SignatureReport): string {
  const who = r.signer?.name ?? 'an unknown signer';
  const when = r.signedAt.time ? ` on ${r.signedAt.time.slice(0, 10)}` : '';
  const what = r.kind === 'document-timestamp' ? 'Document timestamp' : `Signature by ${who}${when}`;
  const level = r.level === 'qualified' ? (r.purpose === 'eseal' ? ' (qualified electronic seal)' : ' (qualified electronic signature)')
    : r.level === 'advanced-qc' ? ' (advanced, qualified certificate)' : '';
  const first = r.reasons.find((x) => x !== 'NOT_WHOLE_FILE' && x !== 'REVOKED_AFTER_SIGNING' && x !== 'QUALIFICATION_UNDECIDED' && x !== 'TEST_TRUST_ANCHOR');
  if (r.verdict === 'valid' && r.test) return `${what}: valid as a test. ${REASONS.TEST_TRUST_ANCHOR}`;
  if (r.verdict === 'valid') return `${what}${level}: valid.`;
  return `${what}: ${r.verdict}. ${first ? REASONS[first] : ''}`.trim();
}

/** Trust, revocation and time for one checked CMS. Shared by PDF signatures and .p7s/.p7m files. */
async function assess(
  config: AimeatConfig, cms: CmsCheck, field: PdfSignatureField | null, online: boolean,
  laterDocTimestamp: TimestampCheck | null,
): Promise<SignatureReport> {
  const reasons: Reason[] = [];
  // Widened on purpose: fail() and doubt() change it from closures, which narrowing cannot see.
  let verdict = 'valid' as Verdict;
  const fail = (r: Reason) => { reasons.push(r); verdict = 'invalid'; };
  const doubt = (r: Reason) => { reasons.push(r); if (verdict === 'valid') verdict = 'indeterminate'; };

  if ((['CMS_UNPARSABLE', 'NOT_SIGNED_DATA', 'SIGNER_UNREADABLE'] as const).some((p) => cms.problems.includes(p))) fail('CMS_UNPARSABLE');
  if (cms.problems.includes('NO_SIGNER')) fail('NO_SIGNER');
  if (cms.problems.includes('NO_MESSAGE_DIGEST')) fail('NO_MESSAGE_DIGEST');
  if (cms.problems.includes('DIGEST_MISMATCH')) fail('DIGEST_MISMATCH');
  if (cms.problems.includes('SIGNATURE_INVALID')) fail('SIGNATURE_INVALID');
  if (cms.problems.includes('SIGNING_CERT_ATTR_MISMATCH')) fail('SIGNING_CERT_ATTR_MISMATCH');
  if (cms.problems.includes('SIGNATURE_ALGORITHM_UNSUPPORTED') || cms.problems.includes('DIGEST_ALGORITHM_UNSUPPORTED')) doubt('ALGORITHM_UNSUPPORTED');
  if (cms.problems.includes('SIGNER_CERT_MISSING')) doubt('SIGNER_CERT_MISSING');
  const keyUnread = cms.problems.includes('KEY_UNREADABLE');
  if (keyUnread) doubt('SIGNER_CERT_UNREADABLE');
  if (cms.problems.includes('MULTIPLE_SIGNERS')) reasons.push('MULTIPLE_SIGNERS');
  if (cms.problems.includes('WEAK_DIGEST')) doubt('WEAK_DIGEST');
  // `valid` means intact and made with the key in the certificate. A check that established neither
  // and was not mapped above is a failure, never a pass by default.
  if (verdict === 'valid' && (!cms.integrity || !cms.signatureValid)) fail('SIGNATURE_INVALID');

  // Everything below about trust, force and revocation is asked of a certificate that was read. One that
  // was not leaves the verdict open: its key can verify a signature and it vouches for nobody.
  const signer = cms.signerCert ? safeRead(cms.signerCert) : null;
  if (cms.signerCert && !signer && !keyUnread) doubt('SIGNER_CERT_UNREADABLE');
  if (signer && forbidsSigning(signer)) fail('KEY_USAGE');

  // ── signing time ──
  let timeSource: SignatureReport['signedAt']['source'] = null;
  let signingTime: Date | null = null;
  let tsaName: string | null = null;
  let proven = false;
  const ts = cms.timestamp;
  if (ts) {
    // A token that was not verified gives no time, whatever the cause.
    if (!ts.signatureValid || !ts.imprintMatches) doubt(ts.unchecked === 'KEY_UNREADABLE' ? 'TIMESTAMP_CERT_UNREADABLE' : 'TIMESTAMP_INVALID');
    else if (ts.genTime) {
      signingTime = new Date(ts.genTime);
      timeSource = 'timestamp';
      const tsa = ts.tsaCert ? safeRead(ts.tsaCert) : null;
      tsaName = tsa ? holderLabel(tsa.subject) : null;
      // The time counts as PROVEN only when a trusted authority vouches for it: a TSA on a trusted
      // list, or one that chains to an operator anchor. A token from any other TSA is intact but is
      // a time its maker states, so the rules for a claimed time apply (an expired or revoked
      // certificate is then not excused by it). Offline, only an operator anchor can be checked.
      if (tsa) {
        const j = await judgeTsa(config, ts, tsa, online);
        if (j.qualified) timeSource = 'qualified-timestamp';
        proven = j.proves;
        reasons.push(...j.reasons);
        if (j.test) reasons.push('TIMESTAMP_UNTRUSTED');
      } else {
        // The token verifies and nobody can be said to vouch for it.
        reasons.push('TIMESTAMP_CERT_UNREADABLE', 'TIMESTAMP_UNTRUSTED');
      }
    }
  }
  // A document timestamp over the signature proves it existed by then: an upper bound. It also stands
  // in for a timestamp of the signature's own that proves nothing, where it helps: a certificate that
  // ended between the two leaves the answer as open as it was.
  const stated = signingTime?.getTime() ?? null;
  if (!proven && laterDocTimestamp?.genTime) {
    const by = new Date(laterDocTimestamp.genTime);
    if (stated === null || (signer && inForceAt(signer, by.getTime()))) {
      signingTime = by;
      timeSource = 'timestamp';
      tsaName = null;
      proven = true;
    }
  }
  if (!signingTime) {
    const claimed = cms.claimedSigningTime ?? field?.claimedSigningTime ?? null;
    if (claimed) { signingTime = new Date(claimed); timeSource = 'claimed'; }
  }
  const at = signingTime ?? new Date();

  // ── certificate in force ──
  if (signer) {
    if (Date.parse(signer.notBefore) > at.getTime()) fail('CERT_NOT_YET_VALID');
    if (Date.parse(signer.notAfter) < at.getTime()) fail('CERT_EXPIRED_AT_SIGNING');
    else if (Date.parse(signer.notAfter) < Date.now() && !proven) doubt('CERT_EXPIRED_NO_PROOF');
  }

  // ── chain and trust ──
  const trust = signer ? await judgeSigner(config, signer, [...cms.certificates, ...(ts?.certificates ?? [])], { at, proven, online }) : null;
  if (trust?.source === 'eudi-test-anchor') reasons.push('TEST_TRUST_ANCHOR');
  if (trust?.undecided) reasons.push('QUALIFICATION_UNDECIDED');
  if (trust && !online) doubt('ONLINE_CHECKS_OFF');
  else if (trust?.doubt) doubt(trust.doubt);
  if (trust && belowAnchor(trust.chain, trust.granted).some((c) => c.unreadCritical.length)) doubt('CERT_LIMIT_NOT_READ');

  // ── revocation, and the authorities below the anchor ──
  let revocation: RevocationResult = { status: 'unchecked', source: null, revokedAt: null, producedAt: null, notes: [] };
  if (signer && trust) {
    const issuer = trust.chain.certs[1] ?? null;
    const trustResponder = responderTrust(config, trust.granted, online);
    (await judgeIssuers(trust.chain, trust.granted, { at, proven, online, embeddedOcsp: cms.embeddedOcsp, trustResponder })).forEach(doubt);
    revocation = await checkRevocation(signer, issuer, { embeddedOcsp: cms.embeddedOcsp, online, trustResponder, provenTime: proven ? at : null });
    if (revocation.status === 'revoked') {
      const revokedAt = revocation.revokedAt ? Date.parse(revocation.revokedAt) : 0;
      if (proven && revokedAt > at.getTime()) reasons.push('REVOKED_AFTER_SIGNING');
      else if (proven && stated !== null && stated < revokedAt) doubt('REVOKED_NO_PROOF_OF_TIME');
      else if (proven || revokedAt <= at.getTime()) fail(proven ? 'REVOKED_BEFORE_SIGNING' : 'REVOKED_NO_PROOF_OF_TIME');
      else doubt('REVOKED_NO_PROOF_OF_TIME');
    } else if (revocation.status !== 'good' && online) {
      doubt('REVOCATION_UNKNOWN');
    }
  }

  // ── what was added after ──
  if (field?.appended) {
    if (field.appended.otherChanges) doubt('CONTENT_ADDED_AFTER_SIGNING');
    else reasons.push('NOT_WHOLE_FILE');
  }

  reasons.sort(byWeight);
  const report: SignatureReport = {
    index: field?.index ?? 0,
    kind: 'signature',
    verdict,
    reasons,
    summary: '',
    level: verdict === 'invalid' ? 'unknown' : trust?.level ?? 'unknown',
    purpose: trust?.purpose ?? null,
    signer: party(signer),
    issuer: issuerParty(signer),
    certificate: signer ? {
      serialNumber: signer.serialNumber, notBefore: signer.notBefore, notAfter: signer.notAfter, sha256: signer.sha256,
      qcCompliance: signer.qc.compliance, qcSscd: signer.qc.sscd,
    } : null,
    signedAt: { time: signingTime?.toISOString() ?? null, source: timeSource, timestampAuthority: tsaName },
    integrity: {
      contentIntact: cms.integrity, signatureValid: cms.signatureValid, algorithm: cms.signatureAlgorithm,
      digestAlgorithm: cms.digestAlgorithm, signingCertificateBound: cms.signingCertificateBound,
    },
    coverage: field ? {
      wholeFile: field.coversWholeFile,
      laterSignatures: field.appended?.laterSignatures ?? 0,
      validationDataAdded: field.appended?.validationData ?? false,
      otherContentAdded: field.appended?.otherChanges ?? false,
      addedObjectTypes: field.appended?.types ?? [],
    } : null,
    test: trust?.source === 'eudi-test-anchor',
    trust: {
      trusted: !!trust?.source,
      source: trust?.source ?? null,
      service: serviceOf(trust?.match ?? null, trust?.qualifiers ?? []),
      chain: chainOf(trust?.chain ?? null),
      territoriesChecked: trust?.territories ?? [],
      errors: trust?.errors ?? [],
    },
    revocation,
    pdf: field ? {
      subFilter: field.subFilter, name: field.name, reason: field.reason, location: field.location, claimedTime: field.claimedSigningTime,
    } : null,
  };
  report.summary = summarize(report);
  return report;
}

const serviceOf = (match: TrustMatch | null, qualifiers: string[]): SignatureReport['trust']['service'] => (match ? {
  territory: match.service.territory, provider: match.service.tspName, name: match.service.serviceName,
  type: match.service.type, statusAtSigning: match.periodAt?.statusName ?? null, qualifiers,
} : null);

const chainOf = (chain: BuiltChain | null): SignatureReport['trust']['chain'] =>
  (chain?.certs ?? []).map((c) => ({ subject: c.subject.text, issuer: c.issuer.text, sha256: c.sha256 }));

/** A keyUsage extension that was read and allows no signature over a document. */
const forbidsSigning = (c: CertInfo): boolean => c.hasKeyUsage && !c.unreadCritical.includes(OID.keyUsage)
  && !c.keyUsage.includes('digitalSignature') && !c.keyUsage.includes('nonRepudiation');

function safeRead(der: Buffer): CertInfo | null {
  // eslint-disable-next-line aimeat/no-silent-catch -- the callers report an unreadable certificate as SIGNER_CERT_UNREADABLE or TIMESTAMP_CERT_UNREADABLE
  try { return readCert(der); } catch { return null; }
}

async function assessDocTimestamp(config: AimeatConfig, field: PdfSignatureField, ts: TimestampCheck, online: boolean): Promise<{ report: SignatureReport; proves: boolean }> {
  const reasons: Reason[] = [];
  let verdict: Verdict = 'valid';
  if (ts.unchecked) {
    // Nothing that was checked fails, and the rest could not be: the answer stays open.
    reasons.push(ts.unchecked === 'KEY_UNREADABLE' ? 'TIMESTAMP_CERT_UNREADABLE' : ts.unchecked);
    verdict = 'indeterminate';
  } else if (!ts.signatureValid || !ts.imprintMatches) { reasons.push(ts.imprintMatches ? 'TIMESTAMP_INVALID' : 'DIGEST_MISMATCH'); verdict = 'invalid'; }
  const tsa = ts.tsaCert ? safeRead(ts.tsaCert) : null;
  const judged = tsa && verdict === 'valid' ? await judgeTsa(config, ts, tsa, online) : null;
  const chain = judged?.chain ?? null;
  const match = judged?.match ?? null;
  if (judged) {
    reasons.push(...judged.reasons);
    if (!online && chain) reasons.push('ONLINE_CHECKS_OFF');
    if (reasons.length) verdict = 'indeterminate';
    if (judged.test) reasons.push('TEST_TRUST_ANCHOR');
  } else if (verdict === 'valid') {
    reasons.push('TIMESTAMP_CERT_UNREADABLE');
    verdict = 'indeterminate';
  }
  if (field.appended?.otherChanges) { reasons.push('CONTENT_ADDED_AFTER_SIGNING'); if (verdict === 'valid') verdict = 'indeterminate'; }
  const report: SignatureReport = {
    index: field.index, kind: 'document-timestamp', verdict, reasons, summary: '',
    level: match?.service.type === 'TSA/QTST' && match.positiveAt ? 'qualified' : 'unknown', purpose: null,
    signer: party(tsa), issuer: issuerParty(tsa),
    certificate: tsa ? { serialNumber: tsa.serialNumber, notBefore: tsa.notBefore, notAfter: tsa.notAfter, sha256: tsa.sha256, qcCompliance: tsa.qc.compliance, qcSscd: tsa.qc.sscd } : null,
    signedAt: { time: ts.genTime, source: match?.service.type === 'TSA/QTST' ? 'qualified-timestamp' : 'timestamp', timestampAuthority: tsa ? holderLabel(tsa.subject) : null },
    integrity: { contentIntact: ts.imprintMatches, signatureValid: ts.signatureValid, algorithm: null, digestAlgorithm: null, signingCertificateBound: null },
    coverage: {
      wholeFile: field.coversWholeFile, laterSignatures: field.appended?.laterSignatures ?? 0,
      validationDataAdded: field.appended?.validationData ?? false, otherContentAdded: field.appended?.otherChanges ?? false,
      addedObjectTypes: field.appended?.types ?? [],
    },
    test: judged?.test ?? false,
    trust: {
      trusted: judged?.trusted ?? false,
      source: match?.positiveAt ? 'eu-trusted-list' : judged?.test ? 'eudi-test-anchor' : chain?.operatorAnchor ? 'operator-anchor' : null,
      service: serviceOf(match, []),
      chain: chainOf(chain),
      territoriesChecked: [], errors: [],
    },
    revocation: judged?.revocation ?? { status: 'unchecked', source: null, revokedAt: null, producedAt: null, notes: [] },
    pdf: { subFilter: field.subFilter, name: null, reason: null, location: null, claimedTime: null },
  };
  report.summary = summarize(report);
  return { report, proves: judged?.proves ?? false };
}

function overall(signatures: SignatureReport[]): ValidationReport['verdict'] {
  if (!signatures.length) return 'unsigned';
  return signatures.reduce<Verdict>((acc, s) => (RANK[s.verdict] > RANK[acc] ? s.verdict : acc), 'valid');
}

function documentOf(buf: Buffer, mediaType: string): ValidationReport['document'] {
  return { sha256: createHash('sha256').update(buf).digest('hex'), size: buf.length, mediaType };
}

/**
 * Every signature in a PDF. One call makes at most docsign.max_fetches outbound requests to the
 * addresses its certificates name, and refuses a file with more than docsign.max_signatures fields
 * (TOO_MANY_SIGNATURES); 0 is no limit for either (secaudit2026oct26). A file whose certificates,
 * signers or revocation answers cost more than check-budget.ts allows is refused as TOO_COMPLEX.
 */
export function validatePdf(config: AimeatConfig, pdf: Buffer, opts: { online?: boolean } = {}): Promise<ValidationReport> {
  return withOnlineBudget(config.docsignMaxFetches ?? 0, () => withCheckBudget(() => validatePdfWithinBudget(config, pdf, opts)));
}

/**
 * What one signature's own checks may cost. The heaviest ordinary one measured, P-521 keys throughout,
 * with an authority, a delegated OCSP responder and a timestamp service that no other signature
 * shares, takes 53 000 steps; behind a shared authority P-256 takes 22 000 and P-384 29 000.
 */
const SIGNATURE_STEPS = 60_000;
/** A signature adds no more than this for each byte of its CMS, so a file of tiny ones adds little where docsign.max_signatures is 0. */
const STEPS_PER_CMS_BYTE = 20;

/**
 * What the signatures add to the budget: their own checks, and the document hashed twice for each (its
 * digest and its timestamp's). The budget so follows docsign.max_signatures when an operator raises it.
 */
const grantSignatures = (cmsBytes: number[], documentBytes: number): void =>
  grantWork(cmsBytes.reduce((sum, bytes) => sum + Math.min(SIGNATURE_STEPS, bytes * STEPS_PER_CMS_BYTE) + documentBytes / 500, 0));

/**
 * Do the bytes `ranges` names hold the whole value of a signature (the gap its own /ByteRange leaves)?
 * A timestamp says when the bytes under it existed, wherever its dictionary stands in the file.
 */
function coversSignature([a, b, c, d]: PdfSignatureField['byteRange'], [sa, sb, sc]: PdfSignatureField['byteRange']): boolean {
  const from = sa + sb;
  return (a <= from && sc <= a + b) || (c <= from && sc <= c + d);
}

/** The field's own signature: what each signer record says, or the document timestamp's token. */
type Checked = { checks: CmsCheck[] } | { ts: TimestampCheck };

function checkField(f: PdfSignatureField): Checked {
  if (f.isDocTimestamp) return { ts: verifyTimestampToken(f.cms, f.signedBytes) };
  // adbe.pkcs7.sha1 signs a SHA-1 of the byte ranges carried as the encapsulated content, so SHA-1 is
  // what binds the document whatever digest the CMS states.
  const overSha1 = f.subFilter === 'adbe.pkcs7.sha1';
  const checks = verifyCmsSigners(f.cms, overSha1 ? null : f.signedBytes);
  if (!overSha1 || !checks[0]!.encapsulated) return { checks };
  const same = createHash('sha1').update(f.signedBytes).digest().equals(checks[0]!.encapsulated);
  return { checks: checks.map((c) => ({
    ...c, integrity: same && c.integrity, problems: [...c.problems, 'WEAK_DIGEST' as const, ...(same ? [] : ['DIGEST_MISMATCH' as const])],
  })) };
}

const verified = (c: Checked): boolean =>
  ('ts' in c ? c.ts.signatureValid && c.ts.imprintMatches : c.checks.some((s) => s.integrity && s.signatureValid));

const endOf = (r: PdfSignatureField['byteRange']): number => r[2] + r[3];

/**
 * The field, with an update after it that no verified signature explains counted as changed content. An
 * update is ordinary beside a later signature because that signature was made on it, so one that does
 * not verify, or covers nothing past this field's own bytes, explains nothing.
 */
function withUnexplained(f: PdfSignatureField, verifiedRanges: Set<string>): PdfSignatureField {
  if (!f.appended?.laterByteRanges.length) return f;
  const explained = f.appended.laterByteRanges.some((r) => endOf(r) > endOf(f.byteRange) && verifiedRanges.has(r.join()));
  return explained ? f : { ...f, appended: { ...f.appended, otherChanges: true } };
}

async function validatePdfWithinBudget(config: AimeatConfig, pdf: Buffer, opts: { online?: boolean }): Promise<ValidationReport> {
  const online = config.docsignOnlineChecks && opts.online !== false;
  let fields: PdfSignatureField[];
  try {
    fields = extractPdfSignatures(pdf, { maxFields: config.docsignMaxSignatures ?? 0 });
  } catch (err) {
    if (err instanceof PdfExtractError) throw new ValidationInputError(err.code, err.message);
    throw err;
  }
  grantSignatures(fields.filter((f) => f.cms.length).map((f) => f.cms.length), pdf.length);
  // Every signature is verified before any is judged: whether an update after one of them is ordinary
  // depends on the later ones.
  const checked: { field: PdfSignatureField; own: Checked }[] = [];
  for (const field of fields.filter((f) => f.cms.length)) { await breathe(); checked.push({ field, own: checkField(field) }); }
  const verifiedRanges = new Set(checked.filter((c) => verified(c.own)).map((c) => c.field.byteRange.join()));
  const signatures: SignatureReport[] = [];
  // Document timestamps first, so a signature can use a later one as proof of its time.
  const docTs: { ranges: PdfSignatureField['byteRange']; ts: TimestampCheck }[] = [];
  for (const { field: f, own } of checked) {
    if (!('ts' in own)) continue;
    const { report, proves } = await assessDocTimestamp(config, withUnexplained(f, verifiedRanges), own.ts, online);
    // Only a document timestamp whose own authority is trusted and not revoked proves when an
    // earlier signature existed; any other is a time its maker states.
    if (proves) docTs.push({ ranges: f.byteRange, ts: own.ts });
    signatures.push(report);
  }
  for (const f of fields.filter((x) => !x.cms.length)) {
    const r: SignatureReport = {
      index: f.index, kind: 'signature', verdict: 'invalid', reasons: ['BYTE_RANGE_MALFORMED'], summary: '', level: 'unknown', purpose: null,
      signer: null, issuer: null, certificate: null, signedAt: { time: null, source: null, timestampAuthority: null },
      integrity: { contentIntact: false, signatureValid: false, algorithm: null, digestAlgorithm: null, signingCertificateBound: null },
      coverage: null, test: false,
      trust: { trusted: false, source: null, service: null, chain: [], territoriesChecked: [], errors: [] },
      revocation: { status: 'unchecked', source: null, revokedAt: null, producedAt: null, notes: [] },
      pdf: { subFilter: f.subFilter, name: f.name, reason: f.reason, location: f.location, claimedTime: f.claimedSigningTime },
    };
    r.summary = summarize(r);
    signatures.push(r);
  }
  for (const { field: f, own } of checked) {
    if ('ts' in own) continue;
    const later = docTs.filter((t) => coversSignature(t.ranges, f.byteRange)).map((t) => t.ts)
      .sort((a, b) => Date.parse(a.genTime ?? '') - Date.parse(b.genTime ?? ''))[0] ?? null;
    // One entry per signer record, each with the field's own index.
    const judged = withUnexplained(f, verifiedRanges);
    for (const cms of own.checks) { await breathe(); signatures.push(await assess(config, cms, judged, online, later)); }
  }
  signatures.sort((a, b) => a.index - b.index);
  return { document: documentOf(pdf, 'application/pdf'), verdict: overall(signatures), checkedAt: new Date().toISOString(), online, signatures, limits: LIMITS };
}

/**
 * A CMS signature file: detached (.p7s) with the document it signs, or attached (.p7m) carrying
 * the document inside it. The report's document is the signed content in both cases.
 */
export function validateCmsFile(
  config: AimeatConfig, signature: Buffer, content: Buffer | null, opts: { online?: boolean } = {},
): Promise<ValidationReport> {
  return withOnlineBudget(config.docsignMaxFetches ?? 0, () => withCheckBudget(() => validateCmsFileWithinBudget(config, signature, content, opts)));
}

async function validateCmsFileWithinBudget(
  config: AimeatConfig, signature: Buffer, content: Buffer | null, opts: { online?: boolean },
): Promise<ValidationReport> {
  const online = config.docsignOnlineChecks && opts.online !== false;
  grantSignatures([signature.length], content?.length ?? signature.length);
  const checks = verifyCmsSigners(signature, content);
  // Each further signer adds its checks as a signature of a PDF does, up to the number a PDF may have.
  const signers = Math.min(checks.length, config.docsignMaxSignatures || checks.length);
  grantSignatures(Array<number>(signers - 1).fill(signature.length / checks.length), 0);
  if (checks.length === 1 && checks[0]!.problems.includes('CMS_UNPARSABLE')) throw new ValidationInputError('NOT_A_SIGNATURE', 'The signature file is not a CMS/PKCS#7 signature.');
  // A SignedData that did not decode does not say whether it carries a document; the report is of the file itself.
  const undecoded = !checks[0]!.encapsulated && checks[0]!.problems.includes('SIGNER_UNREADABLE') && !checks[0]!.certificates.length;
  const signed = content ?? checks[0]!.encapsulated ?? (undecoded ? signature : null);
  if (!signed) throw new ValidationInputError('DOCUMENT_REQUIRED', 'This is a detached signature: send the document it signs as well.');
  // One entry per signer record: a .p7m several people signed is as good as each of their signatures.
  const signatures: SignatureReport[] = [];
  for (const cms of checks) { await breathe(); signatures.push({ ...await assess(config, cms, null, online, null), index: signatures.length }); }
  return {
    document: documentOf(signed, 'application/octet-stream'), verdict: overall(signatures), checkedAt: new Date().toISOString(),
    online, signatures, limits: LIMITS,
  };
}

/**
 * @file src/services/docsign/internal/revocation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Was a certificate revoked, and when? Answered from, in order: an OCSP response the
 *   signer embedded in the signature, the issuer's OCSP responder (RFC 6960), the issuer's CRL
 *   (RFC 5280). Every answer is signature-checked: an OCSP response by the issuer or by a responder
 *   certificate the issuer signed for OCSP signing, a CRL by the issuer.
 *
 *   An answer counts as "good" only when it is about this certificate of this issuer, whatever hash
 *   its CertID uses, and is current (revocation-answer.ts).
 *
 *   Network calls go through safeFetch with a timeout and a size cap, because the addresses come
 *   from a certificate inside a file somebody uploaded. CRLs are kept in this process until their
 *   nextUpdate (an hour at most), because one CA's CRL answers for every certificate it issued; the
 *   lists kept are bounded by their size together. Reading one is crl.ts's.
 * @structure RevocationResult · checkRevocation · _setRevocationFetcher (test seam)
 * @usage const r = await checkRevocation(cert, issuer, { embeddedOcsp, online: true });
 * @version-history
 *   2026-12-23 — Security review portion 51. A revoked answer carries the reason the CA gave (`reason`),
 *     which decides whether a revoked timestamp authority still proves an earlier time (F-6ff1293737).
 *     A fetched "good" that is past its nextUpdate is no answer, a CertID is compared in its own hash,
 *     and a delegated responder's certificate must be in force (F-59641540b8). CRL reading moved to
 *     crl.ts and the CRL cache is bounded in bytes (F-be45cec609). One check keeps the bytes only of
 *     lists that gave an answer, up to a bound of its own (askList). An OCSP response that cannot be read
 *     is no answer and the check goes on (readOcsp); one that says revoked with a date that is none says revoked.
 *   2026-10-31 — secaudit2026oct31w2 round 10: an embedded good answer that does not cover a proven
 *     signing time gives status unknown when no fresh answer can be had (offline, responder down,
 *     budget spent), never good; the embedded answer stays as the source and in the notes.
 *   2026-10-27 — An OCSP request and a CRL download each take one from the check's outbound budget
 *     (online-budget.ts); when it is spent the note says so and the status stays unknown (secaudit2026oct26).
 *   v1.0.0 — 2026-10-09 — Initial (wish-virallisen-dokumentin-allekirjoitus-ja-allekirjoituksen-tark).
 *   v1.1.0 — 2026-10-25 — secaudit2026oct22: an embedded good OCSP answer stands in for a fresh one
 *     only when it was made at or after a proven signing time (opts.provenTime); otherwise the
 *     responder is asked and the embedded answer is the fallback. An embedded "revoked" is used as is.
 */
import { createHash } from 'node:crypto';
import { AsnConvert, OctetString } from '@peculiar/asn1-schema';
import { AlgorithmIdentifier, Certificate } from '@peculiar/asn1-x509';
import { OCSPRequest, TBSRequest, Request, CertID, OCSPResponse, BasicOCSPResponse, OCSPResponseStatus } from '@peculiar/asn1-ocsp';
import { safeFetch } from '../../../utils/url-validator.js';
import { readBodyCapped } from '../../../utils/read-capped.js';
import { asType, berRoot, readAs } from './ber.js';
import { digestName, verifySignature } from './cms-verify.js';
import { inForceAt, isSignedBy, readCert, OID, type CertInfo } from './x509-info.js';
import { BUDGET_SPENT_NOTE, takeOnlineFetch } from './online-budget.js';
import { breathe, checkMemo, spendWork } from './check-budget.js';
import { readCrl, type CrlAnswer } from './crl.js';
import { certNames, isoOrNull, normSerial, reasonOf, staleness, type RevocationResult } from './revocation-answer.js';
import { logger } from '../../../utils/logger.js';

export type { RevocationResult } from './revocation-answer.js';

const FETCH_TIMEOUT_MS = 15_000;
const MAX_OCSP_BYTES = 256 * 1024;
const MAX_CRL_BYTES = 24 * 1024 * 1024;
/** The lists kept, together: a few of the largest, or many ordinary ones. */
const CRL_CACHE_BYTES = 64 * 1024 * 1024;
/** The lists one check holds beside those: one of the largest, or many ordinary ones. */
const CRL_CHECK_BYTES = 32 * 1024 * 1024;
const CRL_KEPT_MS = 3600_000;
const ID_PKIX_OCSP_BASIC = '1.3.6.1.5.5.7.48.1.1';
const SHA1 = '1.3.14.3.2.26';

type Fetch = (url: string, init?: { body?: Buffer; contentType?: string; max: number }) => Promise<Buffer>;
let fetchBytes: Fetch = async (url, init) => {
  const res = await safeFetch(url, {
    method: init?.body ? 'POST' : 'GET',
    headers: init?.contentType ? { 'Content-Type': init.contentType } : undefined,
    body: init?.body ? new Uint8Array(init.body) : undefined,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = await readBodyCapped(res, init?.max ?? MAX_OCSP_BYTES);
  if (!buf) throw new Error('response too large');
  return buf;
};

/** TEST SEAM: replace the network fetch. Never called by the server. */
export function _setRevocationFetcher(f: Fetch | null): void {
  if (f) fetchBytes = f;
  crlCache.clear();
}

// process-local: a CRL is the CA's public file; another process fetches its own copy.
const crlCache = new Map<string, { until: number; crl: Buffer }>();

/** Put `list` last in `kept`, and drop the oldest ones above `most` bytes together. */
function keepList<T extends { crl: Buffer }>(kept: Map<string, T>, url: string, list: T, most: number): void {
  kept.delete(url);
  kept.set(url, list);
  let bytes = [...kept.values()].reduce((sum, c) => sum + c.crl.length, 0);
  for (const [oldest, c] of kept) {
    if (bytes <= most) break;
    kept.delete(oldest);
    bytes -= c.crl.length;
  }
}

/**
 * What one check remembers of the lists it fetched. The file names the addresses, so the bytes are kept
 * only of a list that gave an answer, and only up to CRL_CHECK_BYTES; of the others the note is kept,
 * and the same question is not asked again.
 */
interface CheckLists { answered: Map<string, { crl: Buffer }>; silent: Map<string, CrlAnswer> }
const listsOfCheck = (): CheckLists => checkMemo('crl-lists', () => ({ answered: new Map(), silent: new Map() }));

/** What the list at `url` says of `cert`; a string when the check's outbound requests are used up. */
async function askList(url: string, cert: CertInfo, issuer: CertInfo): Promise<CrlAnswer | string> {
  const lists = listsOfCheck();
  const question = `${cert.sha256} ${issuer.sha256} ${url}`;
  const before = lists.silent.get(question);
  if (before) return before;
  const cached = crlCache.get(url);
  // A list that states no nextUpdate is not kept for later checks, and is fetched once in this one.
  let crl = cached && cached.until > Date.now() ? cached.crl : lists.answered.get(url)?.crl;
  const known = !!crl;
  if (!crl) {
    if (!takeOnlineFetch()) return BUDGET_SPENT_NOTE;
    crl = await fetchBytes(url, { max: MAX_CRL_BYTES });
  }
  const answer = await readCrl(crl, cert, issuer);
  if (!answer.result) lists.silent.set(question, answer);
  else if (!known) {
    const until = Math.min(answer.nextUpdate?.getTime() ?? 0, Date.now() + CRL_KEPT_MS);
    if (until > Date.now()) keepList(crlCache, url, { until, crl }, CRL_CACHE_BYTES);
    else keepList(lists.answered, url, { crl }, CRL_CHECK_BYTES);
  }
  return answer;
}

const hashed = (name: string, b: Buffer): Buffer => createHash(name).update(b).digest();

/**
 * Is a CertID this certificate's: its serial number, and its issuer by name and key. RFC 6960 lets the
 * responder choose the hash, so the comparison uses the CertID's own; a serial number alone is
 * shared by certificates of other issuers. The issuer's name has one encoding in the issuer's
 * certificate and may have another in this one.
 */
function isAbout(id: CertID, cert: CertInfo, issuer: CertInfo): boolean {
  if (!normSerial(id.serialNumber).equals(certNames(cert).serial)) return false;
  const hash = digestName(id.hashAlgorithm.algorithm);
  if (!hash) return false;
  const { subject, keyBits } = certNames(issuer);
  const name = Buffer.from(id.issuerNameHash.buffer);
  return hashed(hash, keyBits).equals(Buffer.from(id.issuerKeyHash.buffer))
    && [subject, certNames(cert).issuer].some((n) => hashed(hash, n).equals(name));
}

/**
 * A responder certificate the issuer did not sign may still be trusted: some providers run one
 * OCSP responder under a separate CA and list it on their trusted list. The caller decides, with
 * the responder's certificate and the others the response carried.
 */
export type ResponderTrust = (responder: CertInfo, pool: Buffer[]) => Promise<boolean>;

interface OcspAnswer { result: RevocationResult | null; note?: string; thisUpdate?: Date; nextUpdate?: Date | null }

/**
 * What an OCSP response says of `cert`. One that cannot be read is no answer: the file being checked may
 * carry it, and then the other answers and the responder are still asked. A spent budget stays spent.
 */
async function readOcsp(der: Buffer, cert: CertInfo, issuer: CertInfo, fetched: boolean, trustResponder?: ResponderTrust): Promise<OcspAnswer> {
  try {
    return await answerOf(der, cert, issuer, fetched, trustResponder);
  } catch (err) {
    logger.info('docsign: an OCSP response could not be read', { error: String(err) });
    return { result: null, note: 'OCSP response unreadable' };
  }
}

/**
 * Read an OCSP response; verify its signature; find the answer for `cert`. `fetched`: it was asked for
 * now, so its responder's certificate is in force now; an embedded one was in force when it answered.
 */
async function answerOf(der: Buffer, cert: CertInfo, issuer: CertInfo, fetched: boolean, trustResponder?: ResponderTrust): Promise<OcspAnswer> {
  spendWork(1_000 + der.length);
  let basicDer: Buffer;
  try {
    const resp = readAs(der, OCSPResponse);
    if (resp.responseStatus !== OCSPResponseStatus.successful) return { result: null, note: `OCSP status ${resp.responseStatus}` };
    if (!resp.responseBytes || resp.responseBytes.responseType !== ID_PKIX_OCSP_BASIC) return { result: null, note: 'OCSP response is not a basic response' };
    basicDer = Buffer.from(resp.responseBytes.response.buffer);
  // eslint-disable-next-line aimeat/no-silent-catch -- not an OCSPResponse is a known shape (below), and the next parse surfaces a real failure as a note
  } catch {
    // adbe-revocationInfoArchival carries the whole OCSPResponse; some writers put the BasicOCSPResponse alone.
    basicDer = der;
  }
  const root = berRoot(basicDer, true);
  const basic = asType(root, BasicOCSPResponse);
  const tbsRaw = Buffer.from(root.valueBlock.value![0]!.valueBeforeDecodeView);
  const sig = Buffer.from(basic.signature);
  // eslint-disable-next-line aimeat/no-silent-catch -- a responder certificate that will not read cannot have signed the response; the signature check then reports it
  const responderCerts = (basic.certs ?? []).map((c) => { try { return readCert(Buffer.from(AsnConvert.serialize(c))); } catch { return null; } })
    .filter((c): c is CertInfo => !!c);
  const answeredAt = fetched ? Date.now() : basic.tbsResponseData.producedAt.getTime();
  const delegates = responderCerts.filter((c) => c.extKeyUsage.includes(OID.ekuOcspSigning) && inForceAt(c, answeredAt));
  // The responder is the issuer itself, or a certificate the issuer signed for OCSP signing.
  const responders = [issuer, ...delegates.filter((r) => r.x509.checkIssued(issuer.x509) && isSignedBy(r, issuer))];
  const verifiesWith = (r: CertInfo) => verifySignature(r.x509, basic.signatureAlgorithm.algorithm,
    basic.signatureAlgorithm.parameters, basic.signatureAlgorithm.algorithm, tbsRaw, sig).ok;
  let signedBy = responders.find(verifiesWith);
  if (!signedBy && trustResponder) {
    for (const r of delegates.filter(verifiesWith)) {
      if (await trustResponder(r, responderCerts.map((c) => c.der))) { signedBy = r; break; }
    }
  }
  if (!signedBy) return { result: null, note: 'OCSP response signature does not verify with the issuer or a delegated responder' };

  for (const single of basic.tbsResponseData.responses) {
    if (!isAbout(single.certID, cert, issuer)) continue;
    const dates = { thisUpdate: single.thisUpdate, nextUpdate: single.nextUpdate ?? null };
    const producedAt = isoOrNull(single.thisUpdate);
    if (single.certStatus.good !== undefined) return { result: { status: 'good', source: 'ocsp', revokedAt: null, producedAt, notes: [] }, ...dates };
    if (single.certStatus.revoked) {
      const { revocationTime, revocationReason } = single.certStatus.revoked;
      // Revoked whatever the date says; without a date the strictest reading applies.
      return { result: { status: 'revoked', source: 'ocsp', revokedAt: isoOrNull(revocationTime), ...reasonOf(revocationReason?.reason), producedAt, notes: [] }, ...dates };
    }
    return { result: { status: 'unknown', source: 'ocsp', revokedAt: null, producedAt, notes: ['the OCSP responder does not know this certificate'] } };
  }
  return { result: null, note: 'the OCSP response is about other certificates' };
}

function buildOcspRequest(cert: CertInfo, issuer: CertInfo): Buffer {
  const { subject, keyBits } = certNames(issuer);
  // SHA-1 here names the certificate in the request; it protects nothing. RFC 5019 (the profile
  // the large OCSP responders run) requires SHA-1 in the CertID, and some responders answer only
  // that form. The response itself is verified with its own signature algorithm.
  const req = new OCSPRequest({
    tbsRequest: new TBSRequest({
      requestList: [new Request({
        reqCert: new CertID({
          hashAlgorithm: new AlgorithmIdentifier({ algorithm: SHA1, parameters: null }),
          issuerNameHash: new OctetString(hashed('sha1', subject)),
          issuerKeyHash: new OctetString(hashed('sha1', keyBits)),
          serialNumber: readAs(cert.der, Certificate).tbsCertificate.serialNumber,
        }),
      })],
    }),
  });
  return Buffer.from(AsnConvert.serialize(req));
}

export async function checkRevocation(
  cert: CertInfo, issuer: CertInfo | null,
  opts: { embeddedOcsp?: Buffer[]; online: boolean; trustResponder?: ResponderTrust; provenTime?: Date | null },
): Promise<RevocationResult> {
  const notes: string[] = [];
  if (!issuer) return { status: 'unchecked', source: null, revokedAt: null, producedAt: null, notes: ['the issuer certificate is missing'] };

  // An embedded answer that says "revoked" is used as it is. One that says "good" speaks for its
  // own thisUpdate only, so it stands in for a fresh answer when it was made at or after a PROVEN
  // signing time (PAdES-LT). Otherwise the responder is asked. When no fresh answer can be had
  // (offline, responder down, outbound budget spent), the status is unknown: the stale answer is
  // kept as the source and in the notes, never as a "good".
  let fallback: RevocationResult | null = null;
  for (const der of opts.embeddedOcsp ?? []) {
    await breathe();
    const r = await readOcsp(der, cert, issuer, false, opts.trustResponder);
    if (!r.result) continue;
    const embedded: RevocationResult = { ...r.result, source: 'embedded-ocsp' };
    if (r.result.status !== 'good') return embedded;
    const madeAt = r.result.producedAt ? Date.parse(r.result.producedAt) : NaN;
    if (opts.provenTime && madeAt >= opts.provenTime.getTime()) return embedded;
    fallback ??= embedded;
  }
  const staleUnknown = (f: RevocationResult, more: string[]): RevocationResult => ({
    status: 'unknown', source: 'embedded-ocsp', revokedAt: null, producedAt: f.producedAt,
    notes: [...f.notes, `the OCSP answer the signature carries said good on ${f.producedAt ?? 'an unstated date'}, which does not cover the signing time, and no fresh answer could be had`, ...more],
  });
  if (fallback) notes.push('the OCSP answer the signature carries does not cover a proven signing time, so the responder was asked');
  if (!opts.online) {
    return fallback ? staleUnknown(fallback, ['online checks are off on this server'])
      : { status: 'unchecked', source: null, revokedAt: null, producedAt: null, notes: ['online checks are off on this server'] };
  }

  /** An answer fetched now: what it says, or null with the reason in the notes when it does not say how things are now. */
  const taken = (from: string, a: OcspAnswer): RevocationResult | null => {
    const old = a.result?.status === 'good' ? staleness({ thisUpdate: a.thisUpdate!, nextUpdate: a.nextUpdate ?? null }, cert, opts.provenTime ?? null) : null;
    if (a.result && a.result.status !== 'unknown' && !old) return { ...a.result, notes };
    notes.push(`${from}: ${old ?? a.note ?? 'unknown'}`);
    return null;
  };
  for (const url of cert.ocspUrls.filter((u) => /^https?:\/\//i.test(u)).slice(0, 2)) {
    if (!takeOnlineFetch()) { notes.push(`OCSP ${safeHost(url)}: ${BUDGET_SPENT_NOTE}`); continue; }
    try {
      const der = await fetchBytes(url, { body: buildOcspRequest(cert, issuer), contentType: 'application/ocsp-request', max: MAX_OCSP_BYTES });
      const answer = taken(`OCSP ${safeHost(url)}`, await readOcsp(der, cert, issuer, true, opts.trustResponder));
      if (answer) return answer;
    } catch (err) {
      notes.push(`OCSP ${safeHost(url)}: ${String((err as Error).message ?? err)}`);
    }
  }
  for (const url of cert.crlUrls.filter((u) => /^https?:\/\//i.test(u)).slice(0, 2)) {
    try {
      const r = await askList(url, cert, issuer);
      if (typeof r === 'string') { notes.push(`CRL ${safeHost(url)}: ${r}`); continue; }
      const answer = taken(`CRL ${safeHost(url)}`, r);
      if (answer) return answer;
    } catch (err) {
      notes.push(`CRL ${safeHost(url)}: ${String((err as Error).message ?? err)}`);
    }
  }
  if (!cert.ocspUrls.length && !cert.crlUrls.length) notes.push('the certificate names no OCSP responder and no CRL');
  if (fallback) return staleUnknown(fallback, notes);
  return { status: 'unknown', source: null, revokedAt: null, producedAt: null, notes };
}

function safeHost(url: string): string {
  try { return new URL(url).host; } catch { return url.slice(0, 60); }
}

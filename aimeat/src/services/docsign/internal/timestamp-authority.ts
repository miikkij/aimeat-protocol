/**
 * @file src/services/docsign/internal/timestamp-authority.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Does a timestamp token prove its time? One answer for a signature timestamp and a
 *   document timestamp. The token's own signature and imprint are cms-verify.ts's question; this file
 *   judges the authority behind it: its certificate is for time stamping and was in force at genTime,
 *   it chains to a trusted list or an operator anchor, and neither it nor an authority between it and
 *   that anchor was revoked.
 *
 *   A REVOKED AUTHORITY PROVES NO TIME unless the revocation says the key was not compromised. A
 *   compromised key can state any time, an earlier one included, so a genTime before the revocation
 *   says nothing by itself (RFC 3161 section 4).
 * @structure TsaJudgement · judgeTsa
 * @usage const j = await judgeTsa(config, token, online); if (j.proves) ...
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial: actsAsTsaAt and the trust of an authority moved from validate.ts,
 *     the revocation check is new (security review portion 51, F-6ff1293737). A token made with SHA-1
 *     proves no time (F-9bc6f69cd7), nor does one of a test authority (coherence item C4).
 */
import type { AimeatConfig } from '../../../config.js';
import type { TimestampCheck } from './cms-verify.js';
import { buildChain, isEudiTestRoot, type BuiltChain } from './chain.js';
import { findIssuingService, type TrustMatch } from './trust-list.js';
import { checkRevocation, type RevocationResult } from './revocation.js';
import { inForceAt, OID, type CertInfo } from './x509-info.js';
import { belowAnchor, responderTrust } from './certificate-path.js';
import type { Reason } from './validate-reasons.js';

const TSA_SERVICES = ['TSA/QTST', 'TSA', 'CA/QC', 'CA/PKC'];

/** The revocation reasons RFC 3161 section 4 lets the times before the revocation stand for. */
const KEY_NOT_COMPROMISED = new Set(['unspecified', 'affiliationChanged', 'superseded', 'cessationOfOperation']);

export interface TsaJudgement {
  chain: BuiltChain | null;
  match: TrustMatch | null;
  /** The authority is on a trusted list in a granted status, or chains to an operator anchor. */
  trusted: boolean;
  /** A qualified time-stamping service. */
  qualified: boolean;
  /** What it is trusted by is a test authority of the EU reference wallet: it vouches for tests and proves no time. */
  test: boolean;
  /** Why the token proves no time; empty when it does, when `test` says so, and when the check is offline. */
  reasons: Reason[];
  proves: boolean;
  /** The revocation of the authority's own certificate; `unchecked` when the list or the operator names that certificate itself. */
  revocation: RevocationResult;
}

/**
 * RFC 3161 section 2.3: a timestamp's signer is a time-stamping authority only when its certificate
 * carries the id-kp-timeStamping extended key usage, and its word counts for a time only when that
 * certificate was in force then. Any other key under a trusted CA states a time; it does not prove one.
 */
const actsAsTsaAt = (tsa: CertInfo, t: number): boolean => tsa.extKeyUsage.includes(OID.ekuTimeStamping) && inForceAt(tsa, t);

/** The authority `tsa` of a token whose own signature and imprint verified. */
export async function judgeTsa(config: AimeatConfig, ts: TimestampCheck, tsa: CertInfo, online: boolean): Promise<TsaJudgement> {
  const genTime = ts.genTime ? Date.parse(ts.genTime) : NaN;
  const out: TsaJudgement = {
    chain: null, match: null, trusted: false, qualified: false, test: false, reasons: [], proves: false,
    revocation: { status: 'unchecked', source: null, revokedAt: null, producedAt: null, notes: [] },
  };
  // A token whose signature or imprint rests on SHA-1 can be made to fit other bytes, or another time.
  if (ts.problems.includes('WEAK_DIGEST')) out.reasons.push('TIMESTAMP_WEAK_DIGEST');
  if (!actsAsTsaAt(tsa, genTime)) { out.reasons.push('TIMESTAMP_NOT_TSA'); return out; }
  const chain = out.chain = await buildChain(config, tsa.der, ts.certificates, online);
  const match = out.match = online ? (await findIssuingService(config, chain.certs, new Date(genTime), TSA_SERVICES)).match : null;
  out.trusted = !!match?.positiveAt || !!chain.operatorAnchor;
  out.qualified = !!match?.positiveAt && match.service.type === 'TSA/QTST';
  out.test = !match?.positiveAt && !!chain.operatorAnchor && isEudiTestRoot(chain.operatorAnchor.sha256);
  if (!out.trusted) {
    if (online) out.reasons.push('TIMESTAMP_UNTRUSTED');
    return out;
  }

  const path = belowAnchor(chain, match);
  const found = new Set<Reason>();
  if (path.some((c) => !inForceAt(c, genTime))) found.add('TIMESTAMP_NOT_TSA');
  if (path.some((c) => c.unreadCritical.length)) found.add('CERT_LIMIT_NOT_READ');
  for (let i = 0; online && i < path.length; i++) {
    const r = await checkRevocation(path[i]!, chain.certs[i + 1] ?? null, { online, trustResponder: responderTrust(config, match, online) });
    if (i === 0) out.revocation = r;
    if (r.status === 'revoked') {
      const stands = !!r.revokedAt && Date.parse(r.revokedAt) > genTime && KEY_NOT_COMPROMISED.has(r.reason ?? '');
      if (!stands) found.add('TIMESTAMP_AUTHORITY_REVOKED');
    } else if (r.status !== 'good') found.add('TIMESTAMP_REVOCATION_UNKNOWN');
  }
  out.reasons.push(...found);
  out.proves = !out.reasons.length && !out.test;
  return out;
}

/**
 * @file src/services/docsign/internal/signer-trust.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whom a signer's certificate hangs from, and what that makes the signature: the service
 *   on the EU trusted lists or the operator's anchor, and the eIDAS level.
 *
 *   WHICH TIME THE LIST IS READ AT. The list keeps the history of each service, so it answers for the
 *   signing time. When nothing proves that time the signer states it, and a statement cannot reach back
 *   to a day when the service was still granted: the service must then be granted at the time of the
 *   check as well, and the level is the lower of the two readings.
 * @structure SignerTrust · judgeSigner
 * @usage const t = await judgeSigner(config, signer, pool, { at, proven, online });
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial: the chain, trust and level of a signer moved from validate.ts; the
 *     status at the time of the check is new (security review portion 51, F-94875b2270). A rule of the
 *     list this node cannot decide leaves the level unknown when it could lower it (F-206ca0e4f7).
 */
import type { AimeatConfig } from '../../../config.js';
import { buildChain, isEudiTestRoot, type BuiltChain } from './chain.js';
import { findIssuingService, qualifiersFor, undecidedQualifiers, type TrustMatch } from './trust-list.js';
import type { CertInfo } from './x509-info.js';
import type { Reason } from './validate-reasons.js';

const SIGNER_SERVICES = ['CA/QC', 'CA/PKC'];

export type Level = 'qualified' | 'advanced-qc' | 'advanced' | 'unknown';
export type Purpose = 'esign' | 'eseal' | 'web' | null;

export interface SignerTrust {
  chain: BuiltChain;
  /** The listed service at the signing time, granted or not. */
  match: TrustMatch | null;
  /** That service when the list grants it for this signature; null otherwise. */
  granted: TrustMatch | null;
  source: 'eu-trusted-list' | 'operator-anchor' | 'eudi-test-anchor' | null;
  territories: string[];
  errors: string[];
  /** Why the signer is not trusted; empty when it is, and when the check is offline. */
  doubt: Reason | null;
  level: Level;
  purpose: Purpose;
  qualifiers: string[];
  /** The level is unknown because a rule of the list could not be decided. */
  undecided: boolean;
}

interface Reading { level: Level; purpose: Purpose; qualifiers: string[]; undecided: boolean }

const PURPOSES = ['QCForESig', 'QCForESeal', 'QCForWSA'];

/** What the list's entry makes of a signature by `signer`. */
function readLevel(match: TrustMatch, signer: CertInfo): Reading {
  if (match.service.type !== 'CA/QC') return { level: 'advanced', purpose: signer.qc.type, qualifiers: [], undecided: false };
  const qualifiers = qualifiersFor(match.periodAt, signer);
  const qualified = (signer.qc.compliance || qualifiers.includes('QCStatement')) && !qualifiers.includes('NotQualified');
  const device = qualifiers.some((q) => q === 'QCWithSSCD' || q === 'QCWithQSCD') ? true
    : qualifiers.some((q) => q === 'QCNoSSCD' || q === 'QCNoQSCD') ? false : signer.qc.sscd;
  // What an undecided rule may take from a qualified certificate: being qualified at all, its device,
  // or its purpose where the certificate itself states none.
  const open = undecidedQualifiers(match.periodAt, signer);
  const undecided = qualified && open.some((q) => q === 'NotQualified'
    || (device && (q === 'QCNoSSCD' || q === 'QCNoQSCD')) || (!signer.qc.type && PURPOSES.includes(q)));
  if (undecided) return { level: 'unknown', purpose: signer.qc.type, qualifiers, undecided };
  let purpose = signer.qc.type ?? (qualifiers.includes('QCForESeal') ? 'eseal' : qualifiers.includes('QCForESig') ? 'esign' : null);
  if (!purpose && match.periodAt?.additionalInfo.some((a) => a.endsWith('ForeSeals'))) purpose = 'eseal';
  if (!purpose && match.periodAt?.additionalInfo.some((a) => a.endsWith('ForeSignatures'))) purpose = 'esign';
  return { level: qualified ? (device ? 'qualified' : 'advanced-qc') : 'advanced', purpose, qualifiers, undecided };
}

const LOWEST_FIRST: Level[] = ['unknown', 'advanced', 'advanced-qc', 'qualified'];

/** The chain of `signer` and what it hangs from, for a signature made at `at`. */
export async function judgeSigner(
  config: AimeatConfig, signer: CertInfo, pool: Buffer[], opts: { at: Date; proven: boolean; online: boolean },
): Promise<SignerTrust> {
  const chain = await buildChain(config, signer.der, pool, opts.online);
  const out: SignerTrust = {
    chain, match: null, granted: null, source: null, territories: [], errors: [], doubt: null,
    level: 'unknown', purpose: signer.qc.type, qualifiers: [], undecided: false,
  };
  let now: TrustMatch | null = null;
  if (opts.online) {
    const found = await findIssuingService(config, chain.certs, opts.at, SIGNER_SERVICES);
    out.match = found.match;
    out.territories = found.checked;
    out.errors = found.errors;
    now = opts.proven || !found.match?.positiveAt ? found.match
      : (await findIssuingService(config, chain.certs, new Date(), SIGNER_SERVICES)).match;
    if (found.match?.positiveAt && now?.positiveAt) out.granted = found.match;
  }
  if (out.granted) out.source = 'eu-trusted-list';
  else if (chain.operatorAnchor) out.source = isEudiTestRoot(chain.operatorAnchor.sha256) ? 'eudi-test-anchor' : 'operator-anchor';
  else if (opts.online) {
    if (out.match) out.doubt = out.match.positiveAt ? 'SERVICE_NOT_GRANTED_NO_PROOF' : 'SERVICE_NOT_GRANTED_AT_SIGNING';
    else out.doubt = !out.territories.length && out.errors.length ? 'TRUST_LIST_UNAVAILABLE' : 'NO_TRUSTED_ANCHOR';
  }

  if (out.granted && now) {
    const [lower, other] = [readLevel(out.granted, signer), readLevel(now, signer)]
      .sort((a, b) => LOWEST_FIRST.indexOf(a.level) - LOWEST_FIRST.indexOf(b.level));
    Object.assign(out, lower, { purpose: lower!.purpose ?? other!.purpose });
  } else if (out.source === 'operator-anchor') out.level = 'advanced';
  return out;
}

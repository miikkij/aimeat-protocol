/**
 * @file src/services/docsign/internal/certificate-path.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The certificates a verdict rests on: the signer's own and each authority below the
 *   trust anchor. RFC 5280 section 6.1 judges those and takes the anchor as given, because the
 *   operator's bundle or the EU list vouches for the anchor's key. Who issued what is chain.ts's
 *   question, and which service a certificate belongs to is trust-list.ts's.
 *
 *   An authority below the anchor is judged as the signer is: in force and not revoked at the time
 *   that counts. A revoked authority's key may have issued any certificate, the signer's included.
 * @structure belowAnchor · responderTrust · judgeIssuers
 * @usage for (const c of belowAnchor(chain, match)) ...
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51, F-b0da9f35dd; judgeIssuers and
 *     responderTrust, F-6ff1293737).
 */
import type { AimeatConfig } from '../../../config.js';
import { buildChain, type BuiltChain } from './chain.js';
import { findIssuingService, type TrustMatch } from './trust-list.js';
import { checkRevocation, type ResponderTrust } from './revocation.js';
import { inForceAt, type CertInfo } from './x509-info.js';
import type { Reason } from './validate-reasons.js';

/** The place of the nearest trust anchor in the chain: the service the EU list grants, or the operator's anchor. -1 = none. */
function anchorIndex(chain: BuiltChain, match: TrustMatch | null): number {
  const anchors = [match?.positiveAt ? match.matchedCert.sha256 : null, chain.operatorAnchor?.sha256 ?? null];
  return chain.certs.findIndex((c) => anchors.includes(c.sha256));
}

/** The certificates from the signer up to the nearest trust anchor, the anchor left out. The whole chain when it reaches none. */
export function belowAnchor(chain: BuiltChain, match: TrustMatch | null): CertInfo[] {
  const at = anchorIndex(chain, match);
  return at < 0 ? chain.certs : chain.certs.slice(0, at);
}

/**
 * A responder from another CA is accepted when the EU list names it, or its CA, under the same
 * provider as the service the checked certificate belongs to.
 */
export function responderTrust(config: AimeatConfig, match: TrustMatch | null, online: boolean): ResponderTrust {
  return async (responder, pool) => {
    if (!online || !match?.positiveAt) return false;
    const rc = await buildChain(config, responder.der, pool, online);
    const rm = (await findIssuingService(config, rc.certs, new Date(), ['OCSP/QC', 'OCSP', 'CA/QC', 'CA/PKC'])).match;
    return !!rm?.positiveAt && rm.service.tspName === match.service.tspName;
  };
}

/**
 * The authorities between the signer and the trust anchor, at the signing time: each was in force
 * and not revoked. `proven` says the time is proven; without that, an authority that has expired or
 * been revoked since vouches for nothing, as with the signer's own certificate. A chain that reaches
 * no anchor is not judged: nothing rests on its authorities.
 */
export async function judgeIssuers(
  chain: BuiltChain, match: TrustMatch | null,
  opts: { at: Date; proven: boolean; online: boolean; embeddedOcsp: Buffer[]; trustResponder: ResponderTrust },
): Promise<Reason[]> {
  if (anchorIndex(chain, match) < 0) return [];
  const found = new Set<Reason>();
  const path = belowAnchor(chain, match);
  for (let i = 1; i < path.length; i++) {
    const issuer = path[i]!;
    if (!inForceAt(issuer, opts.at.getTime()) || (!opts.proven && !inForceAt(issuer, Date.now()))) found.add('ISSUER_NOT_IN_FORCE');
    if (!opts.online) continue;
    const r = await checkRevocation(issuer, chain.certs[i + 1] ?? null, {
      embeddedOcsp: opts.embeddedOcsp, online: true, trustResponder: opts.trustResponder, provenTime: opts.proven ? opts.at : null,
    });
    if (r.status === 'revoked') {
      const after = !!r.revokedAt && Date.parse(r.revokedAt) > opts.at.getTime();
      if (!opts.proven || !after) found.add('ISSUER_REVOKED');
    } else if (r.status !== 'good') found.add('ISSUER_REVOCATION_UNKNOWN');
  }
  return [...found];
}

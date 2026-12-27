/**
 * @file src/services/app-domains/internal/policy.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may give an app an address of its own, and whether this node can serve one at all.
 *   The node's `app_domains.policy` decides (config/app-domains.ts): `self` lets every owner and tells
 *   the operators, `operator` turns the owner's address into a request an operator approves (except for
 *   an operator and an owner the operators trust to open apps to the internet, the same list the
 *   internet opening keeps), `off` lets nobody. `auto` is `self` on a node that shows its content to
 *   everyone and `operator` on one that shows it only to signed-in accounts (decided 2026-11-15).
 *
 *   READY. An address of its own stands in for the app's own origin on the app host, so the node needs
 *   that origin (app origin on, an app host), and an owner needs something to point their DNS at (an
 *   IPv4 or IPv6 address, or a CNAME target). Without the certificate task's token the addresses wait
 *   at the certificate step, and the views say so.
 * @structure domainsMode · attachUnder · readiness
 * @usage const under = await attachUnder(ctx, 'alice', false); // 'self' | 'operator' | 'trusted-opener' | null
 * @version-history
 *   v1.0.1 — 2026-12-26 — A trusted owner is the account that an operator trusted, not a later one with its
 *     name (security review portion 72, F-f94ca0f520).
 *   v1.0.0 — 2026-12-01 — Initial.
 */
import { signedInOnly } from '../../../config/visibility.js';
import { mayOpenOnTheirOwn } from '../../internet-opening/opening-store.js';
import type { DomainCtx } from '../../app-domains-record/store.js';

export type DomainsMode = 'self' | 'operator' | 'off';

/** The policy in force, with `auto` resolved. */
export function domainsMode(config: DomainCtx['config']): DomainsMode {
  const p = config.appDomainsPolicy ?? 'auto';
  if (p === 'auto') return signedInOnly(config) ? 'operator' : 'self';
  return p;
}

/** Why this owner may attach without an operator, or null when an operator must approve. */
export async function attachUnder(ctx: DomainCtx, owner: string, isOperator: boolean): Promise<'self' | 'operator' | 'trusted-opener' | null> {
  const mode = domainsMode(ctx.config);
  if (mode === 'self') return 'self';
  if (mode !== 'operator') return null;
  if (isOperator) return 'operator';
  return await mayOpenOnTheirOwn(ctx, owner) ? 'trusted-opener' : null;
}

/** Whether this node can serve an app's own address, and what is missing when it cannot. */
export function readiness(config: DomainCtx['config']): { ready: boolean; missing: string[]; certificates: boolean } {
  const missing: string[] = [];
  if (!config.appOriginEnabled || !config.appHost) missing.push('apps.origin_enabled');
  if (config.appDomainsIpv4.length === 0 && config.appDomainsIpv6.length === 0 && !config.appDomainsCnameTarget) {
    missing.push('app_domains.ipv4');
  }
  return { ready: missing.length === 0, missing, certificates: !!config.appDomainsTaskToken };
}

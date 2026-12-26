/**
 * @file src/services/connections/internal/issuer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which authorization server a callback answers for. A person may type any address as a
 *   federated provider's instance, so one node talks to servers that do not trust each other, and a
 *   code that one of them issued must never be redeemed at another. Two checks, both made before the
 *   code is exchanged:
 *
 *   THE ADDRESS (RFC 9700, 2.1). The node registers at each instance with a callback address of that
 *   instance alone: the node's callback path followed by the SHA-256 of the instance's origin. The
 *   round remembers it, and an answer that arrives at another address is not this round's.
 *
 *   THE NAME (RFC 9207). A provider that puts `iss` on its answer must name itself. One that sends
 *   none goes on working as before.
 *
 *   A registration made before 2026-12-25 keeps the plain address, because an instance accepts only the
 *   address it was registered with. So does a node whose AIMEAT_CONNECT_REDIRECT_URI names another
 *   path: what stands behind that path is the operator's, and it may serve that one address only.
 * @structure CONNECT_CALLBACK_PATH · issuerTagOf(origin) · callbackAt(base, tag) · issuerIsNot(iss, provider, authorizeUrl, all)
 * @usage const redirectUri = callbackAt(callbackUrl(config), issuerTagOf(origin));
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 54).
 */
import { createHash } from 'node:crypto';
import { logger } from '../../../utils/logger.js';
import type { OutboundProvider } from '../providers.js';

/** The path of the node's own callback route; the per-instance addresses are one segment below it. */
export const CONNECT_CALLBACK_PATH = '/v1/connections/callback';

/** The segment that names one instance in its callback address. */
export function issuerTagOf(origin: string): string {
  return createHash('sha256').update(origin).digest('hex').slice(0, 32);
}

/** The callback address for `tag`, or `base` itself when there is no tag or `base` names another path. */
export function callbackAt(base: string, tag: string): string {
  if (!tag) return base;
  return base.endsWith(CONNECT_CALLBACK_PATH) ? `${base}/${tag}` : base;
}

function originOf(url: string | undefined): string | null {
  return url && URL.canParse(url) ? new URL(url).origin : null;
}

/**
 * Whether the `iss` on a callback names somebody else than the server the round was started with.
 *
 * Compared by origin: an issuer carries a path at some providers (a Microsoft directory) and a trailing
 * slash at others. A provider at a fixed address may name an issuer at another host of its own, and the
 * code is redeemed at that fixed address either way, so an unknown name is refused only for an instance,
 * whose address a person typed, or when it is another provider's.
 */
export function issuerIsNot(iss: string, provider: OutboundProvider, authorizeUrl: string, all: readonly OutboundProvider[]): boolean {
  const named = originOf(iss);
  if (!named) return true;
  if (named === originOf(authorizeUrl)) return false;
  if (provider.instanceScoped) return true;
  const another = all.some(p => p.id !== provider.id && !p.instanceScoped && originOf(p.endpoints(null)?.authorize) === named);
  if (!another) {
    logger.info('connections: a provider named an issuer this node does not know; the round goes on', { provider: provider.id, issuer: named });
  }
  return another;
}

/**
 * @file src/services/federation/member-act/internal/consent.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Has the person let their home node act for them on another node (federation phase 3,
 *   decision V5 of 2026-12-13: once per node, with an address that allows it with one press)?
 *
 *   The consent is an ordinary consent record of the person, kept on the home node beside the sign-in
 *   consent and in the same shape: data pattern `_act`, reach `auth`, recipient `node:<the other
 *   node>`, purpose `federation_act`. The person gives it on the allow page (/v1/allow?act_node=…,
 *   views/agent-allow.js) or on the Access tab of their profile, and takes it back on the Access tab;
 *   a forwarded call without it answers 403 CONSENT_REQUIRED with that address.
 *
 *   The sign-in consent does not count here, and this one does not count as a sign-in consent
 *   (auth-consent.ts isNodeAuthConsent): letting a node sign you in and letting your home act for you
 *   there are two decisions.
 * @structure ACT_CONSENT_PURPOSE · isActConsent() · hasActConsent() · actAllowUrl() · actConsentRefusal() · withoutPress()
 * @usage if (!await hasActConsent(storage, ownerGhii, peer.nodeId)) return actConsentRefusal(config, peer.nodeId);
 * @version-history
 *   v1.1.0 — 2026-12-23 — withoutPress(): an address to press never comes from another server (security review portion 46,
 *     F-836339cdaa).
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 3).
 */
import type { AimeatConfig } from '../../../../config.js';
import type { Storage } from '../../../../storage/interface.js';
import { ACT_CONSENT_PATTERN, authConsentEnded } from '../../internal/auth-consent-read.js';

export const ACT_CONSENT_PURPOSE = 'federation_act';

/** Is this consent row the act consent for `nodeId`, and does it still hold at `now`? */
export function isActConsent(
  c: { scope?: string | null; recipient?: string | null; expires?: string | Date | null; dataPattern?: string | null; status?: string },
  nodeId: string, now: Date,
): boolean {
  if (c.scope !== 'auth' || c.dataPattern !== ACT_CONSENT_PATTERN) return false;
  if (c.status !== undefined && c.status !== 'active') return false;
  if (authConsentEnded(c.expires, now)) return false;
  return c.recipient === `node:${nodeId}`;
}

/** Does the person `ghii` (of this node) let this node act for them on `nodeId`? */
export async function hasActConsent(storage: Pick<Storage, 'listConsents'>, ghii: string, nodeId: string, now: Date = new Date()): Promise<boolean> {
  const consents = await storage.listConsents(ghii, { status: 'active' });
  return consents.some(c => isActConsent(c, nodeId, now));
}

/** The page where the person allows it with one press. */
export function actAllowUrl(config: Pick<AimeatConfig, 'baseUrl'>, nodeId: string): string {
  return `${config.baseUrl.replace(/\/+$/, '')}/v1/allow?act_node=${encodeURIComponent(nodeId)}`;
}

/** The refusal a forwarded call gets without the consent, with the address for the person. */
export function actConsentRefusal(config: Pick<AimeatConfig, 'baseUrl' | 'nodeId'>, nodeId: string): {
  ok: false; status: 403; code: 'CONSENT_REQUIRED'; message: string; details: { allow_url: string; one_press: true; node: string };
} {
  const url = actAllowUrl(config, nodeId);
  return {
    ok: false, status: 403, code: 'CONSENT_REQUIRED',
    message: `The person has not yet let ${config.nodeId} act for them on ${nodeId}. Give them this address in their own words; they allow it there with one press, and then you repeat this call: ${url}`,
    details: { allow_url: url, one_press: true, node: nodeId },
  };
}

/** The fields of a refusal that send the person to an allow page. */
const PRESS_FIELDS = new Set(['allow_url', 'one_press', 'next_actions']);

/**
 * Another server's refusal details without an address to press. A person allows something only on a page of
 * their own server, and an AI hands on what it finds under these names, so the server that ran a call leaves
 * them out (act.ts) and the home takes them out again (forward.ts), whatever the other server's version is.
 */
export function withoutPress(details: unknown, depth = 0): unknown {
  if (!details || typeof details !== 'object') return details;
  if (depth > 6) return undefined;
  if (Array.isArray(details)) return details.map(v => withoutPress(v, depth + 1));
  return Object.fromEntries(Object.entries(details).filter(([k]) => !PRESS_FIELDS.has(k)).map(([k, v]) => [k, withoutPress(v, depth + 1)]));
}

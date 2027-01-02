/**
 * @file src/services/node-docs/core-discovery.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What discovery says about the protocol this node conforms to (Core 2027-02 §11.6,
 *   DISC-01, DISC-02, DISC-05, PACE-21; ruling decision-core-2026-11-avoimet-kysymykset-ja-agenttien-automaattinen-l
 *   Q2). GET /.well-known/aimeat and the bootstrap document's `this_node` read the same function, so
 *   the two cannot disagree.
 *
 *   Discovery states the edition this code is written to (CORE_PROTOCOL_VERSION, `2027-02` since
 *   2027-01-02) and the profiles the node claims. A node older than 4.0.0 states neither, so a reader
 *   that finds no `protocol_version` reads that node as one that states none.
 *
 *   `protocol_versions_accepted` (DISC-02) lists the earlier editions whose peers this node hears:
 *   `2026-11`, because a peer that never signed with ML-DSA-65 is still heard on Ed25519 (PQ-07);
 *   `2026-12`, because what 2027-01 adds applies only between nodes that both do it; and `2027-01`,
 *   because 2027-02 changes no message between nodes.
 *
 *   The payment bindings (PACE-21) describe what this node serves now.
 *   A CLAIM CARRIES ITS OPEN REQUIREMENTS. Core §0.3 lets a node claim a profile while one of its
 *   MUSTs is open only when the node lists that requirement in discovery (`profile_gaps`) and in its
 *   evidence file; a client reads a listed requirement as not met. The list and the tables of the
 *   evidence file are both written from security/core-conformance.json (pnpm build:conformance), and
 *   test/unit/core-open-requirements.test.ts holds what this module answers to the rows.
 *   ONE SETTING OPENS A REQUIREMENT. With AIMEAT_MCP_ENFORCE_SCOPES=false (the measuring mode) an MCP tool
 *   runs without the scope its HTTP operation asks, so the node does not meet MCP-09 and says so.
 * @structure CORE_PROFILES · claimedProfiles(config) ·
 *   profileGaps(profiles, config?) · paymentBindings(config) · coreDiscoveryFields(config)
 * @usage
 *   res.json(success(config.nodeId, { node_id, ..., ...coreDiscoveryFields(config) }));
 * @version-history
 *   v1.7.0 — 2027-01-02 — The edition stated is 2027-02, and 2027-01 joins the accepted editions. MCP-09 is
 *     listed as open only on a node whose operator switched the scope check of MCP tools off.
 *   v1.6.0 — 2027-01-02 — The open list is generated from the conformance rows. Seven known differences
 *     from a MUST, called "partial" in the evidence and missing here, are in it.
 *   v1.5.0 — 2027-01-02 — ID-11 and DATA-06 leave CORE_OPEN_REQUIREMENTS; AUTHZ-15 joins it, because the text of
 *     `members` names fewer readers than the node admits.
 *   v1.4.0 — 2026-12-28 — The edition stated is 2027-01, and 2026-12 joins the accepted editions (utils/protocol-version.ts).
 *   v1.3.0 — 2026-12-25 — coreDiscoveryFields states the edition and the profiles without asking the version.
 *   v1.2.1 — 2026-12-25 — AUTH-06 leaves CORE_OPEN_REQUIREMENTS: a sign-in answers an unknown name and an account with no password as a wrong password (password-check.ts checkSignInPassword).
 *   v1.2.0 — 2026-12-03 — Core 2026-12: the edition stated is CORE_PROTOCOL_VERSION (2026-12), the
 *     Post-quantum profile is claimed, and `protocol_versions_accepted` lists 2026-11 (DISC-02).
 *   v1.1.3 — 2026-11-24 — FED-16 leaves CORE_OPEN_REQUIREMENTS: a sign-in check needs the peer's own permission (federation/auth-consent.ts).
 *   v1.1.2 — 2026-11-24 — DISC-03 leaves CORE_OPEN_REQUIREMENTS: the default issuer DID is the node's own address (vc-issuer.ts).
 *   v1.1.1 — 2026-11-15 — FED-06 leaves CORE_OPEN_REQUIREMENTS: a link invitation is used on the version that was read (federation/link-invites.ts, since 2026-10-18).
 *   v1.1.0 — 2026-10-16 — `profile_gaps`: the open requirements of each claimed profile, from CORE_OPEN_REQUIREMENTS (QA audit D3-06).
 *   v1.0.0 — 2026-10-12 — Initial (wish-core-2026-11-gaps-with-no-wish-consent-reach-local-discovery).
 */
import type { AimeatConfig } from '../../config.js';
import { CORE_PROTOCOL_VERSION, CORE_PROTOCOL_VERSIONS_ACCEPTED } from '../../utils/protocol-version.js';
import { CORE_OPEN_REQUIREMENTS } from './core-open-requirements.generated.js';

/** The profiles of Core 2027-02 §0.3, by the names the edition gives them. */
export const CORE_PROFILES = [
  'Base', 'MCP', 'Collaboration', 'Pacing', 'Transparency', 'Federation', 'Agent Keys', 'Personal Node', 'Classification',
  'Post-quantum',
] as const;
export type CoreProfile = typeof CORE_PROFILES[number];

/** The generated list, typed by the profiles of the edition: a profile it does not know fails the type check. */
const OPEN: Readonly<Partial<Record<CoreProfile, readonly string[]>>> = CORE_OPEN_REQUIREMENTS;

/** The MCP requirement a node does not meet while its tools run without the scope check. */
const WITHOUT_TOOL_SCOPES = 'MCP-09';

/** The open requirements of each of `profiles` that has any, for discovery's `profile_gaps`. */
export function profileGaps(profiles: readonly CoreProfile[], config: Partial<Pick<AimeatConfig, 'mcpEnforceScopes'>> = {}): Partial<Record<CoreProfile, string[]>> {
  const out: Partial<Record<CoreProfile, string[]>> = {};
  for (const p of profiles) {
    const open = [...(OPEN[p] ?? [])];
    if (p === 'MCP' && config.mcpEnforceScopes === false && !open.includes(WITHOUT_TOOL_SCOPES)) open.push(WITHOUT_TOOL_SCOPES);
    if (open.length > 0) out[p] = open;
  }
  return out;
}

/**
 * The profiles this node claims. The reference node claims every profile (Full Node, Agent Keys,
 * Personal Node, Classification and Post-quantum, §0.3). Personal Node is claimed by a personal node and by a
 * node that serves personal nodes; another node does neither.
 */
export function claimedProfiles(config: Pick<AimeatConfig, 'nodeType' | 'personalNodesEnabled'>): CoreProfile[] {
  const personal = config.nodeType === 'personal' || config.personalNodesEnabled;
  return CORE_PROFILES.filter(p => p !== 'Personal Node' || personal);
}

/**
 * The payment bindings of §8.6 this node accepts, by their binding names. None while commerce is off.
 * Stripe (on the seller's own account) and invoice are registered on every node; the UCP and ACP
 * checkouts are served with commerce; x402 only when the operator turned it on.
 */
export function paymentBindings(config: Pick<AimeatConfig, 'commerceEnabled' | 'x402Enabled'>): string[] {
  if (!config.commerceEnabled) return [];
  return ['stripe', 'invoice', 'ucp', 'acp', ...(config.x402Enabled ? ['x402'] : [])];
}

/** The fields discovery and the bootstrap document's `this_node` carry about the protocol. */
export function coreDiscoveryFields(
  config: Pick<AimeatConfig, 'nodeType' | 'personalNodesEnabled' | 'commerceEnabled' | 'x402Enabled'> & Partial<Pick<AimeatConfig, 'mcpEnforceScopes'>>,
): {
  protocol_version: string; protocol_versions_accepted: string[]; profiles: CoreProfile[];
  profile_gaps: Partial<Record<CoreProfile, string[]>>; payment_bindings: string[];
} {
  const profiles = claimedProfiles(config);
  return {
    protocol_version: CORE_PROTOCOL_VERSION,
    protocol_versions_accepted: [...CORE_PROTOCOL_VERSIONS_ACCEPTED],
    profiles,
    profile_gaps: profileGaps(profiles, config),
    payment_bindings: paymentBindings(config),
  };
}

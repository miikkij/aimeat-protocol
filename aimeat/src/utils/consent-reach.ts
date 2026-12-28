/**
 * @file src/utils/consent-reach.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How far a consent reaches (Core 2027-01 §5.4, AUTHZ-18; ruling
 *   decision-core-2026-11-avoimet-kysymykset-ja-agenttien-automaattinen-l Q8).
 *
 *   Three values: `local` (the recipient reads matching records on this node), `federation` (as local,
 *   and matching records that are also public may be replicated to peers and listed in the
 *   directory), `auth` (another node may sign the person in with the credentials this node holds).
 *   `private` and `dmz` were older names for `local`. The 4.x releases took them with the Deprecation
 *   headers; since 5.0.0 a write that sends one is refused, and the refusal says `local`. A row stored
 *   before 4.0.0 may still hold either, so every read maps it (consentReachOf), in both storage providers.
 *
 *   THE DEFAULT. A consent made without a reach is `local` (DEFAULT_CONSENT_REACH), so no public record
 *   becomes replicable without the person saying so.
 *
 *   A leaf: storage reads it, so it imports nothing from services.
 * @structure ConsentReach · CONSENT_REACHES · DEFAULT_CONSENT_REACH · consentReachProblem(value) ·
 *   consentReachOf(stored)
 * @usage
 *   const problem = raw === undefined ? null : consentReachProblem(raw);
 * @version-history
 *   v2.0.0 — 2026-12-28 — Node 5.0.0 and Core 2027-01: `private` and `dmz` are refused on a write.
 *   v1.1.0 — 2026-12-25 — The default is the constant DEFAULT_CONSENT_REACH; it no longer asks the version.
 *   v1.0.0 — 2026-10-12 — Initial (wish-core-2026-11-gaps-with-no-wish-consent-reach-local-discovery, AUTHZ-18).
 */

/** What a consent stores and answers. */
export type ConsentReach = 'local' | 'federation' | 'auth';

/** The three reaches a node takes on a write and answers with. */
export const CONSENT_REACHES = ['local', 'federation', 'auth'] as const satisfies readonly ConsentReach[];

/** The reach a consent gets when the request names none. */
export const DEFAULT_CONSENT_REACH: ConsentReach = 'local';

/** Why a write with this reach is refused, in words, or null when it is one of the three. */
export function consentReachProblem(value: unknown): string | null {
  if ((CONSENT_REACHES as readonly unknown[]).includes(value)) return null;
  if (value === 'private' || value === 'dmz') return `The reach "${value}" was removed in 5.0.0; send "local", which means the same.`;
  return 'scope (the reach) is "local", "federation" or "auth".';
}

/**
 * The reach a stored value means. `private`, `dmz` and anything unknown read as `local`, the reach
 * that never makes a record replicable, so an unreadable row cannot widen what a consent allows.
 */
export function consentReachOf(stored: unknown): ConsentReach {
  return stored === 'federation' || stored === 'auth' ? stored : 'local';
}

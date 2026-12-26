/**
 * @file src/services/federation/internal/auth-consent-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The person's side of the sign-in consent: which consent row lets a peer node sign a person
 *   in, and does a person hold one now. What the operator's link allows, and the refusals, are in
 *   auth-consent.ts, which exports these too. Every message sent asks hasNodeAuthConsent before it copies a
 *   message home (member-account/forward-home.ts), so it is a file of its own: a change to the sign-in
 *   check does not reach the code that sends messages.
 * @structure authConsentEnded · ACT_CONSENT_PATTERN · isNodeAuthConsent · hasNodeAuthConsent
 * @usage if (!await hasNodeAuthConsent(storage, ghii, homeNodeId)) return;
 * @version-history
 *   v1.0.0 — 2026-12-23 — Moved out of auth-consent.ts unchanged (security review portion 46).
 */
import type { Storage } from '../../../storage/interface.js';

/**
 * Has this auth consent's end time passed? Only a time that parses and lies at or before `now` ends
 * the consent. No end time, or one that does not parse, keeps the consent as it was before the
 * end time was checked (routes/federation-auth.ts v1.4.1): the record that asked for the check
 * (secaudit 2026-10, auth-consent-expiry-unchecked) is about a consent that ended, and an end time
 * nobody can read names no moment at which it ended.
 */
export function authConsentEnded(expires: string | Date | null | undefined, now: Date): boolean {
    if (!expires) return false;
    const end = new Date(expires).getTime();
    return Number.isFinite(end) && end <= now.getTime();
}

/**
 * The data pattern of the consent that lets the home node act for the person on another node
 * (federation phase 3, member-act/consent.ts). It has the reach `auth` too, and it is NOT a sign-in
 * consent: the person gave the one and not necessarily the other.
 */
export const ACT_CONSENT_PATTERN = '_act';

/** Is this consent row a sign-in consent for `nodeId` that still holds at `now`? */
export function isNodeAuthConsent(
    c: { scope?: string | null; recipient?: string | null; expires?: string | Date | null; dataPattern?: string | null },
    nodeId: string, now: Date,
): boolean {
    if (c.scope !== 'auth') return false;
    if (c.dataPattern === ACT_CONSENT_PATTERN) return false;
    if (authConsentEnded(c.expires, now)) return false;
    return c.recipient === `node:${nodeId}` || c.recipient === '*' || c.recipient === 'domain:*';
}

/**
 * Does the person `ghii` (a GHII of this node, `name@this-node`) hold an active sign-in consent for
 * `nodeId`? listConsents filters by status only, and a row stays 'active' until the consent-expiry
 * job runs, so the end time is compared here.
 */
export async function hasNodeAuthConsent(storage: Storage, ghii: string, nodeId: string, now: Date = new Date()): Promise<boolean> {
    const consents = await storage.listConsents(ghii, { status: 'active' });
    return consents.some(c => isNodeAuthConsent(c, nodeId, now));
}

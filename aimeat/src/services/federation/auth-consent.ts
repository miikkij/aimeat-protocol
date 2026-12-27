/**
 * @file src/services/federation/auth-consent.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Has a person of this node let a peer node act for them? One answer for every route
 *   that asks it, so the routes cannot drift apart.
 *
 *   The answer is the person's sign-in consent: an active 'auth' consent whose recipient is
 *   node:<peer>, '*' or 'domain:*' and whose end time has not passed, on a link whose tier may carry
 *   a sign-in. POST /v1/federation/auth/verify (routes/federation-auth.ts) asks it before it vouches
 *   for the person on the peer. The two peer routes that serve that signed-in visitor afterwards ask
 *   the same thing: POST /v1/federation/memory/list (list-home lists the visitor's records at home)
 *   and POST /v1/federation/replicate (push-home saves the visitor's record at home). Until
 *   2026-10-22 those two read no consent of the person they named, so a linked peer listed or wrote
 *   any local person's records without the person's leave (secaudit 2026-10 wave 3, v70 and v71).
 * @structure linkCarriesSignIn · peerMayActFor · accountDisabledRefusal · signInConsentRefusal ·
 *   peerActRefusal; the person's side (hasNodeAuthConsent and its parts) is in auth-consent-read.ts
 * @usage if (!await peerMayActFor(storage, peer, ghii)) refuse(signInConsentRefusal(ghii, peer.nodeId, config.nodeId));
 * @version-history
 *   2026-12-27 — Asks deactivatedSince: a read-only account still signs in at its peers (consumer accounts phase 7).
 *   v1.3.1 — 2026-12-23 — The person's side moved to auth-consent-read.ts unchanged, and is exported here as before.
 *   v1.3.0 — 2026-12-13 — ACT_CONSENT_PATTERN: the consent that lets the home node act for the person on
 *     another node (federation phase 3) has the reach `auth` too, and isNodeAuthConsent does not count
 *     it as a sign-in consent.
 *   v1.2.0 — 2026-11-24 — Core FED-16: linkCarriesSignIn asks the peer's allowFederatedAuth as well as
 *     its tier, so a sign-in check, a memory list and a replicate need the operator's permission for
 *     that peer. No permission was given on upgrade: the same word decides which peers' visitors a
 *     `specific_peers` node lets in (auth/visitor-peer.ts), so granting it would have widened that.
 *     The peers that lost the check are named once on the Security page (./signin-permission-step.ts).
 *   v1.1.0 — 2026-10-27 — accountDisabledRefusal: the memory list and the replicate refuse a person
 *     whose account is deactivated (403 ACCOUNT_DISABLED), as the sign-in verify does; the consent
 *     stays, so reactivation brings both back (secaudit2026oct26).
 *   v1.0.0 — 2026-10-22 — Initial: the predicate moved here from routes/federation-auth.ts (v1.4.2),
 *     unchanged, so the sign-in, the memory list and the replicate read one consent check
 *     (secaudit 2026-10 wave 3, v70 and v71).
 */

import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import { coerceTier, tierCeiling } from '../federation-record/tiers.js';
import { deactivatedSince } from '../account/deactivated.js';
import { hasNodeAuthConsent } from './auth-consent-read.js';

export { ACT_CONSENT_PATTERN, authConsentEnded, hasNodeAuthConsent, isNodeAuthConsent } from './auth-consent-read.js';

/** May the link to this peer carry a sign-in at all? The operator's permission for the peer, within its tier's ceiling (tiers.ts). */
export function linkCarriesSignIn(peer: Pick<PeerInfo, 'tier' | 'allowFederatedAuth'>): boolean {
    // Core FED-16: the peer's own permission word AND its tier. The tier alone let every member or
    // genesis peer ask a sign-in check, whatever the operator had set for that peer (2026-11-24).
    return peer.allowFederatedAuth === true && tierCeiling(coerceTier(peer.tier)).allowFederatedAuth;
}

/**
 * May `peer` act for the person `ghii` of this node: the link may carry a sign-in, and the person
 * holds a sign-in consent for the peer. Every visitor the peer could sign in already meets this.
 */
export async function peerMayActFor(storage: Storage, peer: Pick<PeerInfo, 'tier' | 'nodeId' | 'allowFederatedAuth'>, ghii: string, now: Date = new Date()): Promise<boolean> {
    return linkCarriesSignIn(peer) && hasNodeAuthConsent(storage, ghii, peer.nodeId, now);
}

/**
 * The refusal for a person of this node whose account is deactivated, or null when it is active.
 * Deactivation (BR-04) stops everything acting in the account's name, and POST
 * /v1/federation/auth/verify refuses such an owner. The memory list and the replicate the same sign-in
 * consent opens ask this after the consent, because deactivation leaves the consent in place so that
 * reactivation brings everything back (secaudit2026oct26, peer-acts-for-deactivated-account).
 */
export async function accountDisabledRefusal(
    storage: Pick<Storage, 'getOwner'>, ghii: string, thisNodeId: string,
): Promise<{ code: 'ACCOUNT_DISABLED'; message: string } | null> {
    if (!await deactivatedSince(storage, ghii)) return null;
    return {
        code: 'ACCOUNT_DISABLED',
        message: `This account has been deactivated. ${ghii} is switched off on ${thisNodeId}, so no other server reads or saves their records here until the operator reactivates the account. Nothing was changed.`,
    };
}

/** The refusal a peer gets, in words it can pass on to the person, naming the control that answers it. */
export function signInConsentRefusal(ghii: string, peerNodeId: string, thisNodeId: string): string {
    return `${ghii} has not let ${peerNodeId} sign them in, so ${peerNodeId} cannot read or save their records on ${thisNodeId}. `
        + `To allow it, the person adds ${peerNodeId} under "Sign-in from other AIMEAT servers" on the Access tab of their profile on ${thisNodeId}.`;
}

/**
 * Why `peer` may not act for the person `ghii` of this node, or null when it may. The memory list and
 * the replicate ask this, so each refusal names the control that answers it: the operator's permission
 * for the peer (FEDERATION_AUTH_NOT_ALLOWED, the same code the sign-in verify answers), the person's
 * sign-in consent (CONSENT_REQUIRED), or a deactivated account (ACCOUNT_DISABLED, asked last, so a peer
 * without a consent learns nothing about the account).
 */
export async function peerActRefusal(
    storage: Storage, peer: Pick<PeerInfo, 'tier' | 'nodeId' | 'allowFederatedAuth'>, ghii: string, thisNodeId: string, now: Date = new Date(),
): Promise<{ code: string; message: string } | null> {
    if (!linkCarriesSignIn(peer)) {
        return { code: 'FEDERATION_AUTH_NOT_ALLOWED', message: `${thisNodeId} does not allow sign-ins from ${peer.nodeId}, so ${peer.nodeId} cannot read or save its people's records here. The operator of ${thisNodeId} turns on "Allow Federated Login" for ${peer.nodeId} on the Federation page.` };
    }
    if (!await hasNodeAuthConsent(storage, ghii, peer.nodeId, now)) {
        return { code: 'CONSENT_REQUIRED', message: signInConsentRefusal(ghii, peer.nodeId, thisNodeId) };
    }
    return accountDisabledRefusal(storage, ghii, thisNodeId);
}

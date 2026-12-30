/**
 * @file src/services/capabilities-record/reach.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who reaches one capability by its id, and which visibility words a capability may carry.
 *
 *   WHY. GET /v1/capabilities/:id and POST /v1/capabilities/:id/invoke hid a capability from others
 *   only when its visibility was 'private', and the MCP tool aimeat_capabilities_get asked nothing at
 *   all. A draft, a capability waiting for the operator's review and a rejected one were served to
 *   every caller who had the id, although the list shows them to nobody but their owner. And a write
 *   stored any visibility word it was given, which the read and the list then read in two different
 *   ways (secaudit2026oct22; developer decision 2026-10-26).
 *
 *   THE RULE. The owner's side (the owner, the owner's agents and the apps acting for the owner, all
 *   one owner by isSameOwner) reaches every capability of the owner. Everyone else reaches a
 *   capability only when its visibility is a word that opens it ('owner' or 'public') AND its status
 *   is one that was published ('active', 'deprecated', 'disabled'). Everything else, an unknown word
 *   or an unknown status included, is closed. The operator passes the doors on top of this, each door
 *   with its own operator check. A closed capability answers the same 404 as a missing id.
 *
 *   The 'owner' word stays open on these two doors, as it was: an active 'owner' capability is the
 *   one a plain owner may offer to other signed-in accounts on a self_only node. The list hides it
 *   from others (storage filter publicOrOwner), which is unchanged.
 * @structure CAPABILITY_VISIBILITIES · capabilityVisibilityRefusal() · isCapabilityOwnersSide() ·
 *   capabilityOpenToOthers() · capabilityOnlyWithheld() · capabilityHiddenFrom() · isPublishedStatus()
 * @usage
 *   if (capabilityHiddenFrom(cap, identity) && !operatorPasses) return notFound();
 * @version-history
 *   2026-12-30 — A visibility that is an object is refused by name, whatever the object holds (security review portion 98).
 *   2026-12-28 — capabilityOnlyWithheld(), so a buyer with a running right can be told from a stranger (security review portions 85 and 86, C-2).
 *   2026-12-27 — A capability the node withholds is open to nobody outside the owner's side (consumer accounts phase 5).
 *   2026-12-22 — isPublishedStatus() for the list without an account (security review portion 33, F-317f51c6c5).
 *   2026-12-16 — network and tag:<t> are visibility words, and capabilityHiddenFrom opens a published one to a caller who reaches it from the network (federation phase C.2).
 *   v1.0.0 — 2026-10-26 — Initial (secaudit2026oct22; developer decision 2026-10-26).
 */
import type { CapabilityRecord } from '../../storage/interface.js';
import { isSameOwner } from '../../utils/gaii.js';
import { isNetworkVisibility } from '../federation/network/visibility-reach.js';
import { contentWithheld } from '../../storage/withheld.js';
import { capabilitySourceWithheld } from '../../storage/withheld-state.js';

/** Every visibility word the code knows for a capability (storage/types/capabilities.ts). */
export const CAPABILITY_VISIBILITIES: readonly CapabilityRecord['visibility'][] = ['private', 'owner', 'public', 'network'];

/** True for a visibility word the node knows: one of CAPABILITY_VISIBILITIES, or `tag:<tag>` (federation phase C.2). */
export function isKnownCapabilityVisibility(word: unknown): boolean {
    return (CAPABILITY_VISIBILITIES as readonly unknown[]).includes(word) || isNetworkVisibility(word);
}

/** The visibility words that open a published capability to callers outside the owner's side. */
const OPEN_VISIBILITIES: ReadonlySet<string> = new Set(['owner', 'public']);

/**
 * The statuses a capability has once its owner published it. 'deprecated' and 'disabled' stay
 * reachable so a caller learns that it was retired (invoke answers 410 CAPABILITY_GONE for disabled).
 * 'draft', 'pending_review' and 'rejected' were never published.
 */
const PUBLISHED_STATUSES: ReadonlySet<string> = new Set(['active', 'deprecated', 'disabled']);

/** True for a status a capability has only after it was published. */
export const isPublishedStatus = (status: string): boolean => PUBLISHED_STATUSES.has(status);

/** Null when `word` is a visibility word the node knows, else the sentence a 400 answers with. */
export function capabilityVisibilityRefusal(word: unknown): string | null {
    if (isKnownCapabilityVisibility(word)) return null;
    // An object may hold a `toString` of its own, so only a plain value is quoted.
    const shown = typeof word === 'object' && word !== null ? 'an object' : String(word);
    return `The visibility "${shown}" is not one this node knows. Use one of: ${CAPABILITY_VISIBILITIES.join(', ')}, or tag:<tag> (lowercase letters, digits and hyphens).`;
}

/**
 * True when `identity` (resolveIdentity's answer, or an MCP session's GAII) is the capability's
 * owner or acts for the same owner on the same node. An identity without an owner part is never
 * on anyone's side, so two unparsable strings cannot match each other.
 */
export function isCapabilityOwnersSide(cap: Pick<CapabilityRecord, 'ownerGhii'>, identity: string | null | undefined): boolean {
    if (!identity) return false;
    if (identity === cap.ownerGhii) return true;
    return identity.includes('@') && cap.ownerGhii.includes('@') && isSameOwner(identity, cap.ownerGhii);
}

/** Does the node withhold it (moderation/withheld.ts): its owner's account is closed, or its action, extension, cortex or app was decided against? */
function capabilityWithheld(cap: Pick<CapabilityRecord, 'ownerGhii' | 'source'>): boolean {
    const actionId = cap.source.type === 'action' ? cap.source.ref.slice(`action:${cap.ownerGhii}:`.length) : undefined;
    return contentWithheld(cap.ownerGhii, 'action', actionId) || capabilitySourceWithheld(cap.source.ref);
}

/** Published, with a visibility word that opens it to this caller: what its owner decided, before what the node withholds. */
function openedByOwner(cap: Pick<CapabilityRecord, 'visibility' | 'status'>, networkWords?: ReadonlySet<string>): boolean {
    return PUBLISHED_STATUSES.has(cap.status) && (OPEN_VISIBILITIES.has(cap.visibility) || !!networkWords?.has(cap.visibility));
}

/** True when a caller outside the owner's side may reach the capability by its id. */
export function capabilityOpenToOthers(cap: Pick<CapabilityRecord, 'ownerGhii' | 'source' | 'visibility' | 'status'>): boolean {
    return openedByOwner(cap) && !capabilityWithheld(cap);
}

/**
 * True when only the node's withholding keeps the capability from this caller. A buyer whose right to what
 * it runs was agreed before goes on reaching it by its id (services/extension/withheld.ts); the caller of
 * this function asks for that right.
 */
export function capabilityOnlyWithheld(
    cap: Pick<CapabilityRecord, 'ownerGhii' | 'source' | 'visibility' | 'status'>, networkWords?: ReadonlySet<string>,
): boolean {
    return capabilityWithheld(cap) && openedByOwner(cap, networkWords);
}

/**
 * True when the capability is closed to `identity`, before any operator check of the door. `networkWords`
 * are the network visibility words the caller reaches (federation/network/visibility-reach.ts): a
 * published capability with one of them is open to that caller.
 */
export function capabilityHiddenFrom(
    cap: Pick<CapabilityRecord, 'ownerGhii' | 'source' | 'visibility' | 'status'>, identity: string | null | undefined, networkWords?: ReadonlySet<string>,
): boolean {
    if (openedByOwner(cap, networkWords) && !capabilityWithheld(cap)) return false;
    return !isCapabilityOwnersSide(cap, identity);
}

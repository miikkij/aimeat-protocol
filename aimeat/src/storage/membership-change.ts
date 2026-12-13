/**
 * @file src/storage/membership-change.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One call after every change to an organism membership row, in both providers, so a
 *   service learns of it without each of the places that add or remove a member remembering to say so
 *   (federation phase 3, decision V2 of 2026-12-13: the node where a person has a member account tells
 *   the person's home node when a membership starts or ends).
 *
 *   The providers call membershipChanged() after createMembership, updateMembership, deleteMembership
 *   and deleteOrganism, with the storage that made the change and the GHII whose membership changed.
 *   The service registers one hook at start (services/federation/member-act/memberships.ts). The hook
 *   never runs inside the write: it is handed the change and returns, and a throw in it is logged and
 *   never reaches the write.
 * @structure setMembershipChangeHook() · membershipChanged()
 * @usage membershipChanged(this, record.ghii);   // in a provider method, after the write
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 3).
 */
import { logger } from '../utils/logger.js';

type MembershipChangeHook = (storage: object, ghii: string) => void;

// process-local: every process registers the same hook at its own boot, so a second process has its own.
let hook: MembershipChangeHook | null = null;

/** Set the one hook every membership change is handed to (null removes it). */
export function setMembershipChangeHook(fn: MembershipChangeHook | null): void {
  hook = fn;
}

/** A membership of `ghii` changed in `storage`. Never throws. */
export function membershipChanged(storage: object, ghii: string | null | undefined): void {
  if (!hook || !ghii) return;
  try {
    hook(storage, ghii);
  } catch (err) {
    logger.warn('A membership change could not be handed on', { ghii, error: (err as Error).message });
  }
}

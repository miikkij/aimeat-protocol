/**
 * @file src/services/account/erasure-reservation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether an owner record is the reservation an erasure leaves on a name
 *   (services/owner/erasure-pending.ts), and not an account. In a file of its own that imports no other
 *   service, because the account's own writes ask it (services/account/mark.ts) and erasure-pending.ts
 *   reaches the Security page, which records events of accounts itself.
 * @structure ERASURE_RESERVED_BY · isErasureReservation(owner)
 * @usage if (owner && !isErasureReservation(owner)) … // an account holds the name
 * @version-history
 *   2026-12-27 — Moved from services/owner/erasure-pending.ts, unchanged.
 */
import type { OwnerRecord } from '../../storage/interface.js';

/** `disabledBy` of an owner record that is an erasure's reservation of the name. */
export const ERASURE_RESERVED_BY = 'erasure';

/** Whether an owner record is an erasure's reservation of the name, not an account. */
export function isErasureReservation(owner: OwnerRecord | null | undefined): boolean {
  return !!owner && owner.disabledBy === ERASURE_RESERVED_BY && owner.roles.length === 0;
}

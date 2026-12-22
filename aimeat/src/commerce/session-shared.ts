/**
 * @file src/commerce/session-shared.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The parts of a checkout session that its lifecycle (session-service.ts) and its
 *   completion (session-complete.ts) both use: resolving one line, the refusals of a session that is
 *   not open or was priced before 2026-10-11, and the count of an agent's checkout stages. Moved out of
 *   session-service.ts unchanged when the completion got a file of its own.
 * @structurereadStoredSession · resolveOne · agentStage · legacyMorselSessionRefusal · requireOpen
 * @usage import { resolveOne, requireOpen } from './session-shared.js';
 * @version-history
 *   v1.0.0 — 2026-12-22 — Moved from session-service.ts (security review portion 34).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CheckoutSessionRecord, Sellable } from './types.js';
import { CommerceError } from './errors.js';
import { getSellableResolver, type SellableRef } from './sellable-resolvers.js';
import { sessionRecordKey } from './session-record.js';
import { recordCheckoutStage } from '../services/visibility/visibility-counter.js';

/** The buyer's session as it is stored, or null. No expiry is applied (session-service.ts getSession does that). */
export async function readStoredSession(storage: Storage, buyerGhii: string, id: string): Promise<CheckoutSessionRecord | null> {
  return ((await storage.getMemory(buyerGhii, sessionRecordKey(id)))?.value as unknown as CheckoutSessionRecord | undefined) ?? null;
}

/** Resolve one raw ref through the registry (kind defaults to 'offer'). */
export async function resolveOne(storage: Storage, config: AimeatConfig, ref: SellableRef, buyerOwner: string): Promise<Sellable> {
  const kind = ref.kind ?? 'offer';
  const resolver = getSellableResolver(kind);
  if (!resolver) throw new CommerceError('UNKNOWN_ITEM_KIND', 422, `No sellable resolver for kind: ${kind}`);
  return resolver.resolve(storage, config, ref, buyerOwner);
}

/**
 * Count one stage of an AI agent's checkout for the seller (AI visibility, layer C): where agents'
 * checkouts stop. A person's checkout is not counted here. Never throws.
 */
export function agentStage(
  storage: Storage, config: AimeatConfig | undefined, session: CheckoutSessionRecord,
  stage: 'created' | 'updated' | 'completed' | 'canceled' | 'expired' | 'failed', code?: string,
): void {
  if (!config || session.attribution?.via !== 'agent') return;
  recordCheckoutStage(storage, config, { sellerGhii: session.sellerGhii, family: session.attribution.family, stage, code });
}

/**
 * An open session stored before 2026-10-11 in currency 'morsel' quotes a morsel PRICE, which no longer
 * exists. It cannot be completed or changed as it stands; the buyer opens a new one, priced as money
 * and pacing. Such a session lives an hour at most, so this is a short window, not a migration.
 */
export function legacyMorselSessionRefusal(session: CheckoutSessionRecord): void {
  if (session.currency === 'morsel') {
    throw new CommerceError('SESSION_REPRICED', 409,
      'This checkout was opened when morsels were a price. A morsel is pacing now, not a price: open a new checkout for the same items.');
  }
}

export function requireOpen(session: CheckoutSessionRecord): void {
  if (session.status !== 'open') {
    throw new CommerceError('SESSION_NOT_OPEN', 409, `Checkout session is ${session.status}; only open sessions can change`);
  }
}

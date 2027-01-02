/**
 * @file src/commerce/session-record.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The stored form of a buyer's checkout session (`commerce.session.{id}` under the
 *   buyer's GHII): how long the record lives, how large it may be, how often one account opens one,
 *   and when the account holder may remove one. Kept beside session-service.ts, which is at its size
 *   limit, and read by every writer of the record (session-service.ts, session-claim.ts) and by the
 *   memory delete code paths (services/memory-bin/bin.ts, routes/memory/bulk.ts).
 *
 *   HOW LONG (secaudit2026nov26). An unfinished session (open, cancelled, expired) is kept for its own
 *   lifetime plus a day: ttlHours = ceil(lifetime in minutes / 60) + 24, counted by storage from the
 *   record's createdAt. The lifetime is expiresAt - createdAt, which createSession sets from
 *   commerce.session_ttl_minutes, so a writer that has no config computes the same number, and a
 *   changed setting does not move a session opened before it. A completed session is the buyer's
 *   purchase record and the admin dashboard's money volume (routes/admin.ts), and is kept (null). A
 *   session being completed (`completing`) may carry a collected payment's tracking code, and is kept
 *   too until the completion ends it.
 *
 *   HOW LARGE. A line's `input` and the whole record answer to the memory value limit
 *   (memoryMaxValueSizeKb), 413 QUOTA_EXCEEDED. The session is the node's own bookkeeping, so an account
 *   at its key limit or its byte quota still opens and changes checkouts, up to a bounded size in a day
 *   (services/quota/purchase-records.ts). The large input of a free checkout is an ordinary write.
 *
 *   HOW OFTEN. Opening a session is counted against the buyer's account with the numbers of the
 *   memory write tier (config.rateLimits.memory), in the service every surface calls, through the
 *   per-account limiter of services/account/limits.ts: REST, MCP, ACP and UCP share one allowance.
 *
 *   WHO REMOVES. The buyer removes an unfinished session; a completed or completing one is refused
 *   with the reason. An open session is first cancelled on its version, so no completion can claim it
 *   between the check and the delete.
 * @structure SESSION_KEY_PREFIX · sessionRecordKey · sessionRecordTtlHours · sessionLineInputRefusal ·
 *   sessionCeilingRefusal · writeSessionWithinCeilings · takeCheckoutOpenTurn · sessionRemovalRefusal · prepareSessionRemoval
 * @usage
 *   await putRecord(storage, session.buyerGhii, sessionRecordKey(session.id), session, sessionRecordTtlHours(session));
 *   const refused = await prepareSessionRemoval(storage, buyerGhii, key); if (refused.refusal) throw refused.refusal;
 * @version-history
 *   2026-12-22 — A buyer whose memory is full opens and changes a checkout, up to a bounded size in a day
 *     (services/quota/purchase-records.ts; security review portion 34). The writer is named: the free
 *     checkout of the account holder in person makes room in the bin (change-prover).
 *   v1.0.0 — 2026-11-28 — Initial: record lifetime, size bound, opening pace and the removal rule (secaudit2026nov26).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CheckoutSessionRecord } from './types.js';
import { CommerceError } from './errors.js';
import { checkoutRoomRefusal, writeCheckout } from '../services/quota/purchase-records.js';
import type { RoomWriter } from '../services/quota/room.js';
import { accountLimiter } from '../services/account/limits.js';
import { updateMemoryRecord, UNCHANGED } from '../services/record-cas.js';

/** The key prefix of a buyer's checkout session records. */
export const SESSION_KEY_PREFIX = 'commerce.session.';

/** The memory key of one checkout session. */
export const sessionRecordKey = (id: string): string => `${SESSION_KEY_PREFIX}${id}`;

/** Hours an unfinished session is kept after its own lifetime ends. */
export const SESSION_RECORD_GRACE_HOURS = 24;

/** The lifetime createSession falls back to when the setting is absent (session-service.ts sessionTtlMs). */
const DEFAULT_LIFETIME_MINUTES = 60;

/**
 * The ttlHours a session record is written with: null for a completed or completing session, else
 * ceil(lifetime in minutes / 60) + 24, the lifetime read from the record itself.
 */
export function sessionRecordTtlHours(session: Pick<CheckoutSessionRecord, 'status' | 'createdAt' | 'expiresAt'>): number | null {
  if (session.status === 'completed' || session.status === 'completing') return null;
  const lifetimeMs = new Date(session.expiresAt).getTime() - new Date(session.createdAt).getTime();
  const minutes = Number.isFinite(lifetimeMs) && lifetimeMs > 0 ? lifetimeMs / 60_000 : DEFAULT_LIFETIME_MINUTES;
  return Math.ceil(minutes / 60) + SESSION_RECORD_GRACE_HOURS;
}

/** The writer of a session its own buyer opened (services/quota/room.ts mayEndBinned). */
const BUYER_IN_PERSON: RoomWriter = { roles: ['owner'] };

const tooLarge = (message: string) => new CommerceError('QUOTA_EXCEEDED', 413, message);

/**
 * The refusal for a line whose `input` is larger than one memory value may be, or null. Asked on the
 * raw lines, before any resolver runs.
 */
export function sessionLineInputRefusal(config: AimeatConfig, items: ReadonlyArray<{ input?: unknown }>): CommerceError | null {
  const max = config.memoryMaxValueSizeKb * 1024;
  for (const [i, item] of items.entries()) {
    if (item.input === undefined) continue;
    const size = Buffer.byteLength(JSON.stringify(item.input), 'utf8');
    if (size > max) {
      return tooLarge(`The input of line ${i + 1} is ${size} bytes, and one stored value may hold at most ${max} bytes. Send a smaller input.`);
    }
  }
  return null;
}

/**
 * The refusal for a session record that may not be stored, or null: larger than one memory value, or, in
 * an account whose memory is full, past what such an account may open in a day
 * (services/quota/purchase-records.ts). A full memory by itself never refuses a purchase, and nothing
 * is charged for the room.
 */
export async function sessionCeilingRefusal(
  storage: Storage, config: AimeatConfig, session: CheckoutSessionRecord,
): Promise<CommerceError | null> {
  const words = await checkoutRoomRefusal({ storage, config }, session.buyerGhii, sessionRecordKey(session.id), session);
  return words ? tooLarge(words) : null;
}

/**
 * Store `session` with `write` when sessionCeilingRefusal lets it, in one step with the question where the
 * account is full. `writer` is the session that asks, null for one that is not known; left out, the buyer
 * themselves when the session names nobody else. A caller with a request always names it: an app acts under
 * the buyer's own identity, and only its token says that it is the app.
 */
export async function writeSessionWithinCeilings<T>(
  storage: Storage, config: AimeatConfig, session: CheckoutSessionRecord, write: () => Promise<T>,
  writer: RoomWriter | null = (session.buyerIdentity ?? session.buyerGhii) === session.buyerGhii ? BUYER_IN_PERSON : null,
): Promise<T> {
  const out = await writeCheckout({ storage, config }, session.buyerGhii, sessionRecordKey(session.id), session, write, writer);
  if (!out.ok) throw tooLarge(out.reason);
  return out.value;
}

const openSentence = (max: number, seconds: number): string =>
  `This account has opened ${max} checkouts in a short time, which is the most one account may open. Try again in ${seconds} seconds.`;

/**
 * Count one opened checkout against the buyer's account, with the window and the most writes of the
 * memory write tier (config.rateLimits.memory, read on every call so a saved setting applies at
 * once). Throws RATE_LIMITED 429 when the account has used it up.
 */
export async function takeCheckoutOpenTurn(config: AimeatConfig, buyerIdentity: string): Promise<void> {
  const tier = config.rateLimits?.memory ?? { windowMs: 1_000, max: 120 };
  const turn = await accountLimiter('limit:checkout-open', { windowMs: tier.windowMs, max: tier.max }, openSentence)(buyerIdentity);
  if (!turn.ok) throw new CommerceError('RATE_LIMITED', 429, turn.message, { retry_after_sec: turn.retryAfterSec });
}

/** The refusal for removing this stored session, or null when it may be removed. */
export function sessionRemovalRefusal(session: { status?: unknown } | null | undefined): CommerceError | null {
  if (session?.status === 'completed') {
    return new CommerceError('SESSION_COMPLETED', 409,
      'This checkout was completed. It is the record of your purchase, so it is kept: the receipt, the seller\'s order and the node\'s sales figures are read from it.');
  }
  if (session?.status === 'completing') {
    return new CommerceError('SESSION_COMPLETING', 409,
      'This checkout is being paid right now, so it cannot be removed. Read it again in a moment: if the payment did not go through, it is open again and you can remove it.');
  }
  return null;
}

/**
 * Get the stored session ready to be removed: refuse a completed or completing one, and move an open
 * one to `cancelled` on its version, so no completion claims it before the caller deletes it (a
 * cancelled session cannot be claimed, session-claim.ts). `found` is false when there is no record.
 */
export async function prepareSessionRemoval(
  storage: Storage, ownerGaii: string, key: string,
): Promise<{ found: boolean; refusal: CommerceError | null }> {
  let found = false;
  let refusal: CommerceError | null = null;
  await updateMemoryRecord(storage, ownerGaii, key, rec => {
    const cur = (rec?.value ?? null) as CheckoutSessionRecord | null;
    found = !!cur;
    refusal = sessionRemovalRefusal(cur);
    if (!cur || refusal || cur.status !== 'open') return UNCHANGED;
    const cancelled: CheckoutSessionRecord = { ...cur, status: 'cancelled', updatedAt: new Date().toISOString() };
    return { value: cancelled as unknown as Record<string, unknown>, ttlHours: sessionRecordTtlHours(cancelled) };
  });
  return { found, refusal };
}

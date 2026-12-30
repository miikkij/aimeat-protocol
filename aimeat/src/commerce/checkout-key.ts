/**
 * @file src/commerce/checkout-key.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The buyer's own name for one purchase (`idempotency_key`), so a request whose answer was
 *   lost can be sent again without a second purchase. Optional: a call without a key works as it always did.
 *
 *   OPENING. The first call with a key opens the checkout, and a later one with the same content gets that
 *   checkout as it is now, whatever became of it. The key is the buyer's ACCOUNT's, as the checkout is, so
 *   another account may use the same word for its own purchase. It stands KEY_DAYS days, on every process of
 *   the node, and only while the checkout it opened is stored: a key whose opening was refused, or whose
 *   checkout was removed, opens a new one. Two calls at the same moment go one after the other.
 *
 *   COMPLETING. The key is kept on the session by the claim that lets one completion through
 *   (session-claim.ts), so it is stored exactly when that completion is. A retry of a completion that was
 *   made gets the completed session with its receipt. One that was refused put the session back to `open`
 *   without the key, so the retry runs.
 *
 *   Another content under a key that stands is refused with IDEMPOTENCY_CONFLICT, and nothing happens. The
 *   key itself is not stored: the opening keeps it as ephemeral-claims.ts keeps every value, the session
 *   keeps its SHA-256.
 *
 *   The `Idempotency-Key` header is another thing: middleware/idempotency.ts replays the whole answer of
 *   any POST for 24 hours, in one process and without looking at the body.
 * @structure CHECKOUT_KEY_MAX · CompletionMark · openUnderKey · completionMark · completedUnder
 * @usage
 *   return openUnderKey({ buyerGhii, key, content }, id => getSession(storage, buyerGhii, id), id => open(id));
 *   const mark = completionMark(session.id, key, handlerId, instrument);
 *   const before = completedUnder(session, mark); if (before) return before;
 * @version-history
 *   2026-12-30 — A key an app sends is that app's own (commerce/checkout-opener.ts).
 *   v1.0.0 — 2026-12-26 — Initial (security review portion U4).
 */
import { createHash, randomUUID } from 'node:crypto';
import type { CheckoutSessionRecord } from './types.js';
import { CommerceError } from './errors.js';
import { oneTimeStore, takeLock } from '../services/ephemeral-claims.js';
import { canonicalAppId } from '../utils/app-name-match.js';
import { stableStringify } from '../utils/stable-json.js';

/** The longest key, as on a task's `idempotency_key`. */
export const CHECKOUT_KEY_MAX = 200;

/** How long the key of an opening stands. */
const KEY_DAYS = 30;

/** How long the turn of one key stands when its holder stopped, and how long another call waits for it. */
const TURN = { standMs: 30_000, waitMs: 15_000 };

/** The checkout each key opened, and what was asked. */
const OPENED = oneTimeStore<{ session: string; content: string }>('checkout-open-key');

/** What a completion was asked with, as the session keeps it: the key and the content, each as a hash. */
export type CompletionMark = NonNullable<CheckoutSessionRecord['completion']>;

const digest = (value: unknown): string => createHash('sha256').update(stableStringify(value)).digest('hex');

const conflict = (): CommerceError => new CommerceError('IDEMPOTENCY_CONFLICT', 409,
  'This idempotency_key was used for another purchase, so nothing was done. Send the same content again to read that purchase, or use a new key for a new one.');

/**
 * The checkout under `key`: the one the key opened before, read with `read`, or a new one that `open` makes
 * with the id it is given. `content` is what the buyer asked for. `app` is the app that asks, when one does:
 * its keys are its own, so the same word from the person or another app names another purchase.
 */
export async function openUnderKey(
  a: { buyerGhii: string; app?: string; key: string; content: unknown },
  read: (id: string) => Promise<CheckoutSessionRecord | null>,
  open: (id: string) => Promise<CheckoutSessionRecord>,
): Promise<CheckoutSessionRecord> {
  const name = `${a.buyerGhii}${a.app === undefined ? '' : ` ${canonicalAppId(a.app)}`}\n${a.key}`;
  const content = digest(a.content);
  const turn = await takeLock('checkout-open-turn', name, TURN);
  if (!turn) throw new CommerceError('PURCHASE_BUSY', 409, 'Another request with this idempotency_key is opening the checkout now. Send it again in a moment.');
  try {
    const before = await OPENED.get(name);
    const session = before && before.expiresAt > Date.now() ? await read(before.data.session) : null;
    if (before && session) {
      if (before.data.content !== content) throw conflict();
      return session;
    }
    const id = `cs_${randomUUID()}`;
    // Before the checkout: a process that stops between the two leaves a key that names nothing, and the
    // next call opens a new checkout. The other way round it left a checkout the retry did not know of.
    await OPENED.put(name, { session: id, content }, Date.now() + KEY_DAYS * 86_400_000);
    return await open(id);
  } finally {
    await turn.release();
  }
}

/** What the session keeps of a completion asked with `key`. */
export function completionMark(sessionId: string, key: string, handlerId: string | undefined, instrument: unknown): CompletionMark {
  return { key: digest([sessionId, key]), content: digest([handlerId ?? null, instrument ?? null]) };
}

/**
 * The completed session this key completed, or null when the completion is to run: the key is new here, or
 * its completion is still at work, which the claim then answers. Throws IDEMPOTENCY_CONFLICT when the key
 * was used on this session with another payment.
 */
export function completedUnder(session: CheckoutSessionRecord, mark: CompletionMark): CheckoutSessionRecord | null {
  if (session.completion?.key !== mark.key) return null;
  if (session.completion.content !== mark.content) throw conflict();
  return session.status === 'completed' ? session : null;
}

/**
 * @file src/services/quota/purchase-records.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rule for the records a service of this node writes about a purchase: they are the node's
 *   own bookkeeping, so they never wait for room in the account that holds them. A person whose memory is
 *   full can still buy and pay (security review portion 34).
 *
 *   WHICH RECORDS. The checkout session, the order, the payment that was not delivered or whose outcome is
 *   not known, the subscription, the membership, the contract, the held share and the notices about them.
 *   A service writes them after its own checks, on keys no memory route accepts (utils/reserved-keys.ts),
 *   and asks no memory limit. A write a person or an agent words by itself is no such record: it goes
 *   through memoryCeilings (services/memory/ceilings.ts), and past the quota it is refused.
 *
 *   WHAT IS BOUNDED. A checkout session is the one of them that a buyer fills with their own content before
 *   anything is paid: the input of each line. So a session answers to the memory value limit always, and
 *   an account that is at its key limit or its byte quota opens checkouts of at most PURCHASE_ROOM_VALUES
 *   memory values together in a day. That is about a thousand ordinary checkouts, and it keeps a checkout
 *   from being free storage. A removed checkout counts in its day too: it lies in the bin, and the bin
 *   keeps it that long (services/quota/bin-room.ts). An account with room for all the checkouts it opens
 *   at that moment is not asked.
 *
 *   A FREE CHECKOUT IS NO STORAGE. A completed checkout is kept, so with nothing to pay, a line's input over
 *   SMALL_INPUT_BYTES would be stored for ever for nothing. It counts as an ordinary write and needs
 *   ordinary room. The small record of a free purchase does not.
 *
 *   WHAT COUNTS. These records count in what the account shows as used, as every record does, and so they
 *   leave less room for ordinary writes.
 *
 *   The rule is these functions, for one kind of record. No caller passes a flag, and no request reaches it.
 * @structure PURCHASE_ROOM_VALUES · SMALL_INPUT_BYTES · checkoutRoomRefusal · writeCheckout
 * @usage const out = await writeCheckout({ storage, config }, buyerGhii, key, session, () => putRecord(…), writer); if (!out.ok) …
 * @version-history
 *   2026-12-27 — Whether an account is full is asked of its own limits (consumer accounts phase 6).
 *   v1.4.0 — 2026-12-27 — With quota.per_account a full account is one whose person, agents and apps
 *     together are at the quota (consumer accounts phase 5).
 *   v1.3.0 — 2026-12-26 — Checkouts opened at one moment near the quota share the room that is left; each
 *     one read the total before the others were stored (security review portion 72, F-1ce80856da).
 *   v1.2.0 — 2026-12-22 — The free checkout of an account holder in person makes room in the bin, as
 *     every other write of theirs (change-prover).
 *   v1.1.0 — 2026-12-22 — A removed checkout counts in its day, checkouts opened at one moment share the
 *     room, and the large input of a free checkout counts as an ordinary write (change-prover).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { isTodaysCheckout } from './bin-room.js';
import { checkMemoryQuota } from './quota.js';
import { memoryTotalsOf } from '../quota-record/account-scope.js';
import { limitsFor } from '../quota-record/own-limits.js';
import { sizeWords } from './full-words.js';
import { lockMemoryRoom, memoryRoom, valueBytesOf, writeInRoom, type RoomRefused, type RoomWriter } from './room.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** How many memory values of checkouts a full account may open in a day (config.memoryMaxValueSizeKb each). */
export const PURCHASE_ROOM_VALUES = 2;
/** The inputs of a free checkout up to this size are part of the small record of the purchase. */
export const SMALL_INPUT_BYTES = 4 * 1024;
/** Removed checkouts read from the bin at most. */
const BIN_READ = 10_000;

interface Checkout { total?: number; items?: ReadonlyArray<{ input?: unknown }> }

/** Whether a checkout costs nothing and carries more than the small record of a purchase. */
function storesForNothing(s: Checkout | null | undefined): boolean {
  if (!s || (s.total ?? 0) > 0) return false;
  return (s.items ?? []).reduce((sum, i) => sum + (i.input === undefined ? 0 : valueBytesOf(i.input)), 0) > SMALL_INPUT_BYTES;
}

type Judged = { refused: string } | { ordinary: number } | { full: boolean };

async function judge({ storage, config }: Deps, holder: string, key: string, session: Checkout): Promise<Judged> {
  const valueBytes = config.memoryMaxValueSizeKb * 1024;
  const size = valueBytesOf(session);
  if (size > valueBytes) {
    return { refused: `This checkout would be stored as ${size} bytes, and one stored value may hold at most ${valueBytes} bytes. Use fewer lines or smaller inputs.` };
  }

  if (storesForNothing(session)) {
    // A change of one that was such a write already adds the difference.
    const before = (await storage.getMemory(holder, key))?.value as Checkout | undefined;
    const adds = size - (storesForNothing(before) ? valueBytesOf(before) : 0);
    const quota = await checkMemoryQuota(config, storage, holder, adds);
    return quota.allowed ? { ordinary: adds }
      : { refused: `This checkout is free, and what you send with it is kept in your memory. ${quota.reason} Or send a smaller input.` };
  }

  const totals = await memoryTotalsOf({ storage, config }, holder);
  const limits = await limitsFor({ storage, config }, holder);
  if (totals.keys < limits.memoryMaxKeysPerAgent && totals.bytes + size <= limits.memoryQuotaMb * 1024 * 1024) return { full: false };

  // The buyer's other sessions stand under the same prefix as this one.
  const prefix = key.slice(0, key.lastIndexOf('.') + 1);
  const rows = [...await storage.listMemoryMeta(holder, { prefix }), ...await storage.listBinnedMemory(holder, { prefix, limit: BIN_READ })];
  const held = rows.filter(r => r.key !== key && isTodaysCheckout(r)).reduce((sum, r) => sum + r.byteSize, 0);
  const room = PURCHASE_ROOM_VALUES * valueBytes;
  if (held + size <= room) return { full: true };
  return {
    refused: `This account's memory is full, and the checkouts it opened in the last 24 hours, removed ones too, take ${sizeWords(held)} of the ${sizeWords(room)} kept for purchases. `
      + 'Nothing was stored. Send smaller inputs, or remove something from your memory and then try again.',
  };
}

/** The words of the refusal for a checkout session stored under `key`, or null when it may be stored. */
export async function checkoutRoomRefusal(deps: Deps, holder: string, key: string, session: Checkout): Promise<string | null> {
  const j = await judge(deps, holder, key, session);
  return 'refused' in j ? j.refused : null;
}

/**
 * Store a checkout session when it may be stored. In a full account, and near the quota, the question and `write` are one step
 * under the holder's lock, so checkouts opened at the same moment share the day's room. `writer` is who
 * opens or changes it: the ordinary write of a free checkout makes room in the bin as any write of theirs.
 */
export async function writeCheckout<T>(
  deps: Deps, holder: string, key: string, session: Checkout, write: () => Promise<T>, writer: RoomWriter | null,
): Promise<{ ok: true; value: T } | RoomRefused> {
  const j = await judge(deps, holder, key, session);
  if ('refused' in j) return { ok: false, reason: j.refused };
  if ('ordinary' in j) return writeInRoom(deps, memoryRoom(deps, holder, j.ordinary, writer), write);
  if (!j.full) {
    // Beside the checkouts opened at the same moment (room.ts). Without a writer: a purchase gives up no
    // deleted record. Refused there, it is asked below as in a full account, and a full bin stops nobody.
    const roomy = await writeInRoom(deps, memoryRoom(deps, holder, valueBytesOf(session)), write);
    if (roomy.ok) return roomy;
  }
  return deps.storage.transaction(async () => {
    await lockMemoryRoom(deps, holder);
    const refused = await checkoutRoomRefusal(deps, holder, key, session);
    return refused ? { ok: false, reason: refused } : { ok: true, value: await write() };
  });
}

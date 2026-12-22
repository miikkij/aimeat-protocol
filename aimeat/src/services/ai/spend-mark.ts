/**
 * @file src/services/ai/spend-mark.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Has a call of this account ended since its spend was read?
 *
 *   A call reads what is spent, plans for a while, and then holds its price beside the calls in flight
 *   (budget-hold.ts, node-key-hold.ts, agent/ai-keys.ts holdAgentCap). A call that is recorded and ends its
 *   hold in between is in neither figure, so calls that take a moment to plan passed the daily limit by the
 *   price of every call that ended meanwhile (security review portion 31, round 12). The reader takes a mark
 *   BEFORE it reads; when the mark has moved, what was read is out of date and is read again, and the last
 *   question and the hold are one step with nothing awaited between them.
 *
 *   The mark moves in the step that ends a hold, and not when the cost is written: a call is recorded before
 *   its hold ends (settlement.ts), and a reader sent back in between counted the call twice, once as spent and
 *   once as held, and was refused while there was room (round 13).
 *   Per process, as the holds are: another process's calls are in the stored spend once they are recorded.
 * @structure SpendMark · markSpend(account) · hasSpendMoved(mark, nodeWide?) · noteCallEnded(account) · MAX_SPEND_READS
 * @usage
 *   const mark = markSpend(owner); const spent = await read(); … if (hasSpendMoved(mark)) readAgain();
 * @version-history
 *   v1.1.0 — 2026-12-22 — Moved by the end of a hold, in one function (security review portion 31, round 13).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, round 12).
 */

/** How many calls had ended in this process when the figures were read. */
export interface SpendMark { account: string; ofAccount: number; onNode: number }

// process-local: how many calls of each account have ended in this process. It only tells a reader in the
// same process that its figures are old; the spend itself is in the store.
const ended = new Map<string, number>();
// process-local: the same for every account together, for what the node's own key cost today.
let endedOnNode = 0;

export const markSpend = (account: string): SpendMark =>
  ({ account, ofAccount: ended.get(account) ?? 0, onNode: endedOnNode });

/** `nodeWide`: the figures hold the node-wide total of the day too, which every account's calls move. */
export const hasSpendMoved = (m: SpendMark, nodeWide = false): boolean =>
  (ended.get(m.account) ?? 0) !== m.ofAccount || (nodeWide && endedOnNode !== m.onNode);

/** A call ended its hold. Called in the same step, with nothing awaited between, once its cost is written. */
export function noteCallEnded(account: string): void {
  ended.set(account, (ended.get(account) ?? 0) + 1);
  endedOnNode++;
}

/** How often the figures are read again before one hold. One read takes a moment, so a second is rare; the
 *  bound keeps a call from reading for ever beside calls that never stop ending. */
export const MAX_SPEND_READS = 20;

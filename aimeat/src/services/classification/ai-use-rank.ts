/**
 * @file src/services/classification/ai-use-rank.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The highest classification rank of the stored content the node gave to a model in the
 *   call chain that is running (the privacy proof, NextGen 2026-12 feature 2). reader.ts useForAi
 *   notes the rank of every item it lets through; the usage record (services/ai/usage-record.ts)
 *   reads it when the call is settled, and stores it on the usage event as `labelRank`.
 *
 *   WHERE THE NUMBER IS KEPT. An HTTP request has one context object for its whole life
 *   (utils/request-context.ts), and the rank is a field on it. Work that runs outside a request (an
 *   AI job, a scheduled job, a workflow step, a decide run, a refinery run) wraps its run in
 *   withAiContentRank, which gives that run a holder of its own. Outside both, a note is dropped and
 *   the usage event says null, which a reader takes as "not known", never as "none".
 *
 *   WHAT IT DOES NOT SEE. Text a caller typed into the call itself has no label, so a call that
 *   carried only such text records null. The proof's sentences say this in words.
 *
 *   ONE CHAIN, SEVERAL CALLS. A chain that calls a model more than once records the highest rank
 *   noted so far on each of the later calls: the count may be higher than the truth, never lower.
 * @structure noteAiContentRank · aiContentRank · withAiContentRank
 * @usage
 *   noteAiContentRank(label.rank);                       // classification/reader.ts
 *   const labelRank = aiContentRank();                   // ai/usage-record.ts
 *   await withAiContentRank(() => runTheJob());          // a run outside an HTTP request
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 feature 2, the privacy proof).
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { requestContext } from '../../utils/request-context.js';

interface RankHolder { aiContentRank?: number }

const chain = new AsyncLocalStorage<RankHolder>();

/** The holder of the running chain: its own when a run made one, else the HTTP request's. */
function holder(): RankHolder | undefined {
  return chain.getStore() ?? requestContext.getStore();
}

/** Note that content of this rank is going to a model in the running chain. */
export function noteAiContentRank(rank: number): void {
  const h = holder();
  if (!h || !Number.isFinite(rank)) return;
  if (h.aiContentRank === undefined || rank > h.aiContentRank) h.aiContentRank = rank;
}

/** The highest rank noted in the running chain, or null when none was. */
export function aiContentRank(): number | null {
  return holder()?.aiContentRank ?? null;
}

/** Run `fn` with a holder of its own, so a run outside an HTTP request records what it gave a model. */
export function withAiContentRank<T>(fn: () => T): T {
  return chain.run({}, fn);
}

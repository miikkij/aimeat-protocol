/**
 * @file src/services/exchange/work-quotes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The work of buyers with no account on this node, who order over A2A (services/a2a/foreign-handler.ts).
 *
 *   A quote is stored before it is paid, with everything the buyer sent, so that there is something to pay
 *   for. The buyer needs no account and pays nothing for a quote, so the number of them that wait has a limit
 *   for one agent and for one buyer, and each ends after QUOTE_HOURS (./work.ts). A paid quote leaves the
 *   count and has no end (security review portion 98, V8-4).
 *
 *   The counts read the tags of the records, never the values.
 * @structure QUOTES_PER_AGENT · QUOTES_PER_BUYER · putQuote() · paidWorkOfBuyer()
 * @usage
 *   const full = await putQuote(storage, work); if (full) refuse(full);
 *   const bought = await paidWorkOfBuyer(storage, { gaii, pin }, { providerOwner, offeringId });
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V8-4).
 */
import type { Storage } from '../../storage/interface.js';
import { findWork, peerTag, WORK_TAG } from './internal/work-index.js';
import { putWork, QUOTE_HOURS, type AgentWork } from './work.js';

/** Unpaid quotes that wait for one agent. The same number as the open tasks of one contract (./internal/work-open.ts). */
export const QUOTES_PER_AGENT = 200;
/** Unpaid quotes that wait for one buyer with one agent: more than the 20 purchases a day a seller allows by default. */
export const QUOTES_PER_BUYER = 50;

/** A buyer with no account: its identity and the id of the key pin it holds. */
export interface Buyer { gaii: string; pin: string }

/** Work stored before the pin was recorded has none, and is the buyer's by its identity alone. */
const tagsOf = (buyer: Buyer): string[] => [...new Set([peerTag(buyer.gaii, buyer.pin), peerTag(buyer.gaii, '')])];

// The quotes of one agent are counted and stored one after the other, so many at the same moment do not each see room.
// process-local: a second process may let a few quotes more in than the limit; each still ends by itself.
const storing = new Map<string, Promise<unknown>>();

async function oneAtATime<T>(agentGaii: string, fn: () => Promise<T>): Promise<T> {
  const run = (storing.get(agentGaii) ?? Promise.resolve()).then(fn);
  // eslint-disable-next-line aimeat/no-silent-catch -- the caller of this run gets its error; the next one waits only for it to end
  const ended = run.catch(() => undefined);
  storing.set(agentGaii, ended);
  try { return await run; } finally { if (storing.get(agentGaii) === ended) storing.delete(agentGaii); }
}

/** Those that still wait. A quote stored before quotes had an end (5.0.0 and earlier) is past its hours and holds no place. */
const waiting = <T extends { createdAt: string }>(quotes: T[]): T[] => {
  const from = Date.now() - QUOTE_HOURS * 3_600_000;
  return quotes.filter(q => !(Date.parse(q.createdAt) < from));
};

/** Store a quote, or answer which limit is reached. A cancelled quote counts until it ends: its record is still there. */
export async function putQuote(storage: Storage, work: AgentWork): Promise<{ of: 'agent' | 'buyer'; waiting: number } | null> {
  return oneAtATime(work.agentGaii, async () => {
    const quotes = [WORK_TAG.agent(work.agentGaii), WORK_TAG.quote];
    const ofBuyer = waiting(await findWork(storage, [...quotes, peerTag(work.consumerGaii, work.consumerPin ?? '')]));
    if (ofBuyer.length >= QUOTES_PER_BUYER) return { of: 'buyer' as const, waiting: ofBuyer.length };
    const ofAgent = waiting(await findWork(storage, quotes));
    if (ofAgent.length >= QUOTES_PER_AGENT) return { of: 'agent' as const, waiting: ofAgent.length };
    await putWork(storage, work);
    return null;
  });
}

/** The work a buyer with no account paid for, or is paying for now, at one seller; of one offering or one agent when named. */
export async function paidWorkOfBuyer(
  storage: Storage, buyer: Buyer, at: { providerOwner: string; offeringId?: string; agentGaii?: string },
): Promise<Array<{ workId: string; createdAt: string }>> {
  const found = await Promise.all(tagsOf(buyer).map(tag => findWork(storage, [
    WORK_TAG.paid, tag, WORK_TAG.provider(at.providerOwner),
    ...(at.offeringId ? [WORK_TAG.offering(at.offeringId)] : []), ...(at.agentGaii ? [WORK_TAG.agent(at.agentGaii)] : []),
  ])));
  return found.flat().map(r => ({ workId: r.key.slice(r.key.indexOf('.') + 1), createdAt: r.createdAt }));
}

/**
 * @file src/services/exchange/internal/work-index.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which work items concern whom, without reading their values.
 *
 *   A work item holds what two parties handed each other, up to the size of a memory value each, and every
 *   list read all of them, of all accounts: 80 items of 4.5 MB took 2.6 GB for an account that had none
 *   (security review portion 98, V8-4). So each record carries tags that say who its parties are and whether
 *   it is paid (workTags), written with every change of the item. A list asks the storage for the rows with
 *   the party's tag, and a count needs no value at all.
 *
 *   An item stored before 2026-12-30 has no such tags. Its value is read once per process and its tags are
 *   kept in memory, so both parties still find it; the next change of the item stores them. Nothing is
 *   written by a read.
 * @structure WORK_NS · workKey() · WORK_TAG · peerTag() · workTags() · findWork() · readWorkRows() · forgetUntagged()
 * @usage
 *   const rows = await findWork(storage, [WORK_TAG.provider('alice')]);   // key, createdAt, byteSize; no value
 *   for await (const items of readWorkRows(storage, [WORK_TAG.provider('alice')])) …
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V8-4).
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../../../storage/interface.js';
import type { AgentWork } from '../work.js';

/** The service namespace of the work items and of the count of open ones (./work-open.ts). */
export const WORK_NS = 'exchange-work';
const PREFIX = 'xwork.';
export const workKey = (id: string): string => `${PREFIX}${id}`;

/** The tag of every work item. */
const ANY = 'exchange-work';

/** The tags a work item is found by. */
export const WORK_TAG = {
  provider: (owner: string): string => `provider:${owner}`,
  consumer: (owner: string): string => `consumer:${owner}`,
  agent: (gaii: string): string => `agent:${gaii}`,
  offering: (id: string): string => `offering:${id}`,
  /** Bought by a caller with no account, and paid for or being paid for. */
  paid: 'peer-paid',
  /** A quote for a caller with no account that nobody has paid. It ends by itself (./../work.ts QUOTE_HOURS). */
  quote: 'peer-quote',
} as const;

/** The tag of a buyer with no account: its identity and the key pin it holds (a2a/foreign.ts), '' for work without a pin. */
export const peerTag = (gaii: string, pin: string): string =>
  `peer:${createHash('sha256').update(`${gaii}|${pin}`).digest('hex').slice(0, 32)}`;

/** Is this a quote for a caller with no account that nobody has paid, or tried to pay without a clear answer? */
export function isUnpaidQuote(w: AgentWork): boolean {
  return w.consumerOwner === '' && !(w.chargedUnits > 0) && !w.paymentUnclear && (w.state === 'open' || w.state === 'cancelled');
}

/** Every tag of a work item, from what it holds now. */
export function workTags(w: AgentWork): string[] {
  const tags = [ANY, WORK_TAG.provider(w.providerOwner), WORK_TAG.agent(w.agentGaii), WORK_TAG.offering(w.offeringId)];
  if (w.consumerOwner) return [...tags, WORK_TAG.consumer(w.consumerOwner)];
  tags.push(peerTag(w.consumerGaii, w.consumerPin ?? ''));
  if (w.chargedUnits > 0 || w.state === 'paying') tags.push(WORK_TAG.paid);
  if (isUnpaidQuote(w)) tags.push(WORK_TAG.quote);
  return tags;
}

/** One work item as the storage lists it, without its value. `byteSize` is the size of the value. */
export interface WorkRow { key: string; createdAt: string; byteSize: number }
interface UntaggedRow extends WorkRow { version: number; tags: string[] }

/** Rows one read of the storage answers: values up to a memory value each, or rows without values. */
const VALUES_PER_READ = 25;
const ROWS_PER_READ = 1000;
/** How many old items are read at the same time. */
const OLD_AT_ONCE = 10;
/** How long the answer "these items have no tags" is used. An older version of the node may still write one while it is replaced. */
const UNTAGGED_MS = 60_000;

interface Untagged { at: number; rows: Map<string, UntaggedRow>; reading?: Promise<void> }
// process-local: what the storage says, read again after UNTAGGED_MS; another process reads its own.
const untaggedOf = new WeakMap<Storage, Untagged>();

const isTagged = (tags: readonly string[]): boolean => tags.some(t => t.startsWith('provider:'));

/** Find the items without tags. The value of each is read once, and again only when the item changed. */
async function refreshUntagged(storage: Storage, held: Untagged): Promise<void> {
  const found = new Map<string, UntaggedRow>();
  for (let after: string | undefined; ;) {
    const page = await storage.listMemoryMeta(WORK_NS, { prefix: PREFIX, limit: ROWS_PER_READ, ...(after ? { after } : {}) });
    const old = page.filter(r => !isTagged(r.tags));
    for (let i = 0; i < old.length; i += OLD_AT_ONCE) {
      await Promise.all(old.slice(i, i + OLD_AT_ONCE).map(async (row) => {
        const known = held.rows.get(row.key);
        if (known && known.version === row.version) { found.set(row.key, known); return; }
        const w = (await storage.getMemory(WORK_NS, row.key))?.value as AgentWork | null | undefined;
        if (!w || !w.workId) return;
        // A row from before the storage kept sizes says 0.
        const byteSize = row.byteSize || JSON.stringify(w).length;
        found.set(row.key, { key: row.key, createdAt: row.createdAt, byteSize, version: row.version, tags: workTags(w) });
      }));
    }
    const last = page.at(-1);
    if (!last || page.length < ROWS_PER_READ) break;
    after = last.key;
  }
  held.rows = found;
  held.at = Date.now();
}

async function untagged(storage: Storage, tags: readonly string[]): Promise<UntaggedRow[]> {
  let held = untaggedOf.get(storage);
  if (!held) { held = { at: 0, rows: new Map() }; untaggedOf.set(storage, held); }
  if (Date.now() - held.at >= UNTAGGED_MS) {
    const mine = held;
    mine.reading ??= refreshUntagged(storage, mine).finally(() => { mine.reading = undefined; });
    await mine.reading;
  }
  return [...held.rows.values()].filter(r => tags.every(t => r.tags.includes(t)));
}

/** An item is written with its tags now, so what was remembered of it is not used any more. */
export function forgetUntagged(storage: Storage, id: string): void {
  untaggedOf.get(storage)?.rows.delete(workKey(id));
}

/** The work items that have every one of `tags`, without their values. */
export async function findWork(storage: Storage, tags: string[]): Promise<WorkRow[]> {
  const rows = new Map<string, WorkRow>((await untagged(storage, tags)).map(r => [r.key, r]));
  for (let after: string | undefined; ;) {
    const page = await storage.listMemoryMeta(WORK_NS, { prefix: PREFIX, tags, limit: ROWS_PER_READ, ...(after ? { after } : {}) });
    for (const r of page) rows.set(r.key, r);
    const last = page.at(-1);
    if (!last || page.length < ROWS_PER_READ) return [...rows.values()];
    after = last.key;
  }
}

/** The work items that have every one of `tags`, some at a time, so a caller can drop what it does not keep. */
export async function* readWorkRows(storage: Storage, tags: string[]): AsyncGenerator<AgentWork[]> {
  const seen = new Set<string>();
  const old = await untagged(storage, tags);
  for (let i = 0; i < old.length; i += OLD_AT_ONCE) {
    const recs = await Promise.all(old.slice(i, i + OLD_AT_ONCE).map(r => storage.getMemory(WORK_NS, r.key)));
    const items: AgentWork[] = [];
    for (const rec of recs) {
      if (!rec) continue;
      seen.add(rec.key);
      items.push(rec.value as AgentWork);
    }
    yield items;
  }
  for (let after: string | undefined; ;) {
    const page = await storage.listMemory(WORK_NS, { prefix: PREFIX, tags, limit: VALUES_PER_READ, ...(after ? { after } : {}) });
    yield page.filter(r => !seen.has(r.key)).map(r => r.value as AgentWork).filter(w => w && w.workId);
    const last = page.at(-1);
    if (!last || page.length < VALUES_PER_READ) return;
    after = last.key;
  }
}

/**
 * @file src/services/federation/work/outbox.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What this node told another server and that server did not take now, sent again
 *   (federation phase 5.4). Some moves of work between two servers change nothing that waits for the
 *   other server: a rating, a dispute opened, escalated, withdrawn or ended, an offer rejected, a
 *   cancellation when a party left, and the copy of a member account's message for the person's home.
 *   When the other server does not answer, or answers with a server error, the move is kept here and
 *   the job `federation-work-outbox` sends it again, with waits that grow, for at most seven days.
 *   A refusal the same move would get again (a 4xx answer) is not sent again; it is logged.
 *
 *   EACH TRY IS SIGNED AGAIN. A receiver reads a step within five minutes of its signing and once
 *   (wire.ts), so the outbox keeps what the step says and signs it with a new id and time on each try.
 *   Every receiver takes the same move twice without a second effect, so a try whose answer was lost
 *   does no harm. A member account's copy keeps one id for every try (forward-home.ts).
 *
 *   The items are system records of this node (namespace `federation-outbox`), one per move: the work
 *   item, the other server and the move, and for a member account's copy the message itself. An
 *   account's erasure drops its copies and the words it wrote in its queued moves (purgeOutboxFor). A move
 *   that is queued, or signed for a try, after the erasure goes without the words as well (wire.ts
 *   stepAfterErasure), and the row here does not get them back (storage appendWorkStep).
 *   IN ORDER. The moves of one work item reach the other server in the order they were made: while one
 *   waits here, a later move of the same item is kept behind it (waitsInOutbox), and the job sends them
 *   oldest first, a move not taken holding back the later ones (change-prover run of phase 5.4).
 *   EACH SERVER HAS ITS OWN TURN. A round reads every item, and each other server gets at most
 *   SHARE_PER_ROUND tries of it, beside the other servers' turns; one that is away or slow holds back
 *   its own items. Messages that wait for one home stop at COPIES_KEPT: past that a copy is not kept
 *   for another try, and the message is in the member account here all the same.
 *   The namespace also holds `call.` and `act.`, the two ends' records of forwarded calls (member-act/), and
 *   `notice.`, the account notices (member-account/notice.ts); each has its own reader and writer.
 * @structure OUTBOX_NS · CALL_PREFIX · ACT_PREFIX · accountTag() · enqueueWorkStep() · enqueueMemberCopy() · waitsInOutbox() ·
 *   purgeOutboxFor() · runWorkOutbox()
 * @version-history
 *   2026-12-25 — purgeOutboxFor takes a line, so what the next holder of an erased name has waiting stays;
 *     enqueueMemberCopy answers the key of its row (security review, item 51.4b).
 *   2026-12-23 — Every page is read and each other server gets its share of a round; the copies that wait for one home are
 *     bounded; an answer is read by send.ts stepOutcome, so a 429 is tried again; an erasure clears the words about finished
 *     work too (security review portion 47, F-bad6773033, F-1a18e09b81).
 *   2026-12-23 — An account's erasure also drops the records of its forwarded calls (security review portion 46).
 *   v1.1.0 — 2026-12-15 — The moves of one item go in order; an account's erasure clears its items (change-prover run of phase 5.4).
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.4).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { MemoryRecord, Storage } from '../../../storage/interface.js';
import { logger } from '../../../utils/logger.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { ownPartyErased, signWorkStep, stepAfterErasure, withoutWords, type WorkStepBody } from './wire.js';
import { sendWorkStep, stepOutcome } from './send.js';
import { sendCopyHome } from '../member-account/internal/copy-home.js';

export const OUTBOX_NS = 'federation-outbox';
/** The home's records of forwarded calls whose end it does not know (member-act/open-calls.ts). */
export const CALL_PREFIX = 'call.';
/** The records of the calls this server ran for another server's person (member-act/act-ledger.ts). */
export const ACT_PREFIX = 'act.';
/** The tag a member account's `act.` records are found by when it is erased. */
export const accountTag = (accountGhii: string): string => `act-of:${accountGhii}`;
const KEY = 'item.';
/** The longest a move is kept for another try. */
const KEEP_MS = 7 * 24 * 3600_000;
/**
 * Waits after each failed try of the outbox: 5 min, 30 min, then every 2 hours. The first try after the
 * failed send is the next round of the job, which runs each minute.
 */
const WAITS_MS = [0, 300_000, 1_800_000, 7_200_000];

type MemberCopyArgs = { account: string; home: string; message: { id: string; senderGhii: string; subject?: string; body: string; attachments?: unknown[]; createdAt: string } };

interface OutboxItem {
  id: string;
  kind: 'work-step' | 'member-copy';
  target: string;
  step?: WorkStepBody;
  copy?: MemberCopyArgs;
  attempts: number;
  next_at: string;
  created_at: string;
}

async function put(storage: Storage, item: OutboxItem): Promise<void> {
  const now = new Date().toISOString();
  await storage.setMemory({
    key: `${KEY}${item.id}`, ownerGaii: OUTBOX_NS, value: item, visibility: 'private', tags: ['federation-outbox'],
    version: 1, createdAt: item.created_at, updatedAt: now,
  } as never);
}

const nextWait = (attempts: number): number => WAITS_MS[Math.min(attempts, WAITS_MS.length - 1)];

/** Take the words out of the move under `key`; the move stays. Answers whether it held any. */
async function dropWordsOf(storage: Storage, key: string): Promise<boolean> {
  let held = false;
  await updateRecord<OutboxItem | null>(storage, OUTBOX_NS, key, v => (v && typeof v === 'object' ? v as OutboxItem : null), cur => {
    const rest = cur?.step ? withoutWords(cur.step) : null;
    held = !!cur && !!rest && rest !== cur.step;
    return cur && rest && held ? { ...cur, step: rest } : UNCHANGED;
  }, { tag: 'federation-outbox' });
  return held;
}

/** Keep `step` for another try to `target`, without its words when the account that wrote them is erased. Never throws. */
export async function enqueueWorkStep(storage: Storage, target: string, step: WorkStepBody): Promise<void> {
  const now = Date.now();
  try {
    const id = randomUUID();
    const kept = await stepAfterErasure(storage, step);
    await put(storage, { id, kind: 'work-step', target, step: kept, attempts: 0, next_at: new Date(now).toISOString(), created_at: new Date(now).toISOString() });
    // An erasure that committed since the read may have cleared the outbox before this item was in it.
    if (await stepAfterErasure(storage, kept) !== kept) await dropWordsOf(storage, `${KEY}${id}`);
  } catch (err) {
    logger.warn('federation outbox: a move could not be kept for another try', { target, tracking_code: step.tracking_code, error: (err as Error).message });
  }
}

/** The most copies kept for one other home; a message carries up to 64 kB, and a home that is away for a week would fill the store. */
const COPIES_KEPT = 500;

/** Keep a member account's copy for another try to the person's home. Answers the key of the row, or null when none was kept. Never throws. */
export async function enqueueMemberCopy(storage: Storage, copy: MemberCopyArgs): Promise<string | null> {
  const now = Date.now();
  const target = copy.home.slice(copy.home.lastIndexOf('@') + 1);
  const copies = `copy/${target}/`;
  try {
    if (await storage.countMemory([OUTBOX_NS], { prefix: `${KEY}${copies}` }) >= COPIES_KEPT) {
      logger.warn('federation outbox: too many copies wait for this home; the message is in the member account here and is not sent again', { target, kept: COPIES_KEPT });
      return null;
    }
    const id = `${copies}${randomUUID()}`;
    await put(storage, { id, kind: 'member-copy', target, copy, attempts: 0, next_at: new Date(now).toISOString(), created_at: new Date(now).toISOString() });
    return `${KEY}${id}`;
  } catch (err) {
    logger.warn('federation outbox: a copy could not be kept for another try', { target, error: (err as Error).message });
    return null;
  }
}

const PAGE = 500;
/** Every item that waits, page by page, in the order of the keys. */
async function* outboxPages(storage: Storage): AsyncGenerator<MemoryRecord[]> {
  let after: string | undefined;
  for (;;) {
    const rows = await storage.listMemory(OUTBOX_NS, { prefix: KEY, limit: PAGE, ...(after ? { after } : {}) });
    yield rows;
    if (rows.length < PAGE) return;
    after = rows[rows.length - 1]!.key;
  }
}

/** Whether a move of work `trackingCode` waits here: a later move of the same item goes behind it, so the other server takes them in order. */
export async function waitsInOutbox(storage: Storage, trackingCode: string): Promise<boolean> {
  for await (const rows of outboxPages(storage)) {
    if (rows.some(r => (r.value as OutboxItem | null)?.step?.tracking_code === trackingCode)) return true;
  }
  return false;
}

/** The records of the erased account's forwarded calls: the ones it made from here, and the ones run here for it. A row `later` answers true for stays. */
async function purgeForwardedCalls(storage: Storage, who: ReadonlySet<string>, later: (row: MemoryRecord) => boolean): Promise<number> {
  let dropped = 0;
  let after: string | undefined;
  for (;;) {
    const rows = await storage.listMemory(OUTBOX_NS, { prefix: CALL_PREFIX, limit: 500, ...(after ? { after } : {}) });
    for (const row of rows) {
      const owner = (row.value as { owner?: unknown } | null)?.owner;
      if (typeof owner === 'string' && who.has(owner) && !later(row) && await storage.deleteMemory(OUTBOX_NS, row.key)) dropped++;
    }
    if (rows.length < 500) break;
    after = rows[rows.length - 1]!.key;
  }
  for (const id of who) {
    if (id.includes('#')) continue;
    let from: string | undefined;
    for (;;) {
      const rows = await storage.listMemory(OUTBOX_NS, { prefix: ACT_PREFIX, tags: [accountTag(id)], limit: 500, ...(from ? { after: from } : {}) });
      for (const row of rows) if (!later(row) && await storage.deleteMemory(OUTBOX_NS, row.key)) dropped++;
      if (rows.length < 500) break;
      from = rows[rows.length - 1]!.key;
    }
  }
  return dropped;
}

/**
 * An account's erasure: a member account's copy to or from `identities` is dropped, and a queued move of
 * their work keeps the move and loses the words they wrote (a rating's comment, a dispute's reason, a
 * delivery's output), so the other server still learns of it. Answers how many items changed. Never throws.
 *
 * `trackingCodes`: the work of the account with other servers, read before the account's rows were
 * rewritten (cancel.ts acrossWorkOf). A move of any other work whose party here carries an erasure's
 * pseudonym loses its words too: the cascade finds the work of an agent that was deleted before the account
 * by its name, and a list read from the agents misses it. Run it after the erasure's commit, when the
 * pseudonym is seen (security review portion 47, F-1a18e09b81).
 *
 * `writtenUpTo`: what is found by `identities` and was written later stays, because the name is free after
 * the commit and may have its next holder (services/owner/internal/erasure-sweeps.ts lineAfterCommit). Null: the
 * holder is not known, and nothing is found by name. Without it the name alone decides.
 */
export async function purgeOutboxFor(storage: Storage, identities: string[], trackingCodes: Iterable<string> = [], writtenUpTo?: string | null): Promise<number> {
  const who = new Set(writtenUpTo === null ? [] : identities);
  const line = writtenUpTo ? Date.parse(writtenUpTo) : Infinity;
  const later = (row: MemoryRecord): boolean => Date.parse(row.createdAt) > line;
  const theirs = new Set(trackingCodes);
  let changed = 0;
  try {
    for await (const rows of outboxPages(storage)) for (const row of rows) {
      const item = row.value as OutboxItem | null;
      if (item?.kind === 'member-copy' && item.copy && (who.has(item.copy.account) || who.has(item.copy.home))) {
        if (later(row)) continue;
        await storage.deleteMemory(OUTBOX_NS, row.key);
        changed++;
        continue;
      }
      const tc = item?.step?.tracking_code;
      if (!tc) continue;
      if (!theirs.has(tc)) {
        const work = await storage.getWork(tc);
        const byName = !!work && !later(row) && (who.has(work.requesterGaii) || who.has(work.providerGaii));
        if (!byName && !ownPartyErased(work)) continue;
      }
      if (await dropWordsOf(storage, row.key)) changed++;
    }
    changed += await purgeForwardedCalls(storage, who, later);
  } catch (err) {
    logger.warn('federation outbox: an erased account\'s items were not all cleared', { error: (err as Error).message });
  }
  return changed;
}

/** One try of one item: 'done' (taken, or refused for good), or 'again' (send.ts stepOutcome). */
async function tryItem(deps: { storage: Storage; config: AimeatConfig }, item: OutboxItem): Promise<'done' | 'again'> {
  if (item.kind === 'member-copy' && item.copy) {
    const out = await sendCopyHome(deps, item.copy.account, item.copy.home, item.copy.message);
    return out === 'retry' ? 'again' : 'done';
  }
  if (!item.step) return 'done';
  const signed = await signWorkStep(deps.storage, deps.config.nodeId, item.step);
  if (!signed) return 'again';
  const sent = await sendWorkStep(deps, item.target, signed);
  const outcome = stepOutcome(sent);
  if (outcome === 'again') return 'again';
  if (outcome === 'refused') {
    logger.warn('federation outbox: the other server refused a move sent again; it is not sent any more', { target: item.target, tracking_code: item.step.tracking_code, status: sent.status });
    return 'done';
  }
  await deps.storage.appendWorkStep(item.step.tracking_code, signed);
  if (sent.ok && sent.ack) await deps.storage.appendWorkStep(item.step.tracking_code, sent.ack.signed);
  return 'done';
}

/** What a round needs of an item to choose it; the item itself is read again when its turn comes. */
type Due = Pick<OutboxItem, 'target' | 'attempts' | 'created_at' | 'next_at'> & { key: string; tc?: string };

/** The most items one other server gets tried in one round; the rest is tried in the next one, a minute later. */
const SHARE_PER_ROUND = 50;
/** Tries that fail one after another before the round leaves a server alone: it is away, and each try waits for it. */
const FAILS_IN_A_ROW = 3;
/** Other servers sent to at the same time. */
const SERVERS_AT_ONCE = 8;

/**
 * The job: every page is read, and each other server gets its own turn of the round, oldest item first,
 * with at most SHARE_PER_ROUND tries. The servers are sent to beside each other, so one that is slow or
 * away holds back its own items only (security review portion 47, F-bad6773033: the first 500 keys, in
 * the order of a random id, were read, and one server's waiting items kept every other server's out). An
 * item past seven days is dropped after its last try, and logged.
 */
export async function runWorkOutbox(deps: { storage: Storage; config: AimeatConfig }): Promise<{ sent: number; kept: number; dropped: number }> {
  const out = { sent: 0, kept: 0, dropped: 0 };
  const byTarget = new Map<string, Due[]>();
  for await (const rows of outboxPages(deps.storage)) {
    for (const row of rows) {
      const item = row.value as OutboxItem | null;
      if (!item || typeof item.id !== 'string') { await deps.storage.deleteMemory(OUTBOX_NS, row.key); continue; }
      const due: Due = { key: row.key, target: String(item.target), attempts: item.attempts, created_at: String(item.created_at), next_at: item.next_at, ...(item.step ? { tc: item.step.tracking_code } : {}) };
      const list = byTarget.get(due.target);
      if (list) list.push(due); else byTarget.set(due.target, [due]);
    }
  }
  const now = Date.now();
  // A server with an item that was not tried yet goes before one whose items failed already.
  const queue = [...byTarget.values()].map(items => items.sort((a, b) => a.created_at.localeCompare(b.created_at)));
  const failedAlready = (items: Due[]): number => Math.min(...items.map(i => i.attempts || 0));
  queue.sort((a, b) => failedAlready(a) - failedAlready(b));
  const turns = async (): Promise<void> => {
    for (let items = queue.shift(); items; items = queue.shift()) await oneServersTurn(deps, items, now, out);
  };
  await Promise.all(Array.from({ length: Math.min(SERVERS_AT_ONCE, queue.length) }, turns));
  return out;
}

/** One other server's turn: its items that are due, oldest first. */
async function oneServersTurn(deps: { storage: Storage; config: AimeatConfig }, items: Due[], now: number, out: { sent: number; kept: number; dropped: number }): Promise<void> {
  // The moves of one work item go in the order they were made: one not taken holds back the later ones.
  const heldBack = new Set<string>();
  let tries = 0;
  let fails = 0;
  for (const due of items) {
    const { tc } = due;
    if (tries >= SHARE_PER_ROUND || fails >= FAILS_IN_A_ROW || (tc && heldBack.has(tc))) { out.kept++; continue; }
    if (Date.parse(due.next_at) > now) { if (tc) heldBack.add(tc); out.kept++; continue; }
    // Read again now: an erasure may have removed the item or its words while others were sent.
    const row = await deps.storage.getMemory(OUTBOX_NS, due.key);
    const item = row?.value as OutboxItem | null | undefined;
    if (!row || !item) continue;
    tries++;
    let result: 'done' | 'again';
    try {
      result = await tryItem(deps, item);
    } catch (err) {
      logger.warn('federation outbox: a try failed', { target: item.target, error: (err as Error).message });
      result = 'again';
    }
    if (result === 'done') {
      await deps.storage.deleteMemory(OUTBOX_NS, row.key);
      out.sent++;
      fails = 0;
      continue;
    }
    fails++;
    if (tc) heldBack.add(tc);
    if (now - Date.parse(item.created_at) > KEEP_MS) {
      logger.warn('federation outbox: a move was not taken in seven days and is dropped', { target: item.target, kind: item.kind, tracking_code: item.step?.tracking_code });
      await deps.storage.deleteMemory(OUTBOX_NS, row.key);
      out.dropped++;
      continue;
    }
    // On its version: another process that took the same item meanwhile is not written over.
    await updateRecord<OutboxItem | null>(deps.storage, OUTBOX_NS, row.key, v => (v && typeof v === 'object' ? v as OutboxItem : null), cur => (cur
      ? { ...cur, attempts: cur.attempts + 1, next_at: new Date(now + nextWait(cur.attempts + 1)).toISOString() }
      : UNCHANGED), { tag: 'federation-outbox' });
    out.kept++;
  }
}

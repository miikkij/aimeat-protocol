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
 *   The items are system records of this node (namespace `federation-outbox`), one per move, and
 *   name the work item, the other server and the move; nothing a person reads.
 * @structure OUTBOX_NS · enqueueWorkStep() · enqueueMemberCopy() · runWorkOutbox()
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.4).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { logger } from '../../../utils/logger.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { signWorkStep, type WorkStep } from './wire.js';
import { sendWorkStep } from './send.js';
import { sendCopyHome } from '../member-account/copy-home.js';

export const OUTBOX_NS = 'federation-outbox';
const KEY = 'item.';
/** The longest a move is kept for another try. */
const KEEP_MS = 7 * 24 * 3600_000;
/**
 * Waits after each failed try of the outbox: 5 min, 30 min, then every 2 hours. The first try after the
 * failed send is the next round of the job, which runs each minute.
 */
const WAITS_MS = [0, 300_000, 1_800_000, 7_200_000];

type StepBody = Omit<WorkStep, 'kind' | 'id' | 'from_node' | 'at'>;
type MemberCopyArgs = { account: string; home: string; message: { id: string; senderGhii: string; subject?: string; body: string; attachments?: unknown[]; createdAt: string } };

interface OutboxItem {
  id: string;
  kind: 'work-step' | 'member-copy';
  target: string;
  step?: StepBody;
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

/** Keep `step` for another try to `target`. Never throws. */
export async function enqueueWorkStep(storage: Storage, target: string, step: StepBody): Promise<void> {
  const now = Date.now();
  try {
    await put(storage, { id: randomUUID(), kind: 'work-step', target, step, attempts: 0, next_at: new Date(now).toISOString(), created_at: new Date(now).toISOString() });
  } catch (err) {
    logger.warn('federation outbox: a move could not be kept for another try', { target, tracking_code: step.tracking_code, error: (err as Error).message });
  }
}

/** Keep a member account's copy for another try to the person's home. Never throws. */
export async function enqueueMemberCopy(storage: Storage, copy: MemberCopyArgs): Promise<void> {
  const now = Date.now();
  const target = copy.home.slice(copy.home.lastIndexOf('@') + 1);
  try {
    await put(storage, { id: randomUUID(), kind: 'member-copy', target, copy, attempts: 0, next_at: new Date(now).toISOString(), created_at: new Date(now).toISOString() });
  } catch (err) {
    logger.warn('federation outbox: a copy could not be kept for another try', { target, error: (err as Error).message });
  }
}

/** One try of one item: 'done' (taken, or refused for good), or 'again'. */
async function tryItem(deps: { storage: Storage; config: AimeatConfig }, item: OutboxItem): Promise<'done' | 'again'> {
  if (item.kind === 'member-copy' && item.copy) {
    const out = await sendCopyHome(deps, item.copy.account, item.copy.home, item.copy.message);
    return out === 'retry' ? 'again' : 'done';
  }
  if (!item.step) return 'done';
  const signed = await signWorkStep(deps.storage, deps.config.nodeId, item.step);
  if (!signed) return 'again';
  const sent = await sendWorkStep(deps, item.target, signed);
  if (!sent.ok) return sent.code === 'POLICY_DENIED' && sent.status === 403 ? 'done' : 'again';
  if (sent.status >= 500) return 'again';
  if (sent.status >= 300 || !sent.ack) {
    logger.warn('federation outbox: the other server refused a move sent again; it is not sent any more', { target: item.target, tracking_code: item.step.tracking_code, status: sent.status });
    return 'done';
  }
  await deps.storage.appendWorkStep(item.step.tracking_code, signed);
  await deps.storage.appendWorkStep(item.step.tracking_code, sent.ack.signed);
  return 'done';
}

/** The job: every item that is due is tried once; an item past seven days is dropped and logged. */
export async function runWorkOutbox(deps: { storage: Storage; config: AimeatConfig }): Promise<{ sent: number; kept: number; dropped: number }> {
  const out = { sent: 0, kept: 0, dropped: 0 };
  const rows = await deps.storage.listMemory(OUTBOX_NS, { prefix: KEY, limit: 500 });
  const now = Date.now();
  for (const row of rows) {
    const item = row.value as OutboxItem | null;
    if (!item || typeof item.id !== 'string') { await deps.storage.deleteMemory(OUTBOX_NS, row.key); continue; }
    if (Date.parse(item.next_at) > now) { out.kept++; continue; }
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
      continue;
    }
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
  return out;
}

/**
 * @file src/services/federation/member-act/act-ledger.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the server that runs a forwarded call keeps of it, for a call that can pace or
 *   charge money: that it was taken, and the receipt it ended with (security review portion 46).
 *
 *   ONCE PER REQUEST ID (takeCall). The signature's nonce stops a copy of one request; this stops a second
 *   request with the same id, so a call the home asks about again never runs twice.
 *
 *   THE RECEIPT LATER (receiptOf). A home that stopped waiting asks with POST /v1/federation/act/receipt how
 *   the call ended: `done` with the receipt signed when it ran, `running`, or `unknown` when a call with that
 *   id was never taken from that home. Only the home that sent the call is answered.
 *
 *   A STOP IN THE MIDDLE (repairStoppedCalls). This process can stop while a call runs, with the home's hold
 *   still lent to the member account and counted against the home. A call that has been running far longer
 *   than any call may is closed by the outbox job: what the member account still holds of the loan goes back,
 *   and a receipt says what was used, so the home settles by it.
 *
 *   Records: namespace `federation-outbox` (work/outbox.ts), `act.<home server>.<request id>`, kept eight
 *   days, one more than a home asks. They name the person and go with the member account's erasure
 *   (purgeOutboxFor, by the tag of the account).
 * @structure takeCall() · keepReceipt() · receiptOf() · repairStoppedCalls()
 * @usage if (!await takeCall(storage, act)) refuse(409); … await keepReceipt(storage, home, receipt);
 * @version-history
 *   v1.0.1 — 2027-01-02 — A stopped call whose account is busy in another process is closed by a later run (Core 2027-01 FED-52).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 46, F-e8f42fc428 and the lead of pacing.ts).
 */
import type { AimeatConfig } from '../../../config.js';
import type { MemoryRecord, Storage } from '../../../storage/interface.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { logger } from '../../../utils/logger.js';
import { ACT_PREFIX, OUTBOX_NS, accountTag } from '../work/outbox.js';
import { returnLeftHold } from './pacing.js';
import { inputHash, signReceipt, type ActReceipt } from './wire.js';

const KEEP_HOURS = 8 * 24;
/** A call still marked as running after this long was cut off by a stop of the process that ran it. */
const STOPPED_AFTER_MS = 30 * 60_000;

interface RunningCall {
  state: 'running';
  request_id: string; home: string; account: string; ghii: string; agent: string; tool: string;
  hold: number; day: string; at: string;
}
interface DoneCall { state: 'done'; account: string; receipt: ActReceipt }
type LedgerCall = RunningCall | DoneCall;

const parse = (v: unknown): LedgerCall | null => {
  const s = (v as { state?: unknown } | null)?.state;
  return s === 'running' || s === 'done' ? v as LedgerCall : null;
};
const keyOf = (home: string, requestId: string): string => `${ACT_PREFIX}${home}.${requestId}`;
/** The tag of a call that has not ended, so the job reads those alone. */
const RUNNING_TAG = 'act-running';

/** Mark the call as taken; false when a call with its id was taken from that home before. */
export async function takeCall(storage: Storage, c: Omit<RunningCall, 'state' | 'at'>): Promise<boolean> {
  const at = new Date().toISOString();
  const value: RunningCall = { ...c, state: 'running', at };
  const record: MemoryRecord = {
    key: keyOf(c.home, c.request_id), ownerGaii: OUTBOX_NS, value, visibility: 'private',
    tags: ['federation-act', RUNNING_TAG, accountTag(c.account)], ttlHours: KEEP_HOURS, version: 1, createdAt: at, updatedAt: at,
  };
  return await storage.createMemoryIfAbsent(record) !== null;
}

/** Keep how the call ended. The first receipt stays: a second one is never written over it. */
export async function keepReceipt(storage: Storage, home: string, account: string, receipt: ActReceipt): Promise<void> {
  await updateRecord<LedgerCall | null>(storage, OUTBOX_NS, keyOf(home, receipt.request_id), parse,
    cur => (cur?.state === 'running' ? { state: 'done', account, receipt } : UNCHANGED),
    { tag: 'federation-act', tags: ['federation-act', accountTag(account)], ttlHours: KEEP_HOURS });
}

/** How the call `requestId` of the server `home` ended here. */
export async function receiptOf(storage: Storage, home: string, requestId: string): Promise<{ state: 'done'; receipt: ActReceipt } | { state: 'running' | 'unknown' }> {
  const call = parse((await storage.getMemory(OUTBOX_NS, keyOf(home, requestId)))?.value);
  if (!call) return { state: 'unknown' };
  return call.state === 'done' ? { state: 'done', receipt: call.receipt } : { state: 'running' };
}

/** The job: close the calls a stop of the process cut off. Answers how many were closed. */
export async function repairStoppedCalls(deps: { storage: Storage; config: AimeatConfig }): Promise<number> {
  const { storage, config } = deps;
  const before = Date.now() - STOPPED_AFTER_MS;
  let closed = 0;
  let after: string | undefined;
  for (;;) {
    const rows = await storage.listMemory(OUTBOX_NS, { prefix: ACT_PREFIX, tags: [RUNNING_TAG], limit: 500, ...(after ? { after } : {}) });
    for (const row of rows) {
      const call = parse(row.value);
      if (call?.state !== 'running' || Date.parse(call.at) > before) continue;
      const key = await storage.getNodeKey();
      if (!key?.privateKey) return closed;
      // One process closes it: the one whose write of a new time lands. If that process stops too, the next
      // run after the same wait takes it, and returnLeftHold gives nothing back a second time.
      const now = new Date().toISOString();
      if (!await storage.setMemoryIfVersion({ ...row, value: { ...call, at: now }, version: row.version + 1, updatedAt: now }, row.version)) continue;
      const error = { code: 'CALL_INTERRUPTED', message: `${config.nodeId} stopped while the call ran.` };
      const used = await returnLeftHold(storage, { accountGhii: call.account, home: call.home, hold: call.hold, requestId: call.request_id, day: call.day });
      if (used === null) continue;   // Another call of the account runs; a later run closes this one.
      const receipt = await signReceipt(key.privateKey, {
        request_id: call.request_id, node: config.nodeId, home: call.home, ghii: call.ghii, agent: call.agent, tool: call.tool,
        status: 500, result_hash: inputHash(error), at: new Date().toISOString(), ...(call.hold > 0 ? { paced: used } : {}),
      });
      await keepReceipt(storage, call.home, call.account, receipt);
      logger.warn('A forwarded call was cut off by a stop of this server and is closed now', { home: call.home, tool: call.tool, used });
      closed++;
    }
    if (rows.length < 500) return closed;
    after = rows[rows.length - 1]!.key;
  }
}

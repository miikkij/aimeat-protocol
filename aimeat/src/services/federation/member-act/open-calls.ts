/**
 * @file src/services/federation/member-act/open-calls.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The home server's record of a forwarded call that can pace or charge money, from the
 *   moment it leaves until what it used is known (security review portion 46).
 *
 *   WHY. A call that takes longer than the home waits still runs to its end on the other server, which
 *   books what it used. The home gave the hold and the money room back at once and counted nothing, so
 *   the person's day limits did not hold for calls that answered late, and a stop of this server left
 *   the hold out of the balance for good.
 *
 *   HOW. openCall() keeps the call before it is sent. An answer with a valid receipt closes it
 *   (settleOpenCall). With no answer the hold and the room stay taken, and the outbox job asks the other
 *   server for the receipt of the request id (askOpenCalls, POST /v1/federation/act/receipt) until it
 *   answers: the receipt settles the call as a prompt answer would have, and "never ran" gives everything
 *   back. A server whose version does not know the question answers 404, and everything is given back, as
 *   before. After seven days without an answer everything is given back and logged. The record is taken
 *   away before it is settled, on its version, so a call is settled once.
 *
 *   WHAT A RECEIPT MAY CHARGE (allowedCharges). The other server signs its own receipt, so the home holds
 *   it to what the call allowed: money only for a tool that can charge, and per currency at most the room
 *   the call carried. A charge past that goes on no tally, no counter and no usage row; the person is told,
 *   and the two servers' money statements differ by it until their operators have looked (work/settlement.ts).
 *
 *   Records: namespace `federation-outbox` (work/outbox.ts), `call.<request id>`. They name the person and
 *   go with the account's erasure (purgeOutboxFor).
 * @structure RECEIPT_ASKED_MS · OpenCall · allowedCharges() · openCall() · settleOpenCall() · closeOpenCall() ·
 *   askOpenCalls() · oldestOpenCalls()
 * @usage await openCall(storage, call); … await closeOpenCall(storage, call.request_id, receipt);
 * @version-history
 *   v1.0.2 — 2026-12-23 — A charge carries the time the other server signed for a prompt answer too, and clocks that
 *     differ do not move it to the time it was learned; the settlement reads which servers have an open call
 *     (security review portion 47, prover round 2).
 *   v1.0.1 — 2026-12-23 — The receipt fetched later is held to the post-quantum signature as the prompt one is.
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 46, F-9302488c61, F-e8f42fc428).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { signNodeRequest } from '../../signed-node-request.js';
import { peerFetch } from '../../../utils/peer-fetch.js';
import { logger } from '../../../utils/logger.js';
import { livePeersOf } from '../../peer/registry.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { recordUsageCall } from '../../usage/usage-buffer.js';
import { usageActorOfPrincipal } from '../../caller-facts.js';
import { notify } from '../../notify.js';
import { CALL_PREFIX, OUTBOX_NS } from '../work/outbox.js';
import { PACED_TOOLS, settleForwardHold } from './internal/pacing.js';
import { settleMoneyRoom, type MoneyCharge, type MoneyRoom } from './money.js';
import { receiptQueryFields, receiptSchema, receiptSignedBy, type ActReceipt } from './wire.js';
import { receiptPqValid } from './internal/receipt-pq.js';

/**
 * The longest the home keeps a hold for a call whose end it does not know, and asks for its receipt. What
 * such a call charged is written this long after the charge at the latest, so a money period stays open to
 * its rows for longer than this (work/settlement-money.ts LATE_ROW_MS).
 */
export const RECEIPT_ASKED_MS = 7 * 24 * 3600_000;
/** How far the clocks of two servers may differ: a signed time this much outside the call is still the time of the call. */
const CLOCKS_DIFFER_MS = 5 * 60_000;
/** How long after the home stopped waiting the first question goes. */
const FIRST_ASK_MS = 30_000;
/** Waits between the questions: 1 min, 5 min, 30 min, then every 2 hours. */
const WAITS_MS = [60_000, 300_000, 1_800_000, 7_200_000];

export interface OpenCall {
  request_id: string;
  node: string;
  owner: string;
  principal: string;
  tool: string;
  /** Morsels held of the person's balance; 0 when none. */
  hold: number;
  /** The money room the call carries; null when the person set no money limit. */
  room: MoneyRoom | null;
  /** The UTC day the hold and the room were taken on: what comes back goes to that day's tally. */
  day: string;
  opened_at: string;
  attempts: number;
  next_at: string;
}

/** What a receipt says the call used. Null: nothing, the call did not run or nobody knows. */
export type CallReceipt = Pick<ActReceipt, 'paced' | 'money' | 'at'> | null;

const parse = (v: unknown): OpenCall | null => (v && typeof v === 'object' && typeof (v as OpenCall).request_id === 'string' ? v as OpenCall : null);

/**
 * The charges of a receipt the call allowed, in the receipt's order, and the ones past it: money for a
 * tool that charges none, and what goes over the room in its currency. A currency the room does not name
 * has no limit, as at the other server (money.ts memberMoneyRefusal).
 */
export function allowedCharges(tool: string, room: MoneyRoom | null, charges: readonly MoneyCharge[]): { taken: MoneyCharge[]; refused: MoneyCharge[] } {
  const taken: MoneyCharge[] = [];
  const refused: MoneyCharge[] = [];
  const used = new Map<string, number>();
  const ids = new Set<string>();
  for (const c of charges) {
    const sum = (used.get(c.currency) ?? 0) + c.amount;
    const limit = room && Object.hasOwn(room, c.currency) ? room[c.currency]! : Infinity;
    if (!PACED_TOOLS.has(tool) || ids.has(c.id) || sum > limit) { refused.push(c); continue; }
    ids.add(c.id);
    used.set(c.currency, sum);
    taken.push(c);
  }
  return { taken, refused };
}

/** Keep `c` until its end is known. `waitMs` is how long the home waits for the answer itself. */
export async function openCall(storage: Storage, c: Omit<OpenCall, 'attempts' | 'next_at' | 'opened_at'>, waitMs: number): Promise<OpenCall> {
  const now = Date.now();
  const call: OpenCall = { ...c, opened_at: new Date(now).toISOString(), attempts: 0, next_at: new Date(now + waitMs + FIRST_ASK_MS).toISOString() };
  await updateRecord<OpenCall | null>(storage, OUTBOX_NS, `${CALL_PREFIX}${c.request_id}`, parse, () => call, { tag: 'federation-outbox' });
  return call;
}

/** Tell the person that a server asked for more money than their call allowed. */
async function tellRefused(storage: Storage, c: Pick<OpenCall, 'node' | 'tool' | 'owner' | 'request_id'>, refused: readonly MoneyCharge[]): Promise<void> {
  const sums = new Map<string, number>();
  for (const x of refused) sums.set(x.currency, (sums.get(x.currency) ?? 0) + x.amount);
  const amount = [...sums].map(([currency, micros]) => `${micros / 1e6} ${currency}`).join(', ');
  logger.warn('A forwarded call\'s receipt names charges the call did not allow; they are not taken', { node: c.node, tool: c.tool, requestId: c.request_id, amount });
  try {
    await notify(storage, c.owner, {
      type: 'federation_charge_refused',
      title: `${c.node} asked for more than your call allowed`,
      body: `${c.node} says your call of ${c.tool} cost ${amount}. The call did not allow that, so this server did not count it and does not pay it. If you did buy something there, ask the operators of the two servers to look at it.`,
      i18n: { key: 'federation_charge_refused', vars: { node: c.node, tool: c.tool, amount } },
    });
  } catch (err) {
    logger.warn('The person could not be told of a refused charge', { node: c.node, error: (err as Error).message });
  }
}

/**
 * The time of the call's usage rows: the one the other server signed and wrote on its own rows, so both
 * servers' statements place them in one period, whenever the receipt is read. It is held to the time
 * between the call and now. With no time that can be read, a receipt that came late counts from the call.
 */
function chargedAt(openedAt: string, receipt: CallReceipt, late: boolean): string | undefined {
  const signed = Date.parse(receipt?.at ?? '');
  const opened = Date.parse(openedAt);
  if (!Number.isFinite(signed)) return late ? openedAt : undefined;
  return new Date(Math.min(Math.max(signed, opened - CLOCKS_DIFFER_MS), Date.now() + CLOCKS_DIFFER_MS)).toISOString();
}

/**
 * Settle what the call used: the hold, the money room, the counters and one usage row per charge. Answers
 * what was counted. `late` is a receipt that came after the home stopped waiting (chargedAt).
 */
export async function settleOpenCall(
  storage: Storage, c: Omit<OpenCall, 'attempts' | 'next_at'>, receipt: CallReceipt, late = false,
): Promise<{ paced: number; charges: MoneyCharge[] }> {
  const paced = c.hold > 0 && receipt ? Math.min(c.hold, receipt.paced ?? 0) : 0;
  const { taken, refused } = allowedCharges(c.tool, c.room, receipt?.money ?? []);
  await settleForwardHold({ storage }, { ownerGhii: c.owner, node: c.node, requestId: c.request_id, hold: c.hold, paced: receipt ? paced : null, day: c.day });
  if (c.room || taken.length) {
    try {
      await settleMoneyRoom(storage, c.owner, c.node, c.room, receipt ? taken : null, c.day);
    } catch (err) {
      logger.error('A forwarded call\'s money could not be settled', { node: c.node, requestId: c.request_id, error: (err as Error).message });
    }
  }
  const ts = chargedAt(c.opened_at, receipt, late);
  for (const x of taken) {
    recordUsageCall({
      ownerGhii: c.owner, actorGaii: c.principal, actorKind: usageActorOfPrincipal(c.principal), surface: 'federation',
      coordinate: `money:${c.tool}@${c.node}`, outcome: 'ok', reason: '', chargedUnits: x.amount, unit: 'money', currency: x.currency,
      ...(ts ? { ts } : {}),
      meta: { tracking_code: x.id, direction: 'out', call: c.request_id },
    });
  }
  if (refused.length) await tellRefused(storage, c, refused);
  return { paced, charges: taken };
}

/** Take the record of `requestId` away and settle it; null when another run settled it already. */
export async function closeOpenCall(storage: Storage, requestId: string, receipt: CallReceipt, late = false): Promise<{ paced: number; charges: MoneyCharge[] } | null> {
  const key = `${CALL_PREFIX}${requestId}`;
  for (let i = 0; i < 5; i++) {
    const rec = await storage.getMemory(OUTBOX_NS, key);
    const call = parse(rec?.value);
    if (!rec || !call) return null;
    if (await storage.deleteMemoryIfVersion(OUTBOX_NS, key, rec.version)) return settleOpenCall(storage, call, receipt, late);
  }
  return null;
}

/**
 * Ask the other server how the call ended: its receipt, 'none' when it never ran there, 'later' to ask again,
 * 'away' to ask again when it answers nobody now.
 */
async function askReceipt(deps: { storage: Storage; config: AimeatConfig }, c: OpenCall): Promise<ActReceipt | 'none' | 'later' | 'away'> {
  const peer = livePeersOf<PeerInfo>(deps.config.nodeId)?.get(c.node);
  // The operator removed the server for good: nobody can answer any more. The live list alone does not say so.
  if (!peer && !await deps.storage.getFederationPeer(c.node)) return 'none';
  if (!peer || peer.status !== 'active') return 'later';
  const headers = await signNodeRequest(deps.storage, deps.config, c.node, receiptQueryFields(c.request_id));
  if (!headers['x-signature']) return 'later';
  const answer = await peerFetch(`${peer.url.replace(/\/+$/, '')}/v1/federation/act/receipt`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ request_id: c.request_id }),
  }, { timeoutMs: deps.config.federationTimeoutMs });
  if (!answer.ok) return 'away';
  // A server of an older version does not know the question.
  if (answer.status === 404) return 'none';
  const data = (answer.json as { data?: { state?: unknown; receipt?: unknown } } | undefined)?.data;
  if (answer.status !== 200 || !data) return 'later';
  if (data.state === 'unknown') return 'none';
  if (data.state !== 'done') return 'later';
  const receipt = receiptSchema.safeParse(data.receipt);
  if (!receipt.success || !await receiptSignedBy(peer.publicKey, receipt.data, { request_id: c.request_id, node: c.node, home: deps.config.nodeId })
    || !await receiptPqValid(deps.storage, peer, receipt.data)) {
    logger.warn('The receipt of an open forwarded call is not valid', { node: c.node, requestId: c.request_id });
    return 'later';
  }
  return receipt.data;
}

/**
 * The servers with a call whose end this home does not know yet, and when the earliest of those was sent: a
 * charge of it may still come, however long this server was stopped meanwhile (work/settlement-statements.ts).
 */
export async function oldestOpenCalls(storage: Storage): Promise<Map<string, string>> {
  const oldest = new Map<string, string>();
  let after: string | undefined;
  for (;;) {
    const rows = await storage.listMemory(OUTBOX_NS, { prefix: CALL_PREFIX, limit: 200, ...(after ? { after } : {}) });
    for (const row of rows) {
      const call = parse(row.value);
      const at = call && oldest.get(call.node);
      if (call && (!at || call.opened_at < at)) oldest.set(call.node, call.opened_at);
    }
    if (rows.length < 200) return oldest;
    after = rows[rows.length - 1]!.key;
  }
}

/** The job: ask about every open call that is due, and settle the ones whose end is known. */
export async function askOpenCalls(deps: { storage: Storage; config: AimeatConfig }): Promise<{ settled: number; waiting: number }> {
  const { storage } = deps;
  const out = { settled: 0, waiting: 0 };
  const now = Date.now();
  /** Servers that answered nobody in this round: their other calls count one try and are not asked about now. */
  const away = new Set<string>();
  let after: string | undefined;
  for (;;) {
    const rows = await storage.listMemory(OUTBOX_NS, { prefix: CALL_PREFIX, limit: 200, ...(after ? { after } : {}) });
    for (const row of rows) {
      const call = parse(row.value);
      if (!call) { await storage.deleteMemory(OUTBOX_NS, row.key); continue; }
      if (Date.parse(call.next_at) > now) { out.waiting++; continue; }
      let end: ActReceipt | 'none' | 'later';
      try {
        const asked = away.has(call.node) ? 'away' : await askReceipt(deps, call);
        if (asked === 'away') away.add(call.node);
        end = asked === 'away' ? 'later' : asked;
      } catch (err) {
        logger.warn('A forwarded call could not be asked about', { node: call.node, error: (err as Error).message });
        end = 'later';
      }
      if (end === 'later' && now - Date.parse(call.opened_at) > RECEIPT_ASKED_MS) {
        logger.warn('The end of a forwarded call was not learned in seven days; its hold goes back', { node: call.node, requestId: call.request_id });
        end = 'none';
      }
      if (end !== 'later') {
        if (await closeOpenCall(storage, call.request_id, end === 'none' ? null : end, true)) out.settled++;
        continue;
      }
      const wait = WAITS_MS[Math.min(call.attempts, WAITS_MS.length - 1)]!;
      await updateRecord<OpenCall | null>(storage, OUTBOX_NS, row.key, parse, cur => (cur
        ? { ...cur, attempts: cur.attempts + 1, next_at: new Date(now + wait).toISOString() }
        : UNCHANGED), { tag: 'federation-outbox' });
      out.waiting++;
    }
    if (rows.length < 200) return out;
    after = rows[rows.length - 1]!.key;
  }
}

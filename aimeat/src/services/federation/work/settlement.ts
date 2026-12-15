/**
 * @file src/services/federation/work/settlement.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The daily settlement of two servers that work for each other (federation phase 5.4,
 *   decisions V10 and V11 of 2026-12-14). Work between two servers leaves each with its own lines: the
 *   requester's home records the toll as owed to the provider's server (`federation_work_out`), and the
 *   provider's server credits the provider against the home (`federation_work_earned`), within its
 *   daily ceiling. Once a day the two put those lines side by side and both sign one settlement.
 *
 *   ONE SERVER PROPOSES. Of a pair, the server whose node id sorts first proposes; the other answers.
 *   The proposal lists every finished item of work between the two that no settlement took in yet
 *   (delivered, rated, or with its dispute resolved; an open dispute waits), each with its toll, what
 *   a dispute returned or burned, and which server owes it, and the net. The answering server reads
 *   every item from its own rows: the same item, the same toll, the same refund, the other side of it,
 *   and the same net. When all of it agrees, it marks the items settled and signs its acknowledgement;
 *   the proposer marks them on that acknowledgement. When anything differs, nothing is settled, the
 *   answer names what differs, and both keep the two views for their operators. An item finished after
 *   the proposer listed is taken in the next day.
 *
 *   MORSELS DO NOT MOVE HERE. Morsels pace use and are not money: the toll left the requester's escrow
 *   at delivery, and the provider was credited within the ceiling. The settlement is the record both
 *   servers signed that their books of each other agree, and the net each owes in morsels.
 *
 *   MONEY. At the end of a period (30 days, or what the network agreement names), the settlement also
 *   carries a money statement: every usage between the two servers metered in money, with what each
 *   server's parties owe the other's, per currency. Money is not moved: the creditor's operator
 *   invoices on the statement (aimeat_finance_invoice). Until money is metered between two servers the
 *   statement has no rows, and none is made.
 *
 *   A DISPUTE AFTER THE SETTLEMENT. Work can be disputed after a settlement took it in. When the dispute
 *   gives part of the toll back, both servers take the item out of its settlement again
 *   (reopenWorkSettlement, dispute.ts), and the next settlement lists it as a correction: it names the
 *   earlier settlement (`settled_before`) and counts only the refund, the other way.
 *
 *   A LOST ACKNOWLEDGEMENT. The proposal waits under `work.pending.<other server>` until it is answered.
 *   When the answer does not arrive, the next round signs the same proposal again (a step is single use,
 *   so it is a new step with the same settlement id and body), and the answering server, which may have
 *   settled it already, acknowledges again what it holds, when the body is the same. A disagreement
 *   ends the wait, and the next round lists afresh.
 *
 *   Records: system namespace `federation-settlement`, one record per other server and month,
 *   `work.<other server>.<YYYY-MM>`, holding that month's settlements with both signed steps, and the
 *   last 31 disagreements with both views. They are the bookkeeping of the two servers and hold no
 *   person's identity (tracking codes, tolls and node ids), so nothing deletes them.
 * @structure settlementTermsOf() · periodOf() · proposeSettlement() · runWorkSettlement() · receiveSettlement() · listWorkSettlements()
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.4).
 */
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage, SignedWorkStep, WorkRecord } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { success, error } from '../../../middleware/envelope.js';
import { logger } from '../../../utils/logger.js';
import { emitChange } from '../../event-bus.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { NS_SETTLEMENT } from '../../settlement-ceiling.js';
import { listMemberships } from '../network/store.js';
import { usableAgreements } from '../network/agreement-member.js';
import { ackFor, signWorkStep, type MoneyRow, type SettlementBody, type SettlementItem, type WorkStep } from './wire.js';
import { sendWorkStep } from './send.js';

type Deps = { storage: Storage; config: AimeatConfig; peers?: ReadonlyMap<string, PeerInfo> };
type Answer = { status: number; body: unknown };

/** The statuses of finished work a settlement takes in; an open dispute waits for its end. */
export const SETTLED_STATUSES = ['delivered', 'rated', 'settled'] as const;
const DAY_MS = 86_400_000;
const DEFAULT_PERIOD_DAYS = 30;

/** The settlement terms between this server and the other side of work under agreement `agreementId`. */
export async function settlementTermsOf(storage: Storage, agreementId?: string): Promise<{ period_days: number; cap_morsels?: number }> {
  if (agreementId) {
    for (const m of await listMemberships(storage)) {
      const a = (await usableAgreements(m)).find(x => x.id === agreementId);
      if (a?.document.settlement) return a.document.settlement;
    }
  }
  return { period_days: DEFAULT_PERIOD_DAYS };
}

/** The period of `days` days that holds `now`, counted from 1970-01-01 UTC, and whether one ended today. */
export function periodOf(days: number, now = Date.now()): { start: string; end: string; previousStart: string; endedToday: boolean } {
  const day = Math.floor(now / DAY_MS);
  const startDay = day - (day % days);
  return {
    start: new Date(startDay * DAY_MS).toISOString(),
    end: new Date((startDay + days) * DAY_MS).toISOString(),
    previousStart: new Date((startDay - days) * DAY_MS).toISOString(),
    endedToday: day % days === 0,
  };
}

/** What a dispute of `w` gave back to the requester or burned: it comes off the toll owed. */
async function refundedOf(storage: Storage, w: WorkRecord): Promise<number> {
  if (w.status !== 'settled') return 0;
  const d = await storage.getDisputeByTrackingCode(w.trackingCode);
  const dist = d?.ruling?.distribution;
  return Math.max(0, (dist?.toRequester ?? 0) + (dist?.burned ?? 0));
}

/** What an item adds to the debt it names: the toll less its refund, or for a correction only the refund, back. */
export const dueOf = (i: SettlementItem): number => (i.settled_before ? -i.refunded : Math.max(0, i.toll - i.refunded));

/** This server's items with `peer`, written as `owed_by` from the view of a step this server sends. */
async function ownItems(storage: Storage, peer: string): Promise<{ items: SettlementItem[]; net: number }> {
  const rows = await storage.listUnsettledFederatedWork(SETTLED_STATUSES, peer);
  const items: SettlementItem[] = [];
  let net = 0;
  for (const w of rows) {
    // This server is the requester's home: its people owe the toll, so the sender ('from') owes.
    const owedBy = w.federation?.side === 'requester' ? 'from' as const : 'to' as const;
    const refunded = await refundedOf(storage, w);
    const item: SettlementItem = { tracking_code: w.trackingCode, owed_by: owedBy, toll: w.cost.toll ?? 0, refunded, ...(w.federation?.settledBefore ? { settled_before: w.federation.settledBefore } : {}) };
    items.push(item);
    net += owedBy === 'to' ? dueOf(item) : -dueOf(item);
  }
  return { items, net };
}

/** The money rows of usage between this server and `peer` in [from, to), from the view of a step this server sends. */
async function moneyRows(storage: Storage, peer: string, from: string, to: string): Promise<MoneyRow[]> {
  const calls = await storage.listUsageCalls({ surface: 'federation', from, to, limit: 5000 });
  return calls
    .filter(c => c.unit === 'money' && c.chargedUnits > 0 && c.coordinate.endsWith(`@${peer}`) && c.ts < to)
    .map(c => {
      const meta = (c.meta ?? {}) as { request_id?: unknown; tracking_code?: unknown; direction?: unknown };
      const id = typeof meta.request_id === 'string' ? meta.request_id : typeof meta.tracking_code === 'string' ? meta.tracking_code : c.id;
      // A use this server's party made at the other server ('out') is owed by this server.
      return { id, owed_by: meta.direction === 'out' ? 'from' as const : 'to' as const, amount: c.chargedUnits, currency: c.currency || 'EUR' };
    });
}

/** Per currency, what the receiver of a step owes its sender. */
function moneyNet(rows: MoneyRow[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows) out[r.currency] = (out[r.currency] ?? 0) + (r.owed_by === 'to' ? r.amount : -r.amount);
  return out;
}

/** The same body seen from the other server: every `owed_by` turned, and the nets negated. */
function turned(b: SettlementBody): SettlementBody {
  const flip = (o: 'from' | 'to') => (o === 'from' ? 'to' as const : 'from' as const);
  return {
    items: b.items.map(i => ({ ...i, owed_by: flip(i.owed_by) })),
    net: -b.net,
    ...(b.money ? { money: { ...b.money, rows: b.money.rows.map(r => ({ ...r, owed_by: flip(r.owed_by) })), net: Object.fromEntries(Object.entries(b.money.net).map(([k, v]) => [k, -v])) } } : {}),
  };
}

/** A settlement as one server keeps it: `net` and `money` from this server's view, and both signed steps. */
interface KeptSettlement {
  id: string; at: string; proposed_by: string; items: number; net: number;
  money?: { period_start: string; period_end: string; rows: number; net: Record<string, number> };
  /** The proposal as its server signed it, then the answering server's ack. */
  steps: SignedWorkStep[];
}
interface MonthRecord {
  peer: string; month: string; settlements: KeptSettlement[];
  mismatches: Array<{ at: string; ours: SettlementBody; theirs: unknown }>;
}
interface PendingProposal { id: string; at: string; body: SettlementBody }

/** At most this many items in one proposal; the rest goes in the next round. */
const MAX_ITEMS = 5000;
const KEPT_MISMATCHES = 31;
const monthOfId = (id: string) => id.slice(3, 10);
const monthKey = (peer: string, month: string) => `work.${peer}.${month}`;
const pendingKey = (peer: string) => `work.pending.${peer}`;
const TAG = 'federation-work-settlement';

const parseMonth = (peer: string, month: string) => (v: unknown): MonthRecord => {
  const r = v as Partial<MonthRecord> | null;
  return { peer, month, settlements: Array.isArray(r?.settlements) ? r.settlements : [], mismatches: Array.isArray(r?.mismatches) ? r.mismatches : [] };
};
const parsePending = (v: unknown): PendingProposal | null => {
  const p = v as Partial<PendingProposal> | null;
  return p && typeof p.id === 'string' && typeof p.at === 'string' && p.body && Array.isArray(p.body.items) ? p as PendingProposal : null;
};

/** The body a kept settlement's proposal carried, as its proposer signed it. */
function proposedBody(k: KeptSettlement): SettlementBody | null {
  try {
    return (JSON.parse(k.steps[0]?.text ?? 'null') as WorkStep | null)?.settlement ?? null;
  } catch (err) {
    // The text was signed and read once, so this is a damaged record: the caller then refuses the same id.
    logger.warn('Work settlement: a kept proposal could not be read', { id: k.id, error: (err as Error).message });
    return null;
  }
}

async function keepSettlement(storage: Storage, peer: string, id: string, proposedBy: string, view: SettlementBody, steps: SignedWorkStep[]): Promise<void> {
  const month = monthOfId(id);
  const kept: KeptSettlement = {
    id, at: new Date().toISOString(), proposed_by: proposedBy, items: view.items.length, net: view.net,
    ...(view.money ? { money: { period_start: view.money.period_start, period_end: view.money.period_end, rows: view.money.rows.length, net: view.money.net } } : {}),
    steps,
  };
  await updateRecord(storage, NS_SETTLEMENT, monthKey(peer, month), parseMonth(peer, month),
    cur => (cur.settlements.some(s => s.id === id) ? UNCHANGED : { ...cur, settlements: [...cur.settlements, kept] }), { tag: TAG });
}

async function keptSettlement(storage: Storage, peer: string, id: string): Promise<KeptSettlement | null> {
  const month = monthOfId(id);
  const rec = await storage.getMemory(NS_SETTLEMENT, monthKey(peer, month));
  return parseMonth(peer, month)(rec?.value).settlements.find(s => s.id === id) ?? null;
}

/** Whether a settlement with `peer` already carried the money statement of the period starting `periodStart`. */
async function moneyStated(storage: Storage, peer: string, periodStart: string, periodEnd: string): Promise<boolean> {
  const months = [...new Set([periodEnd.slice(0, 7), new Date().toISOString().slice(0, 7)])];
  for (const month of months) {
    const rec = await storage.getMemory(NS_SETTLEMENT, monthKey(peer, month));
    if (parseMonth(peer, month)(rec?.value).settlements.some(s => s.money?.period_start === periodStart)) return true;
  }
  return false;
}

async function keepMismatch(storage: Storage, peer: string, ours: SettlementBody, theirs: unknown): Promise<void> {
  const at = new Date().toISOString();
  const month = at.slice(0, 7);
  await updateRecord(storage, NS_SETTLEMENT, monthKey(peer, month), parseMonth(peer, month),
    cur => ({ ...cur, mismatches: [...cur.mismatches, { at, ours, theirs }].slice(-KEPT_MISMATCHES) }), { tag: TAG });
  logger.warn('Work settlement: the two servers\' books of each other differ; nothing was settled', { peer });
}

/** The proposal waiting for `peer`'s answer, or a new one made now and kept as waiting; null when there is nothing to settle. */
async function proposalFor(storage: Storage, peer: string, now: number): Promise<PendingProposal | null> {
  const waiting = parsePending((await storage.getMemory(NS_SETTLEMENT, pendingKey(peer)))?.value);
  if (waiting) return waiting;
  const own = await ownItems(storage, peer);
  const agreement = (await storage.listUnsettledFederatedWork(SETTLED_STATUSES, peer)).find(w => w.federation?.agreement)?.federation?.agreement;
  const terms = await settlementTermsOf(storage, agreement);
  const period = periodOf(terms.period_days, now);
  // The money statement of the period that ended last, until a settlement carried it.
  const rows = await moneyStated(storage, peer, period.previousStart, period.start)
    ? [] : await moneyRows(storage, peer, period.previousStart, period.start);
  const items = own.items.slice(0, MAX_ITEMS);
  if (items.length === 0 && rows.length === 0) return null;
  const net = items.reduce((n, i) => n + (i.owed_by === 'to' ? 1 : -1) * dueOf(i), 0);
  const fresh: PendingProposal = {
    id: `st-${new Date(now).toISOString().slice(0, 10)}-${randomBytes(6).toString('hex')}`, at: new Date(now).toISOString(),
    body: { items, net, ...(rows.length ? { money: { period_start: period.previousStart, period_end: period.start, rows, net: moneyNet(rows) } } : {}) },
  };
  // A round running beside this one may have kept its own proposal first; that one is used.
  return updateRecord(storage, NS_SETTLEMENT, pendingKey(peer), parsePending, cur => cur ?? fresh, { tag: TAG });
}

/** Propose today's settlement to `peer`, or the one still waiting for its answer; answers what came of it. Never throws. */
export async function proposeSettlement(deps: Deps, peer: string, now = Date.now()): Promise<'settled' | 'nothing' | 'mismatch' | 'unreachable'> {
  const { storage, config } = deps;
  try {
    const proposal = await proposalFor(storage, peer, now);
    if (!proposal) return 'nothing';
    const { id, body } = proposal;
    const step = await signWorkStep(storage, config.nodeId, { step: 'settlement', tracking_code: id, to_node: peer, settlement: body });
    if (!step) return 'unreachable';
    const sent = await sendWorkStep(deps, peer, step);
    if (!sent.ok || sent.status >= 500) {
      logger.warn('Work settlement: the other server could not be reached; the next round sends the same proposal', { peer, id });
      return 'unreachable';
    }
    if (sent.status >= 300 || !sent.ack) {
      await keepMismatch(storage, peer, body, (sent.json as { error?: unknown } | null)?.error ?? null);
      await storage.deleteMemory(NS_SETTLEMENT, pendingKey(peer));
      return 'mismatch';
    }
    for (const i of body.items) await storage.markWorkSettled(i.tracking_code, id);
    await keepSettlement(storage, peer, id, config.nodeId, body, [step, sent.ack.signed]);
    await storage.deleteMemory(NS_SETTLEMENT, pendingKey(peer));
    emitChange('federation');
    return 'settled';
  } catch (err) {
    logger.warn('Work settlement: a proposal failed', { peer, error: (err as Error).message });
    return 'unreachable';
  }
}

/** The job: each other server with unsettled work, of which this server sorts first, is proposed today's settlement. */
export async function runWorkSettlement(deps: Deps): Promise<Record<string, string>> {
  const rows = await deps.storage.listUnsettledFederatedWork(SETTLED_STATUSES);
  const peers = [...new Set(rows.map(w => w.federation?.peerNode).filter((x): x is string => !!x))]
    .filter(p => deps.config.nodeId < p);
  const out: Record<string, string> = {};
  for (const p of peers) out[p] = await proposeSettlement(deps, p);
  return out;
}

const sameItems = (a: SettlementItem[], b: SettlementItem[]) => {
  const key = (i: SettlementItem) => `${i.tracking_code}|${i.owed_by}|${i.toll}|${i.refunded}|${i.settled_before ?? ''}`;
  return JSON.stringify(a.map(key).sort()) === JSON.stringify(b.map(key).sort());
};
const sameRows = (a: MoneyRow[], b: MoneyRow[]) => {
  const key = (r: MoneyRow) => `${r.id}|${r.owed_by}|${r.amount}|${r.currency}`;
  return JSON.stringify(a.map(key).sort()) === JSON.stringify(b.map(key).sort());
};

/**
 * A settlement step from `fromNode`: every item is read from this server's own rows, from the
 * other side; the money rows likewise. All agree: the items are marked and the ack signed.
 */
export async function receiveSettlement(deps: Deps, fromNode: string, step: WorkStep, signed: SignedWorkStep): Promise<Answer> {
  const { storage, config } = deps;
  const refuse = (status: number, code: string, message: string, details?: unknown): Answer => ({ status, body: error(config.nodeId, code, message, undefined, details) });
  const b = step.settlement;
  if (!b || !Array.isArray(b.items) || typeof b.net !== 'number' || b.items.length > MAX_ITEMS) {
    return refuse(400, 'VALIDATION_ERROR', `A settlement names its items (at most ${MAX_ITEMS}) and the net.`);
  }
  if (!/^st-\d{4}-\d{2}-\d{2}-[0-9a-f]{12}$/.test(step.tracking_code)) return refuse(400, 'VALIDATION_ERROR', 'A settlement id is st-<day>-<12 hex>.');
  // The same settlement again, because this server's ack did not reach the proposer: the same body is acknowledged again.
  const kept = await keptSettlement(storage, fromNode, step.tracking_code);
  if (kept) {
    const before = kept.proposed_by === fromNode ? proposedBody(kept) : null;
    if (!before || before.net !== b.net || !sameItems(before.items, b.items) || JSON.stringify(before.money ?? null) !== JSON.stringify(b.money ?? null)) {
      return refuse(409, 'SETTLEMENT_DIFFERS', 'This settlement id is settled here with another body.');
    }
    const again = await ackFor(storage, config.nodeId, step, 'settled');
    if (!again) return refuse(503, 'NODE_KEY_MISSING', 'This server has no node key yet.');
    return { status: 200, body: success(config.nodeId, { settlement: step.tracking_code, items: b.items.length, ack: again, again: true }) };
  }
  // This server's view of the listed items, turned to the sender's view.
  const mine: SettlementItem[] = [];
  const missing: string[] = [];
  for (const i of b.items) {
    const w = await storage.getWork(i.tracking_code);
    if (!w || w.federation?.peerNode !== fromNode || w.federation.settlement || !(SETTLED_STATUSES as readonly string[]).includes(w.status)) {
      missing.push(i.tracking_code);
      continue;
    }
    const refunded = await refundedOf(storage, w);
    // Here the sender owes when this server is the provider's.
    mine.push({ tracking_code: w.trackingCode, owed_by: w.federation.side === 'provider' ? 'from' : 'to', toll: w.cost.toll ?? 0, refunded, ...(w.federation.settledBefore ? { settled_before: w.federation.settledBefore } : {}) });
  }
  const myNet = mine.reduce((n, i) => n + (i.owed_by === 'to' ? 1 : -1) * dueOf(i), 0);
  let myMoney: MoneyRow[] = [];
  if (b.money) {
    const agreement = (await storage.listUnsettledFederatedWork(SETTLED_STATUSES, fromNode)).find(w => w.federation?.agreement)?.federation?.agreement;
    const terms = await settlementTermsOf(storage, agreement);
    const period = periodOf(terms.period_days);
    if (b.money.period_start !== period.previousStart || b.money.period_end !== period.start) {
      return refuse(409, 'SETTLEMENT_DIFFERS', 'The money statement covers another period than this server\'s.', { period_start: period.previousStart, period_end: period.start });
    }
    myMoney = turned({ items: [], net: 0, money: { ...b.money, rows: await moneyRows(storage, fromNode, period.previousStart, period.start), net: {} } }).money!.rows;
  }
  if (missing.length || !sameItems(mine, b.items) || myNet !== b.net || (b.money && !sameRows(myMoney, b.money.rows))) {
    const view: SettlementBody = { items: mine, net: myNet, ...(b.money ? { money: { ...b.money, rows: myMoney, net: moneyNet(myMoney) } } : {}) };
    await keepMismatch(storage, fromNode, turned(view), b);
    return refuse(409, 'SETTLEMENT_DIFFERS', 'This server\'s books of the listed work differ; nothing was settled.', { missing, view });
  }
  const ack = await ackFor(storage, config.nodeId, step, 'settled');
  if (!ack) return refuse(503, 'NODE_KEY_MISSING', 'This server has no node key yet.');
  for (const i of b.items) await storage.markWorkSettled(i.tracking_code, step.tracking_code);
  await keepSettlement(storage, fromNode, step.tracking_code, fromNode, turned(b), [signed, ack]);
  emitChange('federation');
  return { status: 200, body: success(config.nodeId, { settlement: step.tracking_code, items: b.items.length, ack }) };
}

/** A settlement as this server shows it: `net` and money from this server's view (positive: the other server owes this one). */
export interface WorkSettlementView {
  id: string; peer: string; at: string; proposed_by: string; items: number; net_morsels: number;
  money?: { period_start: string; period_end: string; rows: number; net: Record<string, number> };
}

/** The settlements, the proposals waiting for an answer and the disagreements this server keeps with `peer`, or with every other server; newest first. */
export async function listWorkSettlements(storage: Storage, peer?: string, limit = 100): Promise<{
  settlements: WorkSettlementView[];
  waiting: Array<{ peer: string; id: string; at: string; items: number }>;
  mismatches: Array<{ peer: string; at: string }>;
}> {
  const rows = await storage.listMemory(NS_SETTLEMENT, { prefix: 'work.', limit: 1000 });
  const settlements: WorkSettlementView[] = [];
  const waiting: Array<{ peer: string; id: string; at: string; items: number }> = [];
  const mismatches: Array<{ peer: string; at: string }> = [];
  for (const r of rows) {
    if (r.key.startsWith('work.pending.')) {
      const other = r.key.slice('work.pending.'.length);
      const w = parsePending(r.value);
      if (w && (!peer || other === peer)) waiting.push({ peer: other, id: w.id, at: w.at, items: w.body.items.length });
      continue;
    }
    const m = r.value as Partial<MonthRecord> | null;
    if (typeof m?.peer !== 'string' || (peer && m.peer !== peer)) continue;
    const month = parseMonth(m.peer, String(m.month ?? ''))(m);
    for (const k of month.settlements) {
      settlements.push({ id: k.id, peer: m.peer, at: k.at, proposed_by: k.proposed_by, items: k.items, net_morsels: k.net, ...(k.money ? { money: k.money } : {}) });
    }
    for (const x of month.mismatches) mismatches.push({ peer: m.peer, at: x.at });
  }
  settlements.sort((a, b) => b.at.localeCompare(a.at));
  mismatches.sort((a, b) => b.at.localeCompare(a.at));
  return { settlements: settlements.slice(0, limit), waiting, mismatches: mismatches.slice(0, limit) };
}

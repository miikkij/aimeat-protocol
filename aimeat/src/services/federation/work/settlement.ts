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
 *   the proposer marks them on that acknowledgement. On each server the marks and the kept settlement
 *   are one transaction. An item finished after the proposer listed is taken in the next day.
 *
 *   WHAT DIFFERS WAITS, THE REST SETTLES. When anything differs, that proposal settles nothing and the
 *   answer names what differs (`differs`, `money_agrees`). The proposer keeps the difference for its
 *   operator and at once proposes again without it, once a round; the items left out are listed again the
 *   next day. A server of an earlier version names it with `missing` and its whole `view`, which is read
 *   the same way. A money statement is whole or not at all: one row that differs leaves it out.
 *
 *   MORSELS DO NOT MOVE HERE. Morsels pace use and are not money: the toll left the requester's escrow
 *   at delivery, and the provider was credited within the ceiling. The settlement is the record both
 *   servers signed that their books of each other agree, and the net each owes in morsels.
 *
 *   MONEY. At the end of a period (30 days, or what the network agreement names), the settlement also
 *   carries a money statement: every usage between the two servers metered in money, with what each
 *   server's parties owe the other's, per currency (settlement-money.ts). Money is not moved: the creditor's
 *   operator invoices on the statement (aimeat_finance_invoice). Each server calculates the sums from its
 *   own rows and keeps its own, a period is stated once, and a server with money rows and no work gets a
 *   statement too. A period that was missed, because the other server was away or its books differed, is
 *   stated in a later round, up to 366 days after it ended; which period comes next, how long it waits for a
 *   row that is written late, and what a server of an earlier version takes, is settlement-statements.ts.
 *   Until money is metered between two servers there are no rows, and none is made. Each server also shows
 *   its operator, in `mismatches`, the money rows no statement has: those that came after their period was
 *   stated, and on the answering server those of a period no settlement stated, until one does (`reason`).
 *
 *   A DISPUTE AFTER THE SETTLEMENT. Work can be disputed after a settlement took it in. When the dispute
 *   gives part of the toll back, both servers take the item out of its settlement again
 *   (reopenWorkSettlement, dispute.ts), and the next settlement lists it as a correction: it names the
 *   earlier settlement (`settled_before`) and counts only the refund, the other way. A refund made here
 *   while the proposal waited for its answer is found when the answer comes, and becomes such a correction.
 *
 *   A LOST ACKNOWLEDGEMENT. The proposal waits under `work.pending.<other server>` until its own answer comes:
 *   an answer about an earlier proposal, read late by a round beside this one, does not end the wait.
 *   When the answer does not arrive, the next round signs the same proposal again (a step is single use,
 *   so it is a new step with the same settlement id and body), and the answering server, which may have
 *   settled it already, acknowledges again what it holds, when the body is the same. A disagreement
 *   ends the wait; any other refusal does not, because the first answer may have been an acknowledgement.
 *
 *   What one other server can make this one do is bounded: RECEIVED_PER_DAY proposals a day (429
 *   SETTLEMENT_LIMIT, which the proposer sends again the next day), a text no longer than its items need,
 *   and an empty settlement is refused. The records are settlement-records.ts.
 * @structure settlementTermsOf() · periodOf() · proposeSettlement() · runWorkSettlement() · receiveSettlement() · listWorkSettlements()
 * @version-history
 *   v1.5.0 — 2026-12-23 — The list always has every row that tells of money in no statement, each use once, and `limit` cuts only
 *     the older differences; a difference counts the uses it names (security review portion 47, prover round 5).
 *   v1.4.0 — 2026-12-23 — The answering server's difference names its own money rows the statement does not have, and only
 *     those are left out of `not_stated` (security review portion 47, prover round 4).
 *   v1.3.0 — 2026-12-23 — The answering server keeps the period length of the agreement and which periods it refused, and shows
 *     money in no statement only when no statement is on its way (security review portion 47, prover round 3).
 *   v1.2.0 — 2026-12-23 — A proposal sent again is compared part by part, not as text; money that is learned days after
 *     its time is stated, or shown to the operator (security review portion 47, prover round 2).
 *   v1.1.0 — 2026-12-23 — What agrees is settled and the rest is listed; each item counts once; this server's own money sums;
 *     a statement from a complete read, once a period, and for a server without work too; a period that was missed is
 *     stated later; marks and settlement in one transaction; a refund made while the proposal waited; a daily bound for
 *     one server (security review portion 47).
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.4).
 */
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage, SignedWorkStep, WorkRecord } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { success, error } from '../../../middleware/envelope.js';
import { logger } from '../../../utils/logger.js';
import { emitChange } from '../../event-bus.js';
import { peerText } from '../../federation-record/settle-code.js';
import { ackFor, signWorkStep, type MoneyRow, type SettlementBody, type SettlementItem, type WorkStep } from './wire.js';
import { sendWorkStep, stepOutcome, type StepSent } from './send.js';
import { oldestOpenCalls } from '../member-act/open-calls.js';
import { LATE_ROW_MS, flip, flipped, moneyNet, moneyNodes, moneyRowsAt, rowsBeyond, sameMoney, sameRows, sameSums } from './internal/settlement-money.js';
import {
  MISMATCH_ITEMS, NAMED_ROWS, RECEIVED_PER_DAY, STATED_BACK_DAYS, claimPending, countReceived, dropPending, keepMismatch, keepPeriodState, keepRefused,
  keepRound, keepSettlement, keepStated, keptSettlement, lastRound, moneyOutside, pendingPeers, periodStated, proposedBody, readPending, readStated,
  settlementRecords, statedPeers, statedRecords,
  type KeptSettlement, type Mismatch, type NamedRow, type PendingProposal, type Rounds, type Stated,
} from './internal/settlement-records.js';
import { DEFAULT_PERIOD_DAYS, StatementPlan, agreedTerms, noteLateRows, refusedPeriod } from './internal/settlement-statements.js';

export { periodOf } from './internal/settlement-money.js';

type Deps = { storage: Storage; config: AimeatConfig; peers?: ReadonlyMap<string, PeerInfo> };
type Answer = { status: number; body: unknown };

/** The statuses of finished work a settlement takes in; an open dispute waits for its end. */
export const SETTLED_STATUSES = ['delivered', 'rated', 'settled'] as const;
/** At most this many proposals to one server in a round: one with the work items, one again without what differs, and the money periods that are left. */
const PROPOSALS_PER_ROUND = 8;

/** The settlement terms between this server and the other side of work under agreement `agreementId`. */
export async function settlementTermsOf(storage: Storage, agreementId?: string): Promise<{ period_days: number; cap_morsels?: number }> {
  return (agreementId ? await agreedTerms(storage, agreementId) : null) ?? { period_days: DEFAULT_PERIOD_DAYS };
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
/** Morsels: positive when the receiver of a step with `items` owes its sender. */
const netOf = (items: SettlementItem[]): number => items.reduce((n, i) => n + (i.owed_by === 'to' ? 1 : -1) * dueOf(i), 0);

/** `w` as an item of a step this server sends: when this server is the requester's home, its people owe the toll, so the sender ('from') owes. */
async function itemOf(storage: Storage, w: WorkRecord): Promise<SettlementItem> {
  return {
    tracking_code: w.trackingCode, owed_by: w.federation?.side === 'requester' ? 'from' : 'to', toll: w.cost.toll ?? 0,
    refunded: await refundedOf(storage, w), ...(w.federation?.settledBefore ? { settled_before: w.federation.settledBefore } : {}),
  };
}

const itemKey = (i: SettlementItem): string => `${i.tracking_code}|${i.owed_by}|${i.toll}|${i.refunded}|${i.settled_before ?? ''}`;
const sameItems = (a: SettlementItem[], b: SettlementItem[]): boolean => JSON.stringify(a.map(itemKey).sort()) === JSON.stringify(b.map(itemKey).sort());
/** One order for every writer that marks several items, so two transactions never wait for each other's row. */
const inOrder = (items: SettlementItem[]): SettlementItem[] => [...items].sort((a, b) => (a.tracking_code < b.tracking_code ? -1 : a.tracking_code > b.tracking_code ? 1 : 0));

/** At most this many items in one proposal; the rest goes in the next round. */
const MAX_ITEMS = 5000;
/** The most characters of a proposal's body: a step is at most 1 MB (wire.ts), and its text is escaped once more on the way. */
const BODY_MAX = 800_000;

/**
 * What the other server's answer said differs: the items by tracking code, and whether the money statement
 * does. `accepts`: the period a server of an earlier version names as the only one it takes.
 */
interface Difference { codes: Set<string>; money: boolean; accepts?: { start: string; end: string } }

/** What a new proposal holds: the work items but those in `leave`, or none of them, and the statement `money` answers. */
interface Contents { items: boolean; leave?: ReadonlySet<string>; money: () => Promise<SettlementBody['money'] | null> }

/** The proposal waiting for `peer`'s answer, or a new one with `contents` made now and kept as waiting; null when there is nothing to settle. */
async function proposalFor(storage: Storage, peer: string, now: number, contents: Contents): Promise<PendingProposal | null> {
  const waiting = await readPending(storage, peer);
  if (waiting) return waiting;
  let items: SettlementItem[] = [];
  for (const w of contents.items ? await storage.listUnsettledFederatedWork(SETTLED_STATUSES, peer) : []) {
    if (items.length < MAX_ITEMS && !contents.leave?.has(w.trackingCode)) items.push(await itemOf(storage, w));
  }
  const money = await contents.money();
  // The statement first, on its own; the items go in the next round.
  if (money && JSON.stringify({ items, money }).length > BODY_MAX) items = [];
  if (items.length === 0 && !money) return null;
  // A round running beside this one may have kept its own proposal first; that one is used.
  return claimPending(storage, peer, {
    id: `st-${new Date(now).toISOString().slice(0, 10)}-${randomBytes(6).toString('hex')}`, at: new Date(now).toISOString(),
    body: { items, net: netOf(items), ...(money ? { money } : {}) },
  });
}

/** What the answer to `body` says of a disagreement; null when the answer names none. */
function differenceIn(sent: Extract<StepSent, { ok: true }>, body: SettlementBody): { theirs: Mismatch['theirs']; left: Difference | null } | null {
  const err = (sent.json as { error?: { code?: unknown; message?: unknown; details?: unknown } } | null)?.error;
  // A hub has no such code of its own, so an unsigned one from an earlier version is the other server's too.
  const refused = err?.code === 'SETTLEMENT_DIFFERS' || (stepOutcome(sent) === 'refused' && err?.code === 'VALIDATION_ERROR');
  if (!refused) return null;
  const d = (err?.details && typeof err.details === 'object' ? err.details : {}) as {
    differs?: unknown; money_agrees?: unknown; period_start?: unknown; period_end?: unknown; view?: { items?: unknown; money?: { rows?: unknown } };
  };
  const viewItems = Array.isArray(d.view?.items) ? (d.view.items as unknown[]).filter(isItem) : null;
  const viewRows = Array.isArray(d.view?.money?.rows) ? (d.view.money.rows as unknown[]).filter(isRow) : null;
  let left: Difference | null = null;
  if (Array.isArray(d.differs)) {
    left = { codes: new Set((d.differs as unknown[]).map(String)), money: !!body.money && d.money_agrees !== true };
  } else if (viewItems) {
    // An earlier version answers with its whole view.
    const theirs = new Set(viewItems.map(itemKey));
    left = { codes: new Set(body.items.filter(i => !theirs.has(itemKey(i))).map(i => i.tracking_code)), money: !!body.money && !(viewRows && sameRows(viewRows, body.money.rows)) };
  } else if (body.money && short(d.period_start, 40) && short(d.period_end, 40)) {
    // An earlier version takes only the period that ended last by its own count, and names it before it reads any item.
    left = { codes: new Set(), money: true, accepts: { start: d.period_start, end: d.period_end } };
  }
  const theirs: Mismatch['theirs'] = viewItems
    ? { items: viewItems.filter(i => !left || left.codes.has(i.tracking_code)).slice(0, MISMATCH_ITEMS), ...(left?.money && viewRows ? { money: viewRows.slice(0, MISMATCH_ITEMS) } : {}) }
    : { code: peerText(err?.code), message: peerText(err?.message, 500) };
  return { theirs, left };
}

/** Keep what differed from `body` in the short form, and log it. `lacks`: this server's money rows that the refused statement does not have. */
async function noteDifference(storage: Storage, peer: string, id: string, ours: SettlementBody, theirs: Mismatch['theirs'], d: Difference | null, lacks: NamedRow[] = []): Promise<void> {
  const items = ours.items.filter(i => !d || d.codes.has(i.tracking_code));
  const money = ours.money && (!d || d.money) ? ours.money : null;
  const named = lacks.slice(0, NAMED_ROWS);
  const codes = d ? [...d.codes] : items.map(i => i.tracking_code);
  await keepMismatch(storage, peer, {
    id, tracking_codes: [...new Set([...codes, ...named.map(r => r.id)])].slice(0, MISMATCH_ITEMS).map(c => peerText(c)), differing: codes.length + named.length,
    ...(money ? { period: { start: money.period_start, end: money.period_end } } : {}), ...(named.length ? { named } : {}),
    ours: { items: items.slice(0, MISMATCH_ITEMS), ...(money ? { money: money.rows.slice(0, MISMATCH_ITEMS) } : {}) }, theirs,
  });
  logger.warn('Work settlement: the two servers\' books of each other differ; what differs was not settled', { peer, id, items: codes.length, uses: lacks.length, money: d ? d.money : undefined });
}

/**
 * The other server acknowledged `body`: the settlement is kept, the items are marked, and the proposal no
 * longer waits, in one transaction. An item whose refund changed while the proposal waited is taken out of
 * the settlement again at once, so the next one carries the refund as a correction, as the other server's
 * row does (security review portion 47, F-7823901ee6).
 */
async function finishProposal(deps: Deps, peer: string, id: string, body: SettlementBody, steps: SignedWorkStep[]): Promise<void> {
  const { storage, config } = deps;
  await storage.transaction(async () => {
    // Kept first: a round beside this one that finished the same proposal is seen here, before any mark.
    if (await keepSettlement(storage, peer, id, config.nodeId, body, steps)) {
      if (body.money) await keepStated(storage, peer, id, body.money.period_start, body.money.period_end);
      for (const i of inOrder(body.items)) {
        if (!await storage.markWorkSettled(i.tracking_code, id)) continue;
        const w = await storage.getWork(i.tracking_code);
        if (w && await refundedOf(storage, w) !== i.refunded) await storage.reopenWorkSettlement(i.tracking_code);
      }
    }
    await dropPending(storage, peer, id);
  });
}

type Proposed = { result: 'settled' | 'nothing' | 'unreachable' } | { result: 'mismatch'; left: Difference | null };

/** One proposal to `peer`: the one that waits, or a new one with `contents`. A statement it refuses is left out of the round (`plan`). */
async function proposeOnce(deps: Deps, peer: string, now: number, plan: StatementPlan, contents: Contents): Promise<Proposed> {
  const { storage, config } = deps;
  const proposal = await proposalFor(storage, peer, now, contents);
  if (!proposal) return { result: 'nothing' };
  const { id, body } = proposal;
  const step = await signWorkStep(storage, config.nodeId, { step: 'settlement', tracking_code: id, to_node: peer, settlement: body });
  if (!step) return { result: 'unreachable' };
  const sent = await sendWorkStep(deps, peer, step);
  if (sent.ok && sent.ack) {
    await finishProposal(deps, peer, id, body, [step, sent.ack.signed]);
    emitChange('federation');
    return { result: 'settled' };
  }
  const differs = sent.ok ? differenceIn(sent, body) : null;
  if (!differs) {
    // Nothing says that the other server did not settle this: the same proposal goes again.
    logger.warn('Work settlement: the other server did not settle the proposal; the next round sends the same one', { peer, id, status: sent.ok ? sent.status : sent.code });
    return { result: 'unreachable' };
  }
  await noteDifference(storage, peer, id, body, differs.theirs, differs.left);
  if (body.money && (!differs.left || differs.left.money)) await plan.refused(body.money.period_start);
  await dropPending(storage, peer, id);
  return { result: 'mismatch', left: differs.left };
}

const planFor = (storage: Storage, peer: string, now: number): StatementPlan => new StatementPlan(storage, peer, now, BODY_MAX,
  async () => (await storage.listUnsettledFederatedWork(SETTLED_STATUSES, peer)).find(w => w.federation?.agreement)?.federation?.agreement);

/**
 * Propose today's settlement to `peer`, or the one still waiting for its answer; answers what came of it.
 * What the other server says differs is left out of a second proposal, so the rest settles now. The money
 * periods still to be stated follow on their own, oldest first, PROPOSALS_PER_ROUND in all. Never throws.
 */
export async function proposeSettlement(deps: Deps, peer: string, now = Date.now()): Promise<'settled' | 'nothing' | 'mismatch' | 'unreachable'> {
  const { storage } = deps;
  try {
    const plan = planFor(storage, peer, now);
    const next = () => plan.next();
    let last = await proposeOnce(deps, peer, now, plan, { items: true, money: next });
    let result = last.result;
    let made = 1;
    if (last.result === 'mismatch') {
      const left = last.left;
      if (!left) return 'mismatch';
      // The statement that differs is left out, and with it every other one: the items that agree settle now.
      const accepts = left.accepts;
      last = await proposeOnce(deps, peer, now, plan, { items: true, leave: left.codes, money: left.money ? async () => null : next });
      made++;
      if (last.result !== 'nothing') result = last.result;
      if (accepts) {
        // An earlier version takes the one period it named, and no other.
        if (last.result !== 'unreachable') await proposeOnce(deps, peer, now, plan, { items: false, money: () => plan.named(accepts) });
        return result;
      }
    }
    while (made++ < PROPOSALS_PER_ROUND && last.result !== 'unreachable' && !(last.result === 'mismatch' && !last.left) && await next()) {
      last = await proposeOnce(deps, peer, now, plan, { items: false, money: next });
      if (last.result === 'nothing') break;
    }
    return result;
  } catch (err) {
    logger.warn('Work settlement: a proposal failed', { peer, error: (err as Error).message });
    return 'unreachable';
  }
}

/**
 * The other servers with money rows since the last round; the first one reads as far back as a statement goes.
 * Each gets its record of money periods, so a later round knows it without reading its rows again. So does one
 * with a call that is still open: its rows may come with a time before the next read.
 */
async function noteMoneyNodes(deps: Deps, now: number, from: number): Promise<void> {
  const { storage, config } = deps;
  const found = await moneyNodes(storage, new Date(from).toISOString(), new Date(now).toISOString());
  for (const p of new Set([...found, ...(await oldestOpenCalls(storage)).keys()])) {
    if (config.nodeId !== p) await readStated(storage, p, now);
  }
  await keepRound(storage, now);
}

/** Show the operator the money with `peer` that is in no statement: what came after its period was stated, and with `notStated` what no settlement stated. */
async function noteMoneyLeftOut(deps: Deps, peer: string, now: number, last: Rounds, notStated: boolean): Promise<void> {
  const { storage, config } = deps;
  try {
    await noteLateRows(storage, config.nodeId, peer, last, now);
    if (notStated && config.nodeId > peer) await planFor(storage, peer, now).noteNotStated();
  } catch (err) {
    logger.error('Work settlement: the money rows no statement has were not read; the next round reads them', { peer, error: (err as Error).message });
  }
}

/** The job: each other server with unsettled work, money between the two or a proposal that waits, of which this server sorts first, is proposed today's settlement. */
export async function runWorkSettlement(deps: Deps, now = Date.now()): Promise<Record<string, string>> {
  const { storage, config } = deps;
  const last = await lastRound(storage);
  // The period that ended STATED_BACK_DAYS ago may itself be that long. A row may be written LATE_ROW_MS after its time.
  const from = Math.max(now - (STATED_BACK_DAYS * 2) * 86_400_000, last ? Date.parse(last.at) - LATE_ROW_MS : 0);
  await noteMoneyNodes(deps, now, from).catch((err: unknown) => {
    logger.error('Work settlement: the servers with money rows were not read; those known already are proposed to', { error: (err as Error).message });
  });
  const known = await statedPeers(storage);
  const peers = [...new Set([...await storage.listUnsettledWorkNodes(SETTLED_STATUSES), ...known, ...await pendingPeers(storage)])]
    .filter(p => config.nodeId < p).sort();
  const out: Record<string, string> = {};
  for (const p of peers) out[p] = await proposeSettlement(deps, p, now);
  // Not at first: what was missed before the first round is stated in the rounds that follow.
  const settledIn = !!last && Date.parse(last.first) <= now - LATE_ROW_MS;
  if (last) for (const p of known) await noteMoneyLeftOut(deps, p, now, last, settledIn);
  return out;
}

const short = (v: unknown, max = 200): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const amount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
function isItem(v: unknown): v is SettlementItem {
  const i = v as Partial<SettlementItem> | null;
  return !!i && typeof i === 'object' && short(i.tracking_code) && (i.owed_by === 'from' || i.owed_by === 'to')
    && amount(i.toll) && amount(i.refunded) && (i.settled_before === undefined || short(i.settled_before));
}
function isRow(v: unknown): v is MoneyRow {
  const r = v as Partial<MoneyRow> | null;
  return !!r && typeof r === 'object' && short(r.id) && (r.owed_by === 'from' || r.owed_by === 'to') && amount(r.amount) && short(r.currency, 16);
}

const isMoney = (m: NonNullable<SettlementBody['money']>): boolean =>
  Array.isArray(m.rows) && m.rows.every(isRow) && short(m.period_start, 40) && short(m.period_end, 40) && !!m.net && typeof m.net === 'object';

/** What is wrong with the form of a settlement, or null. Every version that proposes sends one that passes. */
function malformed(b: SettlementBody, signed: SignedWorkStep): string | null {
  const m = b.money;
  if (!b.items.every(isItem)) return 'Each item names its tracking code, who owes it, its toll and its refund.';
  if (new Set(b.items.map(i => i.tracking_code)).size !== b.items.length) return 'A settlement lists each work item once.';
  if (m && !isMoney(m)) return 'A money statement names its period, its rows and the net of each currency.';
  if (m && m.rows.length === 0) return 'A money statement has at least one row.';
  if (b.items.length === 0 && !m) return 'A settlement has at least one work item or a money statement.';
  if (netOf(b.items) !== b.net) return 'The net is not the sum of the listed items.';
  if (signed.text.length > 4000 + 600 * (b.items.length + (m?.rows.length ?? 0))) return 'The step carries more text than its items and rows need.';
  return null;
}

/** Another write changed what a settlement was about to take in, between the comparison and the marks. */
class ChangedMeanwhile extends Error {
  constructor(readonly what: { item?: string; money?: true; kept?: true }) { super('changed meanwhile'); }
}

/**
 * A settlement step from `fromNode`: every item is read from this server's own rows, from the
 * other side; the money rows likewise. All agree: the items are marked and the ack signed.
 */
export async function receiveSettlement(deps: Deps, fromNode: string, step: WorkStep, signed: SignedWorkStep): Promise<Answer> {
  const { storage, config } = deps;
  const refuse = (status: number, code: string, message: string, details?: unknown): Answer => ({ status, body: error(config.nodeId, code, message, undefined, details) });
  const b = step.settlement;
  const id = step.tracking_code;
  if (!b || !Array.isArray(b.items) || typeof b.net !== 'number' || b.items.length > MAX_ITEMS) {
    return refuse(400, 'VALIDATION_ERROR', `A settlement names its items (at most ${MAX_ITEMS}) and the net.`);
  }
  if (!/^st-\d{4}-\d{2}-\d{2}-[0-9a-f]{12}$/.test(id)) return refuse(400, 'VALIDATION_ERROR', 'A settlement id is st-<day>-<12 hex>.');
  // The same settlement again, because this server's ack did not reach the proposer: the same body is acknowledged again.
  const again = async (kept: KeptSettlement): Promise<Answer> => {
    const before = kept.proposed_by === fromNode ? proposedBody(kept) : null;
    if (!before || !b.items.every(isItem) || (b.money && !isMoney(b.money)) || before.net !== b.net || !sameItems(before.items, b.items) || !sameMoney(before.money, b.money)) {
      return refuse(409, 'SETTLEMENT_DIFFERS', 'This settlement id is settled here with another body.');
    }
    const ack = await ackFor(storage, config.nodeId, step, 'settled');
    if (!ack) return refuse(503, 'NODE_KEY_MISSING', 'This server has no node key yet.');
    return { status: 200, body: success(config.nodeId, { settlement: id, items: b.items.length, ack, again: true }) };
  };
  const kept = await keptSettlement(storage, fromNode, id);
  if (kept) return again(kept);
  const wrong = malformed(b, signed);
  if (wrong) return refuse(400, 'VALIDATION_ERROR', wrong);
  if (!await countReceived(storage, fromNode)) {
    return refuse(429, 'SETTLEMENT_LIMIT', `This server takes at most ${RECEIVED_PER_DAY} settlements from one server in a day; send it again tomorrow. Nothing was settled.`, { per_day: RECEIVED_PER_DAY });
  }
  // This server's view of each listed item, written as the sender writes it.
  const viewOf = async (w: WorkRecord): Promise<SettlementItem> => { const i = await itemOf(storage, w); return { ...i, owed_by: flip(i.owed_by) }; };
  const listed = (w: WorkRecord | null): w is WorkRecord => !!w && w.federation?.peerNode === fromNode && (SETTLED_STATUSES as readonly string[]).includes(w.status);
  const mine: SettlementItem[] = [];
  const missing: string[] = [];
  const differs: string[] = [];
  let agreement: string | undefined;
  for (const i of b.items) {
    const w = await storage.getWork(i.tracking_code);
    if (!listed(w) || w.federation?.settlement) { missing.push(i.tracking_code); differs.push(i.tracking_code); continue; }
    const view = await viewOf(w);
    mine.push(view);
    if (itemKey(view) !== itemKey(i)) differs.push(i.tracking_code);
    agreement ??= w.federation?.agreement;
  }
  // The proposer cuts the money periods by the agreement of this work. Settled work names it no more, so the length is kept now.
  const terms = agreement ? await agreedTerms(storage, agreement) : null;
  if (terms) await keepPeriodState(storage, fromNode, { days: terms.period_days });
  // This server's own money rows and sums; the sender's are compared with them and never kept.
  let ownRows: MoneyRow[] = [];
  let ownDays = new Map<MoneyRow, number>();
  let period: { period_start: string; period_end: string; stated_in?: string } | null = null;
  let moneyAgrees = true;
  let periodRefused: string | null = null;
  if (b.money) {
    // Any ended period that is not stated yet: the proposer may be late with it, or cut the time in another way.
    const { period_start, period_end } = b.money;
    period = { period_start, period_end };
    periodRefused = refusedPeriod(period_start, period_end, Date.now());
    if (periodRefused) moneyAgrees = false;
    else {
      const statedIn = await periodStated(storage, fromNode, period_start, period_end);
      if (statedIn) { period.stated_in = statedIn; moneyAgrees = false; }
      ownDays = new Map((await moneyRowsAt(storage, fromNode, period_start, period_end)).map(r => [r.row, Math.floor(Date.parse(r.ts) / 86_400_000)]));
      ownRows = [...ownDays.keys()];
      if (!sameRows(flipped(ownRows), b.money.rows) || !sameSums(moneyNet(flipped(ownRows)), b.money.net)) moneyAgrees = false;
    }
  }
  const difference = async (d: Difference): Promise<Answer> => {
    const theirRows = b.money ? { money: flipped(b.money.rows).slice(0, MISMATCH_ITEMS) } : {};
    const ours = { items: flipped(mine), net: -netOf(mine), ...(b.money && period ? { money: { period_start: period.period_start, period_end: period.period_end, rows: ownRows, net: moneyNet(ownRows) } } : {}) };
    // Of a period that is stated already this server's rows may be in that settlement, so none is named.
    const open = d.money && !periodRefused && !period?.stated_in ? period : null;
    await noteDifference(storage, fromNode, id, ours, { items: flipped(b.items.filter(i => d.codes.has(i.tracking_code)).slice(0, MISMATCH_ITEMS)), ...(d.money ? theirRows : {}) }, d,
      open && b.money ? rowsBeyond(ownRows, flipped(b.money.rows)).map(r => ({ id: r.id, day: ownDays.get(r)! })) : []);
    if (open) await keepRefused(storage, fromNode, open.period_start, open.period_end);
    const why = d.codes.size === 0 && period?.stated_in ? `The money of this period is already in settlement ${period.stated_in}.`
      : d.codes.size === 0 && periodRefused ? periodRefused : 'This server\'s books of the listed work differ.';
    const theirView = flipped(ownRows);
    return refuse(409, 'SETTLEMENT_DIFFERS', `${why} Nothing of this proposal was settled; propose again without what differs.`, {
      missing, differs: [...d.codes], money_agrees: !d.money, ...(period ?? {}),
      view: {
        items: mine.filter(i => d.codes.has(i.tracking_code)).slice(0, MISMATCH_ITEMS), net: netOf(mine),
        ...(d.money && period ? { money: { period_start: period.period_start, period_end: period.period_end, rows: theirView.slice(0, MISMATCH_ITEMS), net: moneyNet(theirView) } } : {}),
      },
    });
  };
  if (differs.length || !moneyAgrees) return difference({ codes: new Set(differs), money: !moneyAgrees });
  const ack = await ackFor(storage, config.nodeId, step, 'settled');
  if (!ack) return refuse(503, 'NODE_KEY_MISSING', 'This server has no node key yet.');
  // This server's own numbers, from its own side: the settlement and every mark, or nothing.
  const own: SettlementBody = { items: flipped(mine), net: -netOf(mine), ...(b.money ? { money: { period_start: b.money.period_start, period_end: b.money.period_end, rows: ownRows, net: moneyNet(ownRows) } } : {}) };
  try {
    await storage.transaction(async () => {
      if (!await keepSettlement(storage, fromNode, id, fromNode, own, [signed, ack])) throw new ChangedMeanwhile({ kept: true });
      if (b.money && !await keepStated(storage, fromNode, id, b.money.period_start, b.money.period_end)) throw new ChangedMeanwhile({ money: true });
      for (const i of inOrder(b.items)) {
        // Read again once the mark holds the row: a dispute opened or refunded since the comparison changed it.
        const w = await storage.markWorkSettled(i.tracking_code, id) ? await storage.getWork(i.tracking_code) : null;
        if (!listed(w) || itemKey(await viewOf(w)) !== itemKey(i)) throw new ChangedMeanwhile({ item: i.tracking_code });
      }
    });
  } catch (err) {
    if (!(err instanceof ChangedMeanwhile)) throw err;
    const now = err.what.kept ? await keptSettlement(storage, fromNode, id) : null;
    if (now) return again(now);
    return difference({ codes: new Set(err.what.item ? [err.what.item] : []), money: !!err.what.money });
  }
  emitChange('federation');
  return { status: 200, body: success(config.nodeId, { settlement: id, items: b.items.length, ack }) };
}

/** A settlement as this server shows it: `net` and money from this server's view (positive: the other server owes this one). */
export interface WorkSettlementView {
  id: string; peer: string; at: string; proposed_by: string; items: number; net_morsels: number;
  money?: { period_start: string; period_end: string; rows: number; net: Record<string, number> };
}
/**
 * A disagreement as this server shows it, or money rows no statement has (`reason`; settlement-records.ts Mismatch, and
 * Stated for `not_stated`). `unstated`: how many money uses that a disagreement names are in no statement and in no
 * newer row of the list, and `unstated_codes` their codes, the first MISMATCH_ITEMS. One kept before 2026-12-23 names no
 * settlement and no codes.
 */
export interface WorkMismatchView {
  peer: string; at: string; id?: string; reason?: 'late_rows' | 'not_stated'; differing?: number; tracking_codes?: string[]; money?: boolean;
  unstated?: number; unstated_codes?: string[];
}

/**
 * The settlements, the proposals waiting for an answer and the disagreements this server keeps with `peer`, or with
 * every other server; newest first, `limit` settlements. Of the disagreements these are always listed, however many
 * they are: every row that tells of money in no statement (`reason`, `unstated`; each use is in one of them) and the
 * newest one with each server. Older ones fill the list up to `limit`.
 */
export async function listWorkSettlements(storage: Storage, peer?: string, limit = 100): Promise<{
  settlements: WorkSettlementView[];
  waiting: Array<{ peer: string; id: string; at: string; items: number }>;
  mismatches: WorkMismatchView[];
}> {
  const settlements: WorkSettlementView[] = [];
  const waiting: Array<{ peer: string; id: string; at: string; items: number }> = [];
  const mismatches: WorkMismatchView[] = [];
  const differences = new Map<string, Array<{ at: string; named?: NamedRow[]; view: WorkMismatchView }>>();
  for await (const r of settlementRecords(storage)) {
    if (peer && r.peer !== peer) continue;
    if ('pending' in r) {
      waiting.push({ peer: r.peer, id: r.pending.id, at: r.pending.at, items: r.pending.body.items.length });
      continue;
    }
    for (const k of r.month.settlements) {
      settlements.push({ id: k.id, peer: r.peer, at: k.at, proposed_by: k.proposed_by, items: k.items, net_morsels: k.net, ...(k.money ? { money: k.money } : {}) });
    }
    for (const x of r.month.mismatches) {
      const view: WorkMismatchView = {
        peer: r.peer, at: x.at,
        ...(x.id ? { id: x.id } : {}), ...(x.reason ? { reason: x.reason } : {}),
        ...(x.id || x.reason ? { differing: x.differing ?? 0, tracking_codes: x.tracking_codes ?? [], money: !!(x.reason ?? x.ours?.money ?? (x.theirs as { money?: unknown } | null)?.money) } : {}),
      };
      mismatches.push(view);
      if (!x.reason) differences.set(r.peer, [...(differences.get(r.peer) ?? []), { at: x.at, ...(x.named ? { named: x.named } : {}), view }]);
    }
  }
  const stated = new Map<string, Stated>();
  for await (const r of statedRecords(storage)) if (!peer || r.peer === peer) stated.set(r.peer, r.stated);
  for (const p of new Set([...stated.keys(), ...differences.keys()])) {
    const { named, reports } = moneyOutside(differences.get(p) ?? [], stated.get(p) ?? { periods: [] });
    for (const [d, uses] of named) Object.assign(d.view, { unstated: uses.length, unstated_codes: uses.slice(0, MISMATCH_ITEMS) });
    for (const x of reports) mismatches.push({ peer: p, at: x.at, reason: 'not_stated', differing: x.rows, tracking_codes: x.codes, money: true });
  }
  settlements.sort((a, b) => b.at.localeCompare(a.at));
  mismatches.sort((a, b) => b.at.localeCompare(a.at));
  const always = new Set(mismatches.filter(m => m.reason || m.unstated));
  for (const p of differences.keys()) always.add(mismatches.find(m => !m.reason && m.peer === p)!);
  const older = mismatches.filter(m => !always.has(m)).slice(0, Math.max(0, limit - always.size));
  return { settlements: settlements.slice(0, limit), waiting, mismatches: mismatches.filter(m => always.has(m) || older.includes(m)) };
}

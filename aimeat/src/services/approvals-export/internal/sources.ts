/**
 * @file src/services/approvals-export/internal/sources.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reads the rows of the approvals export from the stores that already hold them. No
 *   store of its own: reviews of AI decisions (table ai_decisions, `record.review`), an organism's
 *   decided approvals (table pending_approvals; a team's approval gate files `team:` actions there),
 *   an organism's decision log and its archive (services/workspace/operations/decision-archive.ts), the answers
 *   given to workflow questions (the run logs, workflow-answers.ts), and the approval acts in the action
 *   trail (services/activity/place-trail.ts over usage_calls).
 *
 *   THREE REACHES.
 *   - own: what one account decided. Its AI decision reviews, the workflow questions it or its agents
 *     answered (in its own runs and in the workspace workflows it reads now), its trail's approval acts,
 *     and, in the organisms it belongs to now, the approvals it decided and the decision-log rows it or
 *     its agents wrote.
 *   - organism: every decided approval of one organism and its whole decision log with the archive.
 *     A person's own AI decisions, workflow answers and trail are not an organism's, so they are not in it.
 *   - node: every account's and every organism's rows. The operator is not the reader of what was
 *     decided, so `subject` and `reason` are left empty in this reach. With an organism named, the
 *     reach is narrowed to that organism's approvals and decision log, with the same two columns empty.
 *
 *   BOUNDS. The two sources ordered by time (reviewed AI decisions, the trail) stop after
 *   SCAN_FACTOR × the row limit raw rows, and say so in `stopped`. The others are read whole, in
 *   pages or per organism: an organism's approvals and decision log (the log is capped, its archive
 *   by months), and the workflow runs. The rows held in memory are bounded (shed). The whole node's
 *   reach reads no list of accounts. Production sizes were not measured when this was written
 *   (2026-12-05).
 * @structure CollectAsk · Collected · CollectStopped · collectApprovalRows
 * @usage const { rows, stopped } = await collectApprovalRows(deps, { reach: 'own', ownerGhii, span, maxRows });
 * @version-history
 *   v1.2.3 — 2026-12-26 — A decision-log row has a verdict only when the approval gate wrote it; one somebody
 *     wrote into the log is `recorded`, with the time its record has (security review portion 72, F-b74534863d).
 *   2026-12-25 — The reviewed decisions are paged on (createdAt, id), so a page boundary inside one
 *     millisecond skips no review (security review portion 61a, F-3ab503a057).
 *   2026-12-25 — The workflow definitions are read in pages by the last row read (security review portion 59,
 *     F-bc9dc1a667).
 *   v1.2.2 — 2026-12-23 — Every verdict on an AI decision is a row, not only the one in force (security review
 *     portion 42, F-fab52585d1).
 *   v1.2.1 — 2026-12-23 — An account's own export holds no decision of an earlier, erased holder of its name (change
 *     prover, portion 39 round 2).
 *   v1.2.0 — 2026-12-23 — The workflow answers come from the run logs (workflow-answers.ts), the reach own holds the
 *     answers of the account and not of whoever answered in its runs, and `answersFrom` (coherence review of portion 39, C6).
 *   v1.1.0 — 2026-12-05 — The whole node's reach can be narrowed to one organism.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 19: the approvals export).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, PendingApprovalRecord } from '../../../storage/interface.js';
import { localAccountName, ownerGhiiOf } from '../../../utils/gaii.js';
import { isTeamGateAction } from '../../team-record/action-gate.js';
import { decisionRowsMarkedSince, gateWroteDecision, readDecisionArchive, type ArchivedDecision } from '../../workspace/operations/decision-archive.js';
import { DEF_LIST_PREFIX } from '../../workflow/store.js';
import { readTrail } from '../../activity/place-trail.js';
import { holderAnswerRows, teamAnswerRows } from './workflow-answers.js';
import { inSpan, isApprovalAct, kindOfIdentity, ofAccount, readDecisionSummary, type ApprovalRow, type ApprovalSource, type Span } from './rows.js';

interface Deps { storage: Storage; config: AimeatConfig }

export interface CollectAsk {
  reach: 'own' | 'organism' | 'node';
  /** With own: the account. */
  ownerGhii?: string;
  /** With organism: the organism. */
  organism?: string;
  span: Span;
  maxRows: number;
}

export interface Collected {
  rows: ApprovalRow[];
  /** The sources that stopped at their read bound before the span's start, with the time they reached. */
  stopped: Array<{ source: ApprovalSource; reached: string }>;
  /** The workflow answers are complete from this time: an older run that may have asked somebody is gone (workflow-answers.ts). */
  answersFrom?: string;
}

/** Thrown when the job's signal says the person cancelled it. */
export class CollectStopped extends Error {
  constructor() { super('The approvals export was cancelled.'); }
}

/** Raw rows one source reads per row of the limit before it stops. */
const SCAN_FACTOR = 20;
const TRAIL_PAGE = 500;
const DECISION_PAGE = 200;
const WORKFLOW_PAGE = 200;

const text = (v: unknown, max = 300): string => (typeof v === 'string' ? v.slice(0, max) : '');

/**
 * The reviews of AI decisions: one account's, or every account's when none is named. The store
 * answers reviewed decisions newest decision first, and a review is never earlier than its decision,
 * so the read starts at the span's end; it cannot stop at the span's start, because an old decision
 * may have a new review, so the read bound is what ends it on a node with many.
 */
async function aiReviewRows(deps: Deps, ownerGhii: string | undefined, span: Span, budget: number, out: Collected): Promise<void> {
  let before = span.to;
  // The id of the last row read: with it the next page holds the rest of that millisecond (F-3ab503a057).
  let beforeId: string | undefined;
  let scanned = 0;
  for (;;) {
    const items = await deps.storage.listReviewedAiDecisions({
      ...(ownerGhii ? { ownerGhii } : {}), limit: DECISION_PAGE, ...(before ? { before } : {}), ...(before && beforeId ? { beforeId } : {}),
    });
    if (!items.length) return;
    for (const d of items) {
      if (!d.record.review) continue;
      // Every verdict is a row: the one in force, and the others the decision keeps (decide/internal/register.ts).
      const { history = [], ...inForce } = d.record.review;
      for (const review of [inForce, ...history].filter(r => inSpan(r.at, span))) out.rows.push({
        at: review.at, source: 'ai-decision-reviews', verdict: review.outcome,
        kind: d.rule ? `ai-decision:${d.rule}` : 'ai-decision',
        decided_by: review.by, decided_by_kind: kindOfIdentity(review.by),
        asked_by: d.principal, asked_at: d.createdAt, place: d.ownerGhii, ref: d.id,
        subject: text(d.subject),
        ground: [d.rule ? `rule ${d.rule}${d.ruleVersion !== null ? ` v${d.ruleVersion}` : ''}` : 'no rule',
          d.outcome ? `outcome ${d.outcome}` : '', d.record.gate?.stopped ? 'the gate stopped the action' : ''].filter(Boolean).join('; '),
        reason: text(review.note, 1000), from_archive: '',
      });
    }
    scanned += items.length;
    before = items[items.length - 1].createdAt;
    beforeId = items[items.length - 1].id;
    if (items.length < DECISION_PAGE) return;
    if (scanned >= budget) { out.stopped.push({ source: 'ai-decision-reviews', reached: before }); return; }
  }
}

function approvalRow(a: PendingApprovalRecord): ApprovalRow | null {
  if (a.status === 'pending' || !a.decidedAt) return null;
  const by = a.decidedBy ?? '';
  return {
    at: a.decidedAt, source: isTeamGateAction(a.action) ? 'team-approvals' : 'organism-approvals', verdict: a.status,
    kind: text(a.action, 120), decided_by: by, decided_by_kind: kindOfIdentity(by),
    asked_by: a.actor, asked_at: a.createdAt, place: a.organismId, ref: a.id,
    subject: [a.flowGateId ? `gate ${a.flowGateId}` : '', a.stageId ? `stage ${a.stageId}` : ''].filter(Boolean).join('; '),
    ground: `approver role ${a.approverRole}; risk ${a.risk}`,
    reason: text(a.resolutionNote, 1000), from_archive: '',
  };
}

/** The decided approvals of some organisms; with `ownerGhii`, only the ones that account decided. */
async function organismApprovalRows(deps: Deps, organismIds: string[], span: Span, out: Collected, ownerGhii?: string): Promise<void> {
  if (!organismIds.length) return;
  const byOrg = await deps.storage.listPendingApprovalsForOrgs(organismIds);
  for (const list of Object.values(byOrg)) {
    for (const a of list) {
      const row = approvalRow(a);
      if (!row || !inSpan(row.at, span)) continue;
      if (ownerGhii && !ofAccount(a.decidedBy, ownerGhii)) continue;
      out.rows.push(row);
    }
  }
}

/** One organism's decision log and its archive; with `ownerGhii`, only the rows that account or its agents wrote. */
async function decisionLogRows(deps: Deps, organismId: string, span: Span, out: Collected, ownerGhii?: string): Promise<void> {
  const prefix = `organism.${organismId}.meta.decisions.`;
  const keys = await deps.storage.listMemoryKeysByPrefix(prefix);
  const live = keys.length ? (await deps.storage.listAllMemory({ prefix, limit: keys.length })).items : [];
  const old = await readDecisionArchive(deps.storage, organismId);
  if (!live.length && !old.length) return;
  const since = await decisionRowsMarkedSince(deps.storage, deps.config.nodeId);
  const add = (r: ArchivedDecision & { by: string }, archived: boolean): void => {
    if (!inSpan(r.ts, span) || (ownerGhii && !ofAccount(r.by, ownerGhii))) return;
    // The log is a space people and agents write their own decisions into too. Only a row the gate wrote
    // has a verdict here; another one is stated as recorded, whatever its sentence says.
    const byGate = gateWroteDecision(r, since);
    const read = byGate ? readDecisionSummary(r.summary) : { verdict: 'recorded', kind: 'decision' };
    out.rows.push({
      at: r.ts, source: 'organism-decision-log', verdict: read.verdict, kind: read.kind,
      decided_by: r.by, decided_by_kind: kindOfIdentity(r.by), asked_by: '', asked_at: '',
      place: organismId, ref: r.id, subject: text(r.refs.map(x => text(x, 200)).join(' '), 1000),
      ground: byGate ? 'organism decision log' : 'organism decision log; a record its members can write', reason: '', from_archive: archived ? 'yes' : '',
    });
  };
  for (const rec of live) {
    const v = rec.value as { summary?: unknown; refs?: unknown } | null;
    if (!v || typeof v !== 'object') continue;
    add({
      // The record's own times and keeper say when it was written and by whom, whatever the value says.
      id: rec.key.slice(prefix.length), ts: rec.createdAt, changedAt: rec.updatedAt,
      by: rec.ownerGaii, summary: text(v.summary, 500),
      refs: Array.isArray(v.refs) ? v.refs.filter((x): x is string => typeof x === 'string') : [],
    }, false);
  }
  for (const r of old) add(r, true);
}

/**
 * The answers in every account's workflow runs: the workflow definitions of the whole node, a page at a
 * time, and the runs of each account that holds one (workflow-answers.ts). No list of accounts is read.
 * Runs have no order by answer time across workflows, so every one is read: the work grows with the
 * node's workflow runs, in pages, inside a background job.
 */
async function allWorkflowAnswerRows(deps: Deps, span: Span, out: Collected, between: () => void): Promise<void> {
  const holders = new Set<string>();
  for (let after: { key: string; ownerGaii: string } | undefined; ;) {
    const { items } = await deps.storage.listAllMemory({ prefix: DEF_LIST_PREFIX, limit: WORKFLOW_PAGE, after, excludeVersionRows: true });
    for (const rec of items) {
      const id = rec.key.slice(DEF_LIST_PREFIX.length);
      // A definition is `workflows.def.<id>` under the account that owns it; anything deeper is not one.
      if (!id || id.includes('.') || holders.has(rec.ownerGaii)) continue;
      holders.add(rec.ownerGaii);
      between();
      await holderAnswerRows(deps, rec.ownerGaii, { span, between }, out);
    }
    if (items.length < WORKFLOW_PAGE) return;
    after = items.at(-1);
  }
}

/** The approval acts in the action trail: of one account, or of the whole node. */
async function trailRows(deps: Deps, ownerGhii: string | undefined, span: Span, budget: number, out: Collected): Promise<void> {
  let before = span.to;
  let scanned = 0;
  for (;;) {
    const page = await readTrail(deps.storage, {
      ...(ownerGhii ? { ownerGhii } : {}), ...(span.from ? { since: span.from } : {}), ...(before ? { before } : {}), limit: TRAIL_PAGE,
    });
    for (const e of page.entries) {
      if (e.outcome !== 'ok' || !isApprovalAct(e.code, e.event) || !inSpan(e.at, span)) continue;
      out.rows.push({
        at: e.at, source: 'action-trail', verdict: 'recorded', kind: e.event ?? e.code,
        decided_by: e.actor, decided_by_kind: e.actorKind === 'person' || e.actorKind === 'operator' ? 'person' : e.actorKind === 'app' ? 'app' : 'agent',
        asked_by: '', asked_at: '', place: ownerGhiiOf(e.actor), ref: `${e.at} ${e.code}`,
        subject: text(e.target, 200), ground: e.code, reason: '', from_archive: '',
      });
    }
    scanned += TRAIL_PAGE;
    if (!page.next) return;
    before = page.next;
    if (scanned >= budget) { out.stopped.push({ source: 'action-trail', reached: before }); return; }
  }
}

/** Every organism's id on the node, a page at a time. */
async function allOrganismIds(storage: Storage): Promise<string[]> {
  const ids: string[] = [];
  for (let page = 1; ; page++) {
    const list = await storage.listOrganisms({ page, perPage: 200 });
    ids.push(...list.map(o => o.id));
    if (list.length < 200) return ids;
  }
}

/**
 * Keep what the cut can use: once the rows held pass four times the limit, the newest two limits'
 * worth stay. cutRows reads only the newest limit + 1, so its answer is the same, and a whole-node
 * read holds a bounded number of rows in memory whatever the node has.
 */
function shed(out: Collected, max: number): void {
  if (out.rows.length <= max * 4) return;
  out.rows.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  out.rows.length = max * 2;
}

/** The rows of one reach in the span. The caller cuts them to the limit (rows.ts cutRows). */
export async function collectApprovalRows(deps: Deps, ask: CollectAsk, signal?: AbortSignal): Promise<Collected> {
  const out: Collected = { rows: [], stopped: [] };
  const max = Math.max(ask.maxRows, 1);
  const budget = max * SCAN_FACTOR;
  const stop = (): void => {
    if (signal?.aborted) throw new CollectStopped();
    shed(out, max);
  };
  const { storage } = deps;

  if (ask.reach === 'own') {
    const ownerGhii = ask.ownerGhii!;
    await aiReviewRows(deps, ownerGhii, ask.span, budget, out);
    stop();
    const orgs = (await storage.listMembershipsByGhii(localAccountName(ownerGhii))).filter(m => m.status === 'active').map(m => m.organismId);
    // These sources name who decided. A name can have had an earlier holder, erased since, whose decisions
    // stay in shared places: they are not this account's, so the span starts when it was registered.
    const registered = (await storage.getOwner(localAccountName(ownerGhii)))?.createdAt;
    const named: Span = registered && (!ask.span.from || registered > ask.span.from) ? { ...ask.span, from: registered } : ask.span;
    const answers = { span: named, answererGhii: ownerGhii, between: stop };
    await holderAnswerRows(deps, ownerGhii, answers, out);
    await teamAnswerRows(deps, ownerGhii, orgs, answers, out);
    stop();
    await trailRows(deps, ownerGhii, ask.span, budget, out);
    stop();
    await organismApprovalRows(deps, orgs, named, out, ownerGhii);
    for (const id of orgs) { stop(); await decisionLogRows(deps, id, named, out, ownerGhii); }
    return out;
  }

  // One organism: its own reach, or the whole node's reach narrowed to it by the operator.
  if (ask.organism) {
    await organismApprovalRows(deps, [ask.organism], ask.span, out);
    await decisionLogRows(deps, ask.organism, ask.span, out);
    if (ask.reach === 'node') blankForOperator(out);
    return out;
  }

  // The whole node, with no list of accounts: the reviewed decisions and the workflow definitions
  // are read across accounts, a page at a time.
  await aiReviewRows(deps, undefined, ask.span, budget, out);
  stop();
  await allWorkflowAnswerRows(deps, ask.span, out, stop);
  const orgs = await allOrganismIds(storage);
  for (let i = 0; i < orgs.length; i += 100) { stop(); await organismApprovalRows(deps, orgs.slice(i, i + 100), ask.span, out); }
  for (const id of orgs) { stop(); await decisionLogRows(deps, id, ask.span, out); }
  stop();
  await trailRows(deps, undefined, ask.span, budget, out);
  blankForOperator(out);
  return out;
}

/** The operator reads who decided and when, not what it was about. */
function blankForOperator(out: Collected): void {
  for (const r of out.rows) { r.subject = ''; r.reason = ''; }
}

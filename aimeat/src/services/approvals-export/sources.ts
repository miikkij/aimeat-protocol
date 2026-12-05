/**
 * @file src/services/approvals-export/sources.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reads the rows of the approvals export from the stores that already hold them. No
 *   store of its own: reviews of AI decisions (table ai_decisions, `record.review`), an organism's
 *   decided approvals (table pending_approvals; a team's approval gate files `team:` actions there),
 *   an organism's decision log and its archive (services/organism/decision-archive.ts), the answers
 *   people gave to workflow questions (the run records), and the approval acts in the action trail
 *   (services/place-trail.ts over usage_calls).
 *
 *   THREE REACHES.
 *   - own: what one account decided. Its AI decision reviews, its workflow answers, its trail's
 *     approval acts, and, in the organisms it belongs to now, the approvals it decided and the
 *     decision-log rows it or its agents wrote.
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
 *   v1.1.0 — 2026-12-05 — The whole node's reach can be narrowed to one organism.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 19: the approvals export).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, PendingApprovalRecord } from '../../storage/interface.js';
import { localAccountName, ownerGhiiOf } from '../../utils/gaii.js';
import { isTeamGateAction } from '../team/action-gate.js';
import { readDecisionArchive } from '../organism/decision-archive.js';
import { DEF_LIST_PREFIX, listRuns, listWorkflows } from '../workflow/store.js';
import { readTrail } from '../place-trail.js';
import { inSpan, isApprovalAct, kindOfIdentity, readDecisionSummary, type ApprovalRow, type ApprovalSource, type Span } from './rows.js';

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

/** Does `identity` (a GHII, a GAII, or a bare account name) act in the account `ownerGhii`? */
function ofAccount(identity: string | undefined, ownerGhii: string): boolean {
  if (!identity) return false;
  return ownerGhiiOf(identity) === ownerGhii || identity === localAccountName(ownerGhii);
}

/**
 * The reviews of AI decisions: one account's, or every account's when none is named. The store
 * answers reviewed decisions newest decision first, and a review is never earlier than its decision,
 * so the read starts at the span's end; it cannot stop at the span's start, because an old decision
 * may have a new review, so the read bound is what ends it on a node with many.
 */
async function aiReviewRows(deps: Deps, ownerGhii: string | undefined, span: Span, budget: number, out: Collected): Promise<void> {
  let before = span.to;
  let scanned = 0;
  for (;;) {
    const items = await deps.storage.listReviewedAiDecisions({ ...(ownerGhii ? { ownerGhii } : {}), limit: DECISION_PAGE, ...(before ? { before } : {}) });
    if (!items.length) return;
    for (const d of items) {
      const review = d.record.review;
      if (!review || !inSpan(review.at, span)) continue;
      out.rows.push({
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
  const add = (r: { id: string; ts: string; by: string; summary: string; refs: string[] }, archived: boolean): void => {
    if (!inSpan(r.ts, span) || (ownerGhii && !ofAccount(r.by, ownerGhii))) return;
    const read = readDecisionSummary(r.summary);
    out.rows.push({
      at: r.ts, source: 'organism-decision-log', verdict: read.verdict, kind: read.kind,
      decided_by: r.by, decided_by_kind: kindOfIdentity(r.by), asked_by: '', asked_at: '',
      place: organismId, ref: r.id, subject: text(r.refs.map(x => text(x, 200)).join(' '), 1000),
      ground: 'organism decision log', reason: '', from_archive: archived ? 'yes' : '',
    });
  };
  for (const rec of live) {
    const v = rec.value as { ts?: unknown; summary?: unknown; refs?: unknown } | null;
    if (!v || typeof v !== 'object') continue;
    add({
      id: rec.key.slice(prefix.length), ts: typeof v.ts === 'string' && v.ts ? v.ts : rec.createdAt,
      // The record's keeper is who wrote it, whatever the value says.
      by: rec.ownerGaii, summary: text(v.summary, 500),
      refs: Array.isArray(v.refs) ? v.refs.filter((x): x is string => typeof x === 'string') : [],
    }, false);
  }
  for (const r of await readDecisionArchive(deps.storage, organismId)) add(r, true);
}

/** The answers given to the questions of one workflow's runs. */
async function runAnswerRows(deps: Deps, ownerGhii: string, workflowId: string, span: Span, out: Collected): Promise<void> {
  for (const run of await listRuns(deps.storage, ownerGhii, workflowId)) {
    for (const [stepId, step] of Object.entries(run.steps ?? {})) {
      const h = step?.human;
      if (!h?.answer || !h.answeredAt || !inSpan(h.answeredAt, span)) continue;
      const by = h.answer.by;
      out.rows.push({
        at: h.answeredAt, source: 'workflow-answers',
        verdict: `${by === 'timeout-default' ? 'default-after-timeout' : 'answered'}:${text(h.answer.pick, 80)}`,
        kind: 'workflow-question', decided_by: by, decided_by_kind: kindOfIdentity(by),
        asked_by: text((run as { principal?: string }).principal), asked_at: h.askedAt, place: ownerGhii,
        ref: `${run.workflowId}/${run.runId}/${stepId}`, subject: '',
        ground: `workflow ${run.workflowId}, step ${stepId}`,
        reason: text(h.answer.other, 1000), from_archive: '',
      });
    }
  }
}

/** The answers given to the questions of one account's workflow runs. */
async function workflowAnswerRows(deps: Deps, ownerGhii: string, span: Span, out: Collected): Promise<void> {
  for (const def of await listWorkflows(deps.storage, ownerGhii)) await runAnswerRows(deps, ownerGhii, def.id, span, out);
}

/**
 * The answers of every account's workflow runs: the workflow definitions of the whole node, a page
 * at a time, then each one's runs through the workflow store. No list of accounts is read. Runs
 * have no order by answer time across workflows, so every definition is read: the work grows with
 * the node's workflows, in pages, inside a background job.
 */
async function allWorkflowAnswerRows(deps: Deps, span: Span, out: Collected, between: () => void): Promise<void> {
  for (let offset = 0; ; offset += WORKFLOW_PAGE) {
    const { items } = await deps.storage.listAllMemory({ prefix: DEF_LIST_PREFIX, limit: WORKFLOW_PAGE, offset, excludeVersionRows: true });
    for (const rec of items) {
      const id = rec.key.slice(DEF_LIST_PREFIX.length);
      // A definition is `workflows.def.<id>` under the account that owns it; anything deeper is not one.
      if (!id || id.includes('.')) continue;
      between();
      await runAnswerRows(deps, rec.ownerGaii, id, span, out);
    }
    if (items.length < WORKFLOW_PAGE) return;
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
    await workflowAnswerRows(deps, ownerGhii, ask.span, out);
    stop();
    await trailRows(deps, ownerGhii, ask.span, budget, out);
    stop();
    const orgs = (await storage.listMembershipsByGhii(localAccountName(ownerGhii))).filter(m => m.status === 'active').map(m => m.organismId);
    await organismApprovalRows(deps, orgs, ask.span, out, ownerGhii);
    for (const id of orgs) { stop(); await decisionLogRows(deps, id, ask.span, out, ownerGhii); }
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

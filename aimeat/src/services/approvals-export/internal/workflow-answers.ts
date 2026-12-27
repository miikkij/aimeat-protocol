/**
 * @file src/services/approvals-export/internal/workflow-answers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `workflow-answers` rows of the approvals export: every answer given to a workflow's
 *   question.
 *
 *   WHERE AN ANSWER IS. The run log has one `question-answered` event per answer, with who answered, the
 *   option picked and the time (services/workflow/internal/run-log.ts). The run itself keeps the last answer of a
 *   step only: a new loop round and a rerun replace the step. So the rows are read from the log, and the
 *   answerer's own words, which the log does not hold, are taken from the run while it still has that
 *   answer. An answer that has no event (a run from before the log) is read from the run.
 *
 *   WHOSE. `answererGhii` keeps the answers this account gave, itself or through its agents. The node's
 *   default after a question's time ran out is nobody's: it is in the export of the account that holds
 *   the run. A workspace workflow's run is held by the member who published it, so a member's own answers
 *   are in other accounts' runs: teamAnswerRows reads them from the workspaces the member reads now, which
 *   the node's index of installed workspace workflows names (services/workflow/team-registry.ts).
 *
 *   FROM WHEN IT IS COMPLETE. A workflow keeps its newest runs and removes older ones with their log
 *   (services/workflow/run-retention.ts), unless the workflow keeps its log longer. `answersFrom` is the
 *   end of the newest run that is gone in the span and may have asked somebody: answers up to then may be
 *   missing, and every later one is in the export.
 * @structure AnswerSink · holderAnswerRows · teamAnswerRows
 * @usage await holderAnswerRows(deps, ownerGhii, { span, answererGhii: ownerGhii, between: stop }, out);
 * @version-history
 *   v1.1.0 — 2026-12-23 — teamAnswerRows reads the runs of a workflow's earlier holders too: a publish by another member
 *     leaves them in the earlier holder's account (security review portion 40).
 *   v1.0.0 — 2026-12-23 — Initial: the answers come from the run log, for the account that gave them (coherence
 *     review of portion 39, C6). Until now sources.ts read the runs' steps.
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, WorkflowRunEventRow } from '../../../storage/interface.js';
import type { WorkflowDef, WorkflowRun } from '../../../models/workflow-schemas.js';
import { localAccountName } from '../../../utils/gaii.js';
import { decideWorkspaceRead } from '../../access-guard.js';
import { DEF_LIST_PREFIX } from '../../workflow/store.js';
import { runsWithLogs, type RunWithLog } from '../../workflow-authority/run-store.js';
import { readAllTeamEntries } from '../../workflow/team-registry.js';
import type { RunSummaryRecord } from '../../workflow/run-retention.js';
import { inSpan, kindOfIdentity, ofAccount, type ApprovalRow, type Span } from './rows.js';

interface Deps { storage: Storage; config: AimeatConfig }

/** What the rows are added to (sources.ts Collected). */
export interface AnswerSink {
  rows: ApprovalRow[];
  /** The answers before this time may be missing: a run that may have asked somebody is gone. */
  answersFrom?: string;
}

export interface AnswerAsk {
  span: Span;
  /** Keep the answers of this account and its agents; absent keeps every answer. */
  answererGhii?: string;
  /** Called between runs: it ends a cancelled job and bounds the rows held. */
  between: () => void;
}

const SUMMARY_PREFIX = 'workflows.runsummary.';
const EVENT_PAGE = 500;
const TIMEOUT = 'timeout-default';

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');

/** Whether a run of this definition may put a question to somebody: a question step, a loop's limit, the cost limit. */
function mayAsk(def: Partial<WorkflowDef> | undefined): boolean {
  return !def || !!def.loops?.length || def.on_cost_limit === 'ask' || def.on_no_progress === 'ask'
    || !!def.steps?.some(s => s.action?.kind === 'human-input');
}

/** Whether something that ran from `startedAt` to `endedAt` may hold an answer of the span. */
const touches = (span: Span, startedAt: string | undefined, endedAt: string | null | undefined): boolean =>
  !(span.from && endedAt && endedAt < span.from) && !(span.to && startedAt && startedAt >= span.to);

/** Answers up to `endedAt` may be missing. */
function missing(out: AnswerSink, endedAt: string | null | undefined): void {
  if (endedAt && (!out.answersFrom || endedAt > out.answersFrom)) out.answersFrom = endedAt;
}

/** The events of one run's log that the rows need, oldest first. */
async function questionEvents(storage: Storage, holder: string, runId: string): Promise<{ any: boolean; events: WorkflowRunEventRow[] }> {
  const events: WorkflowRunEventRow[] = [];
  // A storage without the run table keeps no log.
  if (typeof (storage as Partial<Storage>).listWorkflowRunEvents !== 'function') return { any: false, events };
  for (let offset = 0; ; offset += EVENT_PAGE) {
    const page = await storage.listWorkflowRunEvents(holder, runId, { offset, limit: EVENT_PAGE });
    events.push(...page.filter(e => e.kind === 'question-asked' || e.kind === 'question-answered' || e.kind === 'run-started'));
    if (page.length < EVENT_PAGE) return { any: offset > 0 || page.length > 0, events };
  }
}

/** The rows of one run. */
async function runRows(deps: Deps, holder: string, r: RunWithLog, ask: AnswerAsk, out: AnswerSink): Promise<void> {
  const { span } = ask;
  const steps = Object.entries(r.run?.steps ?? {});
  if (!touches(span, r.startedAt, r.endedAt)) return;
  if (r.run && !mayAsk(r.run.defSnapshot) && !steps.some(([, s]) => s?.human)) return;

  const { any, events } = await questionEvents(deps.storage, holder, r.runId);
  const started = events.find(e => e.kind === 'run-started');
  const askedBy = r.run ? r.run.principal?.id ?? '' : started?.actor ?? '';
  const add = (stepId: string, at: string, by: string, pick: unknown, askedAt: string, other: unknown, round: number): void => {
    if (!inSpan(at, span)) return;
    if (ask.answererGhii && !(by === TIMEOUT ? holder === ask.answererGhii : ofAccount(by, ask.answererGhii))) return;
    out.rows.push({
      at, source: 'workflow-answers',
      verdict: `${by === TIMEOUT ? 'default-after-timeout' : 'answered'}:${text(pick, 80)}`,
      kind: 'workflow-question', decided_by: by, decided_by_kind: kindOfIdentity(by),
      asked_by: askedBy, asked_at: askedAt, place: holder,
      ref: `${r.workflowId}/${r.runId}/${stepId}`, subject: '',
      ground: `workflow ${r.workflowId}, step ${stepId}${round > 0 ? `, round ${round}` : ''}`,
      reason: text(other, 1000), from_archive: '',
    });
  };

  /** The answers the run itself still has, by step and time. */
  const held = new Map<string, NonNullable<WorkflowRun['steps'][string]['human']>>();
  for (const [stepId, step] of steps) {
    if (step?.human?.answer && step.human.answeredAt) held.set(`${stepId} ${step.human.answeredAt}`, step.human);
  }
  const askedAt = new Map<string, string>();
  for (const e of events) {
    if (!e.stepId) continue;
    if (e.kind === 'question-asked') { askedAt.set(e.stepId, e.at); continue; }
    if (e.kind !== 'question-answered') continue;
    const key = `${e.stepId} ${e.at}`;
    const own = held.get(key);
    held.delete(key);
    const by = own?.answer?.by ?? (e.detail?.by_timeout === true ? TIMEOUT : e.actor ?? '');
    add(e.stepId, e.at, by, own?.answer?.pick ?? e.detail?.pick, own?.askedAt ?? askedAt.get(e.stepId) ?? '', own?.answer?.other, e.round ?? 0);
  }
  // A run from before the log: its last answers only, and an earlier round's or a rerun's are gone.
  for (const [key, h] of held) add(key.slice(0, key.indexOf(' ')), h.answeredAt!, h.answer!.by, h.answer!.pick, h.askedAt, h.answer!.other, 0);
  if (!any && r.run && (r.run.loops || r.run.reruns?.length)) missing(out, r.endedAt);
}

/**
 * The answers in the runs one account holds: of one workflow, or of every workflow it has. A summary line
 * of a run whose log is gone, and which may have asked somebody, moves `answersFrom`.
 */
export async function holderAnswerRows(deps: Deps, holder: string, ask: AnswerAsk, out: AnswerSink, workflowId?: string): Promise<void> {
  const { storage } = deps;
  const withLog = new Set<string>();
  for await (const r of runsWithLogs(storage, holder, workflowId)) {
    ask.between();
    withLog.add(r.runId);
    await runRows(deps, holder, r, ask, out);
  }

  const defs = new Map<string, { def: WorkflowDef; version: number }>();
  const defRecords = workflowId !== undefined
    ? [await storage.getMemory(holder, `${DEF_LIST_PREFIX}${workflowId}`)] : await storage.listMemory(holder, { prefix: DEF_LIST_PREFIX });
  for (const rec of defRecords) {
    if (rec?.value) defs.set(rec.key.slice(DEF_LIST_PREFIX.length), { def: rec.value as WorkflowDef, version: rec.version });
  }
  const summaries = workflowId !== undefined
    ? [await storage.getMemory(holder, `${SUMMARY_PREFIX}${workflowId}`)] : await storage.listMemory(holder, { prefix: SUMMARY_PREFIX });
  for (const rec of summaries) {
    const lines = (rec?.value as Partial<RunSummaryRecord> | undefined)?.runs;
    if (!rec || !Array.isArray(lines)) continue;
    const now = defs.get(rec.key.slice(SUMMARY_PREFIX.length));
    for (const line of lines) {
      if (withLog.has(line.runId) || !touches(ask.span, line.startedAt, line.endedAt)) continue;
      // The run ran the version saved now, and that version asks nobody. An older version is not known here.
      if (now && !mayAsk(now.def) && line.defVersion === now.version) continue;
      missing(out, line.endedAt ?? line.startedAt);
    }
  }
}

/**
 * The answers one account gave in the workspace workflows of other members: the installed workflows of the
 * workspaces it reads now, in the organisms it belongs to, with the runs of the members who held one before.
 * What this reads grows with those organisms' published workflows, and never with the node's.
 */
export async function teamAnswerRows(deps: Deps, ownerGhii: string, organismIds: readonly string[], ask: AnswerAsk, out: AnswerSink): Promise<void> {
  const mine = new Set(organismIds);
  if (!mine.size) return;
  const name = localAccountName(ownerGhii);
  const reads = new Map<string, boolean>();
  for (const [ref, entry] of Object.entries(await readAllTeamEntries(deps.storage, deps.config.nodeId))) {
    const [organismId, ws] = ref.split('/');
    // Who holds runs of it: the member who published it last, and the ones a later publish replaced, whose runs
    // stay in their accounts. The account's own runs are read as the holder's (holderAnswerRows).
    const holders = [...new Set([entry.holderGhii, ...(entry.earlier ?? [])])].filter(h => h !== ownerGhii);
    if (!organismId || !ws || !mine.has(organismId) || !holders.length) continue;
    ask.between();
    const where = `${organismId}/${ws}`;
    if (!reads.has(where)) {
      const organism = await deps.storage.getOrganism(organismId);
      reads.set(where, !!organism && (await decideWorkspaceRead(deps.storage, deps.config, organism, name, name, ownerGhii, ws)).canRead);
    }
    if (!reads.get(where)) continue;
    for (const holder of holders) await holderAnswerRows(deps, holder, ask, out, entry.installedId);
  }
}

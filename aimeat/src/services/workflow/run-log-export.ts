/**
 * @file src/services/workflow/run-log-export.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workflow run's log as one JSON answer: what GET /v1/workflows/:id/runs/:runId/log,
 *   aimeat_workflow_run_log (both MCP surfaces) and the CLI serve. The run's head (its id, workflow,
 *   the definition version it ran, status, start and end), a page of its events, and the verdict on the
 *   WHOLE chain: every event's hash is computed again, so an event changed in the database after it was
 *   written shows as `chain.ok: false` with the first seq that does not match (run-log-chain.ts).
 *
 *   WHO READS IT. The caller has already been let in by the run route's own rules (the holder's run of
 *   a personal workflow, or the workspace's read rule). This function reads the run's head under the
 *   holder (run-store.ts readRunHead: the holder's row, or the holder's own memory record of that run)
 *   and answers null when the holder has no such run; the events are read under the holder too, so
 *   another holder's lines under the same run id are never reached (storage keys each line by holder). A run that retention folded while its workflow keeps its log (log_retention_days) is
 *   read from the row kept for it, until that row's time is up.
 *
 *   WHAT IS WITHHELD. A caller that does not read the owner's records as the owner (the same test the
 *   run route applies to a run's observed values, services/owner-scope/scope-read.ts) gets every event, and not
 *   the text an event copied out of the work: a failure's message, a person's pick, the engine's reason,
 *   and the output fingerprint (`output_hash` reads 'withheld': an unkeyed sha256 confirms a guessed value).
 *   The event hashes are made of those fields, so they read 'withheld' from the first such event on. The
 *   chain verdict is computed on the stored events, so it holds for what was withheld too.
 *   A caller that reads as the owner, and from whom a classification label hides a record a step read, gets
 *   that step's failure events without the message, and their hashes the same way.
 * @structure RUN_LOG_PAGE_DEFAULT · RUN_LOG_PAGE_MAX · RunLogExport · readRunLog · servedEvent
 * @usage const log = await readRunLog(storage, holderGhii, workflowId, runId, { limit, offset, asOwner });
 * @version-history
 *   v1.3.0 — 2026-12-23 — A failure message of a step that read a record hidden from the reader is withheld, as the
 *     run withholds it (`reader`; security review portion 39, coherence C4).
 *   v1.2.0 — 2026-12-23 — The verdict covers the log's end too (verifyLog), and a caller that does not read as the
 *     owner is served no event hash made of a withheld field (security review portion 39, F-dc62a5f7e2 and
 *     F-e3c756d493).
 *   v1.1.0 — 2026-12-08 — The events are read under the holder, and the output fingerprint is withheld from a
 *     caller that does not read as the owner (security review of L2, F1 and F2).
 *   v1.0.0 — 2026-12-08 — Initial (workflow pipelines plan, landing L2).
 */
import type { Storage, WorkflowRunEventRow } from '../../storage/interface.js';
import type { ContentReader } from '../classification/reader.js';
import { readRun, readRunHead } from '../workflow-authority/run-store.js';
import { hiddenFailureSteps, saysOnlyTheLabel, WITHHELD_CLASSIFIED } from './internal/run-served.js';
import { verifyLog, type LogVerdict } from './internal/run-log-chain.js';
import { MAX_EVENTS_PER_RUN } from './internal/run-log.js';
import { WITHHELD_NOT_AS_OWNER } from './internal/run-redaction.js';

export const RUN_LOG_PAGE_DEFAULT = 200;
export const RUN_LOG_PAGE_MAX = 1000;

export interface RunLogExport {
  run: { runId: string; workflowId: string; defVersion: number | null; status: string; startedAt: string; endedAt: string | null; log_kept_until?: string };
  events: Array<Record<string, unknown>>;
  chain: LogVerdict;
  page: { offset: number; limit: number; total: number; next_offset: number | null };
}

/** The detail of an event as a caller that does not read the owner's records as the owner is served it. */
function withheldDetail(detail: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!detail) return detail;
  const out: Record<string, unknown> = { ...detail };
  const failure = out.failure as Record<string, unknown> | undefined;
  if (failure && typeof failure === 'object') out.failure = { ...failure, message: WITHHELD_NOT_AS_OWNER };
  if ('pick' in out) out.pick = null;
  if ('reason' in out) out.reason = WITHHELD_NOT_AS_OWNER;
  if (out.failure || 'pick' in detail || 'reason' in detail) out.withheld = WITHHELD_NOT_AS_OWNER;
  return out;
}

/** Whether a caller that does not read as the owner is served this event without one of its fields. */
const isWithheld = (row: WorkflowRunEventRow): boolean =>
  row.outputHash !== null || !!row.detail && ('failure' in row.detail || 'pick' in row.detail || 'reason' in row.detail);

/**
 * The hashes of an event for a caller that does not read as the owner. An event's hash is made of every
 * field it has and of the hash before it, unkeyed, and the caller is served all the others: computing it
 * for each option of a question names the pick. So from the first event with a withheld field on
 * (`firstWithheld`, its seq) every hash reads 'withheld', because each later one is made of that one.
 */
function servedHashes(row: WorkflowRunEventRow, firstWithheld: number | null): { prev_hash: string | null | undefined; hash: string | null | undefined } {
  if (firstWithheld === null || row.seq < firstWithheld) return { prev_hash: row.prevHash, hash: row.hash };
  return { prev_hash: row.seq === firstWithheld || row.prevHash === null ? row.prevHash : 'withheld', hash: 'withheld' };
}

/** An event whose failure's message can quote a record that the reader's label hides (`hidden`: the steps that read one). */
const quotesHidden = (row: WorkflowRunEventRow, hidden: ReadonlySet<string>): boolean =>
  !!row.stepId && hidden.has(row.stepId) && !!row.detail && !!row.detail.failure && typeof row.detail.failure === 'object' && !saysOnlyTheLabel(row.detail.failure);

/** That event for that reader: without the message, and without a hash made of it, as servedHashes says. The rest stays. */
function servedToLabelled(row: WorkflowRunEventRow, hidden: ReadonlySet<string>, first: number): Record<string, unknown> {
  const quotes = quotesHidden(row, hidden);
  const detail = quotes ? { ...row.detail, failure: { ...row.detail!.failure as Record<string, unknown>, message: WITHHELD_CLASSIFIED }, withheld: WITHHELD_CLASSIFIED } : row.detail;
  return { ...servedEvent(row, true), detail, ...servedHashes(row, first) };
}

/** One stored event as the export serves it. `firstWithheld` is the seq of the log's first event with a withheld field. */
export function servedEvent(row: WorkflowRunEventRow, asOwner: boolean, firstWithheld: number | null = isWithheld(row) ? row.seq : null): Record<string, unknown> {
  return {
    seq: row.seq, at: row.at, kind: row.kind, step_id: row.stepId, round: row.round, actor: row.actor, on_behalf_of: row.onBehalfOf,
    model: row.model, provider: row.provider, provenance_id: row.provenanceId,
    // An unkeyed sha256 of the output's value confirms a guessed value, so it is the owner's reader's alone.
    output_hash: asOwner || row.outputHash === null ? row.outputHash : 'withheld',
    detail: asOwner ? row.detail : withheldDetail(row.detail), ...servedHashes(row, asOwner ? null : firstWithheld),
  };
}

/**
 * One run's log, or null when this holder has no such run of this workflow (nor a row kept for its
 * log whose time is not up). `limit` and `offset` page the events; the chain verdict covers them all.
 * `reader`: whose classification labels the failure messages are served by, as the run itself is
 * (run-served.ts). A row kept for its log alone has no run left that says what a step read.
 */
export async function readRunLog(
  storage: Storage, holderGhii: string, workflowId: string, runId: string,
  opts: { limit?: number; offset?: number; asOwner: boolean; now?: string; reader?: ContentReader },
): Promise<RunLogExport | null> {
  const head = await readRunHead(storage, holderGhii, workflowId, runId);
  if (!head) return null;
  if (head.logOnlyUntil && head.logOnlyUntil <= (opts.now ?? new Date().toISOString())) return null;
  const all: WorkflowRunEventRow[] = [];
  if (typeof (storage as Partial<Storage>).listWorkflowRunEvents === 'function') {
    for (let offset = 0; offset < MAX_EVENTS_PER_RUN; offset += 500) {
      // This holder's log alone: the storage reads no other holder's lines under the same run id.
      const page = await storage.listWorkflowRunEvents(holderGhii, runId, { offset, limit: 500 });
      all.push(...page);
      if (page.length < 500) break;
    }
  }
  const limit = Math.min(Math.max(1, Math.floor(opts.limit ?? RUN_LOG_PAGE_DEFAULT)), RUN_LOG_PAGE_MAX);
  const offset = Math.max(0, Math.floor(opts.offset ?? 0));
  const firstWithheld = all.find(isWithheld)?.seq ?? null;
  // A caller that does not read as the owner is served no failure message at all, so the label is asked for the others.
  const run = opts.reader && opts.asOwner && all.some(r => r.stepId && r.detail?.failure) ? await readRun(storage, holderGhii, workflowId, runId) : null;
  const hidden = run ? await hiddenFailureSteps(storage, opts.reader!, holderGhii, run) : new Set<string>();
  const firstHidden = hidden.size ? all.find(r => quotesHidden(r, hidden))?.seq : undefined;
  const events = all.slice(offset, offset + limit)
    .map(r => (firstHidden !== undefined ? servedToLabelled(r, hidden, firstHidden) : servedEvent(r, opts.asOwner, firstWithheld)));
  return {
    run: {
      runId: head.runId, workflowId: head.workflowId, defVersion: head.defVersion, status: head.status,
      startedAt: head.startedAt, endedAt: head.endedAt, ...(head.logOnlyUntil ? { log_kept_until: head.logOnlyUntil } : {}),
    },
    events,
    chain: verifyLog(all, { ...(head.logged ? { logged: head.logged } : {}), ended: head.endedAt !== null }),
    page: { offset, limit, total: all.length, next_offset: offset + limit < all.length ? offset + limit : null },
  };
}

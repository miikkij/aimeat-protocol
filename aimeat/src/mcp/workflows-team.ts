/**
 * @file src/mcp/workflows-team.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The workspace half of the workflow MCP tools. A tool call that names `organism_id`
 *   and `ws` is about that workspace's workflow, as a REST request that names `?organism=&ws=` is
 *   (routes/workflows-team.ts). Each function here calls the service function the REST route calls
 *   (services/workflow/team-store.ts and team-ops.ts) with the session's caller, and turns a refusal
 *   into a tool error with the service's own code and message. Nothing here decides a right of its
 *   own. The three tools only a workspace workflow has (publish, consents, consent_set) are
 *   registered here too.
 * @structure workflowTeamTools(mcp, storage, config, caller, stepCaller) → { whereOf, invalidWhere,
 *   refused, target, list, get, save, remove, restore } · registers aimeat_workflow_publish,
 *   aimeat_workflow_consents, aimeat_workflow_consent_set
 * @usage const team = workflowTeamTools(mcp, storage, config, caller, stepCaller);
 *   const where = team.whereOf(a); if (where === 'invalid') return team.invalidWhere();
 * @version-history
 *   2026-12-26 — A restore keeps a signal stored before SIGNAL_LIMITS (utils/signal-limits.ts).
 *   v1.3.0 -- 2026-12-23 -- aimeat_workflow_publish takes draft_version and draft_at (F-7bcc39bd37); what follows a publish
 *     and a delete is services/workflow/after-save.ts (C6). Security review portion 40.
 *   v1.2.0 -- 2026-12-09 -- The read's health names `metrics_in`, the tool that answers the metrics from the runs' logs;
 *     the read itself reads no log (landing L6, security review finding 4).
 *   v1.1.0 -- 2026-12-05 -- The list names each workflow's owner.
 *   v1.0.0 -- 2026-12-05 -- Initial: the workflow MCP tools take organism_id and ws, and publish,
 *     consents and consent_set reach the chat path.
 */
import type { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import type { WorkflowCaller } from '../services/workflow-authority/step-authority.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { toolError, type ToolErrorResult } from './tool-error.js';
import { emitChange } from '../services/event-bus.js';
import { localAccountName } from '../utils/gaii.js';
import { teamHooks } from '../services/workflow/after-save.js';
import { listRuns } from '../services/workflow/store.js';
import { computeHealth, HEALTH_TREND_RUNS, HEALTH_TOOL } from '../services/workflow/health.js';
import { readTeamEntry } from '../services/workflow/team-registry.js';
import { teamWhereOf, type TeamWhere } from '../services/workflow/team-rules.js';
import { resolveTeamTarget, listConsentsOf, decideStepConsent, type TeamTarget } from '../services/workflow-team/team-ops.js';
import {
  teamStanding, mayWriteWorkspace, saveTeamDraft, publishTeamWorkflow, readTeamWorkflow, listTeamWorkflows,
  deleteTeamWorkflow, stepDoersOf, type TeamRefusal,
} from '../services/workflow/team-store.js';

/** A tool answer: the compact JSON, or a refusal (`isError`, `CODE: message`). */
type Answer = { content: Array<{ type: 'text'; text: string }>; isError?: true };

export function workflowTeamTools(
  mcp: McpServer,
  storage: Storage,
  config: AimeatConfig,
  caller: () => CallerContext,
  stepCaller: () => WorkflowCaller,
) {
  const deps = { storage, config };
  const text = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data) }] });
  const refused = (r: TeamRefusal): ToolErrorResult => toolError(r.code, r.message);
  const str = (v: unknown): string => (typeof v === 'string' ? v : '');

  /** The workspace a call names: both ids, or neither. */
  const whereOf = (a: Record<string, unknown>): TeamWhere | null | 'invalid' => teamWhereOf(a.organism_id, a.ws);
  const invalidWhere = (): ToolErrorResult =>
    toolError('INVALID_INPUT', 'A workspace workflow is named with both organism_id and ws, the ids of the organism and of the workspace. Leave both out for a workflow of your own.');

  /** The installed workspace workflow and the caller's standing in its workspace, as the route's `target` finds it. */
  const target = async (where: TeamWhere, id: string, mode: 'read' | 'write' | 'manage'): Promise<TeamTarget | ToolErrorResult> => {
    const out = await resolveTeamTarget(deps, caller(), where, id, mode);
    return out.ok ? out.target : refused(out);
  };

  /** GET /v1/workflows?organism=&ws=, one line per workflow so the answer stays small. */
  const list = async (where: TeamWhere): Promise<Answer> => {
    const who = caller();
    const stood = await teamStanding(deps, who, where);
    if (!stood.ok) return refused(stood);
    const workflows = await listTeamWorkflows(deps, where);
    const mayWrite = !(await mayWriteWorkspace(deps, who, where));
    return text({
      workflows: workflows.map(w => {
        const last = w.lastRun as { runId?: string; status?: string; startedAt?: string } | null;
        return {
          id: w.id, title: w.def?.title ?? w.draft?.def?.title ?? null, installed: w.installed, owner: w.owner,
          draft: w.draft ? { version: w.draft.version, by: w.draft.by, at: w.draft.at, ...(w.draft.errors ? { errors: w.draft.errors } : {}) } : null,
          published_version: w.published_version,
          last_run: last ? { runId: last.runId, status: last.status, startedAt: last.startedAt } : null,
        };
      }),
      count: workflows.length, organism: where.organism, ws: where.ws, manager: stood.standing.manager, may_write: mayWrite,
    });
  };

  /** GET /v1/workflows/:id?organism=&ws= */
  const get = async (where: TeamWhere, id: string): Promise<Answer> => {
    const who = caller();
    const stood = await teamStanding(deps, who, where);
    if (!stood.ok) return refused(stood);
    const view = await readTeamWorkflow(deps, where, id);
    if (!view) return toolError('NOT_FOUND', `This workspace has no workflow "${id}".`);
    const entry = view.installed ? await readTeamEntry(storage, config.nodeId, where.organism, where.ws, id) : null;
    const runs = entry && view.def ? (await listRuns(storage, entry.holderGhii, entry.installedId, { asOwner: false })).slice(0, HEALTH_TREND_RUNS) : [];
    const mayWrite = !(await mayWriteWorkspace(deps, who, where));
    return text({
      ...view, organism: where.organism, ws: where.ws, manager: stood.standing.manager, may_write: mayWrite,
      ...(view.def ? {
        // The trend of the last 20 runs; the metrics read the run logs, so they are aimeat_workflow_health's alone.
        health: { ...computeHealth(view.def, runs), metrics_in: HEALTH_TOOL }, doers: await stepDoersOf(deps, view.def),
        recentRuns: runs.slice(0, 5).map(r => ({ runId: r.runId, status: r.status, mode: r.mode, startedAt: r.startedAt, ...(r.reason ? { reason: r.reason } : {}) })),
      } : {}),
    });
  };

  /** PUT /v1/workflows/:id?organism=&ws= : a draft. */
  const save = async (where: TeamWhere, id: string, definition: unknown): Promise<Answer> => {
    const out = await saveTeamDraft(deps, caller(), where, id, definition);
    if (!out.ok) return refused(out);
    emitChange('workflows');
    return text({
      saved: true, ...out.data, organism: where.organism, ws: where.ws,
      note: 'Saved as a draft. It runs nothing until a manager of the workspace publishes it (aimeat_workflow_publish).',
    });
  };

  /** DELETE /v1/workflows/:id?organism=&ws= */
  const remove = async (where: TeamWhere, id: string, withRuns: boolean): Promise<Answer> => {
    const who = caller();
    const out = await deleteTeamWorkflow(deps, who, where, id, { withRuns, beforeRemove: teamHooks(deps, who).beforeRemove });
    if (!out.ok) return refused(out);
    emitChange('workflows');
    emitChange('organisms');
    return text({ deleted: id, runsDropped: withRuns, organism: where.organism, ws: where.ws });
  };

  /** An earlier installed version saved as the workspace's draft and published again, as routes/workflows-team.ts restore does. */
  const restore = async (t: TeamTarget, input: unknown, restoredFrom: number): Promise<Answer> => {
    const draft = await saveTeamDraft(deps, t.who, t.where, t.id, input, { storedDefinition: true });
    if (!draft.ok) return refused(draft);
    // The draft this restore wrote, and no other one saved over it.
    const out = await publishTeamWorkflow(deps, t.who, t.where, t.id, stepCaller(), teamHooks(deps, t.who), { version: draft.data.draft_version });
    if (!out.ok) return refused(out);
    return text({
      id: t.id, version: out.data.version, restored_from: restoredFrom, organism: t.where.organism, ws: t.where.ws,
      ...(out.data.warnings ? { warnings: out.data.warnings } : {}),
    });
  };

  const tool = (name: string, handler: (a: Record<string, unknown>) => Promise<Answer>): void => {
    mcp.registerTool(name, { description: descriptionFor(name), inputSchema: zodShapeFor(name), annotations: annotationsFor(name) }, handler as never);
  };

  // ── aimeat_workflow_publish — POST /v1/workflows/:id/publish?organism=&ws= ──
  tool('aimeat_workflow_publish', async (a) => {
    const where = whereOf(a);
    if (where === null || where === 'invalid') return invalidWhere();
    const id = str(a.id);
    const who = caller();
    // `draft_version` and `draft_at`: the draft the caller read, as aimeat_workflow_get answers it.
    const out = await publishTeamWorkflow(deps, who, where, id, stepCaller(), teamHooks(deps, who), {
      ...(typeof a.draft_version === 'number' ? { version: a.draft_version } : {}), ...(typeof a.draft_at === 'string' ? { at: a.draft_at } : {}),
    });
    if (!out.ok) return refused(out);
    const { def, ...rest } = out.data;
    return text({
      id: rest.id, version: rest.version, organism: where.organism, ws: where.ws,
      holder: localAccountName(rest.holderGhii),
      ...(rest.movedFrom ? { moved_from: localAccountName(rest.movedFrom) } : {}),
      steps: def.steps.length, consents: rest.consents, ...(rest.warnings ? { warnings: rest.warnings } : {}),
    });
  });

  // ── aimeat_workflow_consents — GET /v1/workflows/consents ──
  tool('aimeat_workflow_consents', async () => {
    const consents = await listConsentsOf(deps, caller());
    return text({ consents, count: consents.length });
  });

  // ── aimeat_workflow_consent_set — POST /v1/workflows/:id/steps/:stepId/consent?organism=&ws= ──
  tool('aimeat_workflow_consent_set', async (a) => {
    const where = whereOf(a);
    if (where === null || where === 'invalid') return invalidWhere();
    const out = await decideStepConsent(deps, caller(), where, str(a.id), str(a.step_id), { decision: a.decision, days: a.days, per_day: a.per_day });
    if (!out.ok) return refused(out);
    emitChange('workflows');
    return text(out.data);
  });

  return { whereOf, invalidWhere, refused, target, list, get, save, remove, restore };
}

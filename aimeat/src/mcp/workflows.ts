/**
 * @file workflows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP tools letting an agent author + operate Agent Workflows (declared, ordered agent
 *   pipelines with per-step input/output signals). Deliberately TIGHT — three tools: save, get,
 *   run. The full descriptor is passed as one `definition` object (validated server-side against the
 *   offer contract + DAG), so the surface stays small as the descriptor grows. Workflows belong to
 *   the owner (shared across their agents); an agent needs the `workflow:write` scope to author.
 * @structure registerWorkflowTools(mcp, storage, config, getAgentGaii, sessionScopes, caller)
 * @usage import { registerWorkflowTools } from './workflows.js';
 *   registerWorkflowTools(mcp, storage, config, () => agentGaii, scopes, caller);
 * @version-history
 *   2026-12-26 — A restore keeps a signal stored before SIGNAL_LIMITS (utils/signal-limits.ts).
 *   2026-12-25 — A save's `warnings` are those of after-save.ts alone; the costCapMorsels warning is gone.
 *   2026-12-24 — A run served with its observed values to an operator service's agent is one line on the
 *     person's feed (services/operator-services/read-log.ts; security review, item 49.5).
 *   2026-12-23 — Security review portion 40: a call without a workspace on an installed copy asks that its holder still
 *     reads the workspace (F-37fd79ebfb). Coherence remarks 2 and 3: aimeat_workflow_get without an id leaves the
 *     installed copies out, as GET /v1/workflows does, and aimeat_workflow_pending_inputs answers `cost`. What follows a
 *     save, a delete and a start is services/workflow/after-save.ts, so each writes its activity row here too (C6).
 *   2026-12-23 — aimeat_workflow_run_log passes the session's classification reader, as aimeat_workflow_run_get does
 *     (security review portion 39, coherence C4).
 *   2026-12-09 — Integrity and measurement (landing L6): aimeat_workflow_check calls what GET /v1/workflows/:id/check
 *     calls (integrity-check.ts) and aimeat_workflow_health what GET /v1/workflows/:id/health calls (the trend and the
 *     metrics from the run logs); aimeat_workflow_get's blueprint is the integrity graph, walked with the session's
 *     workspace read rule (security review of L6, finding 1), and its health is the trend alone with `metrics_in`
 *     naming the tool that has the metrics (finding 4); aimeat_workflow_save answers `integrity`, and
 *     aimeat_workflow_preflight passes the workspace read rule.
 *   2026-12-09 — Sub-workflow steps (landing L5): aimeat_workflow_save answers a sub-workflow refusal by its code and a
 *     saved one with `subflows` and `tree`; aimeat_workflow_compare and aimeat_workflow_fork call what their REST routes
 *     call (services/workflow/subflow-ops.ts).
 *   2026-12-08 — Cost guards (landing L4b): aimeat_workflow_save answers COST_CAP_REQUIRED and COST_CONFIRMATION_REQUIRED
 *     with the price, and a saved paid loop or fan-out with `cost` and `tasks`; the preflight carries both;
 *     aimeat_workflow_run answers COST_CAP_REQUIRED for a paid loop or fan-out with no cap.
 *   2026-12-08 — aimeat_workflow_pending_inputs names a loop's limit question (`loop`); the blueprint is imported
 *     from blueprint.ts, where it moved (workflow pipelines plan, landing L3).
 *   2026-12-08 — aimeat_workflow_run_log: a run's log with its hash chain checked, as GET
 *     /v1/workflows/:id/runs/:runId/log serves it (run-log-export.ts; workflow pipelines plan, landing L2).
 *   2026-12-05 — Every workflow tool takes organism_id and ws (both or neither): with them it is about that
 *     workspace's workflow and calls the service functions its REST route calls (workflows-team.ts). New:
 *     aimeat_workflow_publish, _consents and _consent_set. aimeat_workflow_pending_inputs answers a workspace
 *     question's workspace, addressees, kind of work, record and escalation. A personal delete of the installed
 *     copy of a workspace workflow answers WORKSPACE_WORKFLOW, as DELETE /v1/workflows/:id does.
 *   2026-12-05 — aimeat_workflow_save takes expected_version and answers the version it wrote; aimeat_workflow_get
 *     answers `version` and `health`. Nine new tools, each calling what its one REST route calls:
 *     aimeat_workflow_run_get, _versions, _restore, _history, _fold, _preflight, _cancel, _rerun and _delete.
 *   2026-11-04 — The running scheduler and workflow engine are read from nodeContext() (services/node-context.ts) in place of
 *     getActiveScheduler, getActiveWorkflowEngine (codebase analysis 2026-11-03, item D-i).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-20 — aimeat_workflow_save clears the workflow's open trigger refusal, as PUT
 *     /v1/workflows/:id does: the refusal pins the definition it refused, and "Run as me" on it
 *     answers DEFINITION_CHANGED once the definition is replaced (secaudit 2026-10,
 *     wf-run-as-owner-not-bound-to-refused-snapshot).
 *   2026-10-15 — aimeat_workflow_run in signals-only mode reads its run by id (getRun), as the REST
 *     route does; the run list it searched leaves checks out since 2026-08-30, so it answered empty
 *     steps and no status (feature-list audit #87).
 *   2026-10-05 — The caller is the session's CallerContext (services/caller-context.ts) instead of an object built here (secaudit 2026-10, C9).
 *   2026-10-06 — aimeat_workflow_save registers the catalog's schema (secaudit 2026-10 follow-up, Part B).
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.7.3 — 2026-09-26 — aimeat_workflow_save's definition says an ai step's call holds its share of
 *     maxCostUsd until it answers, the share is one attempt, and a step expected to cost more than the
 *     whole cap starts alone (secaudit 2026-09, A6-11).
 *   v1.7.2 — 2026-09-26 — aimeat_workflow_save's definition says what maxCostUsd counts and that an
 *     ai step starts only when its expected cost fits in what is left (secaudit 2026-09, A6-11).
 *   v1.7.1 — 2026-09-26 — The caller's account name comes from localAccountName (utils/gaii.ts),
 *     which keeps a visitor from another node whole (secaudit 2026-09, F-1).
 *   v1.7.0 — 2026-09-25 — A save records this session's agent as the workflow's saver, and
 *     aimeat_workflow_get's recent runs carry `reason` when the node stopped or refused a run.
 *   v1.6.0 — 2026-09-25 — aimeat_workflow_save answers `warnings` when the definition set
 *     costCapMorsels, which does nothing; the definition's description names maxCostUsd.
 *   v1.5.0 — 2026-09-24 — aimeat_workflow_save and aimeat_workflow_run pass the session's scopes, and
 *     answer SCOPE_DENIED when a step needs a word the session lacks, as the HTTP door does.
 *   v1.4.0 — 2026-09-09 — aimeat_workflow_run says when nothing started: `skipped: true` and the id
 *     of the run already in flight, which the engine had returned bare as if it were new.
 *   v1.3.0 — 2026-08-30 — aimeat_workflow_run takes `vars` and `target`. POST /v1/workflows/:id/run
 *     has read both since the CRUD phase; this tool was written against the body as it stood before
 *     and never caught up, so a workflow that takes input could only be run at its defaults from a
 *     chat session. A tool with no input is a constant. The same two fields were missing from the
 *     connector MCP and the CLI dispatch, which is the three-surface rule in the flesh.
 *   v1.2.0 — 2026-07-16 — Human-in-the-loop: aimeat_workflow_pending_inputs (waiting-human roster) +
 *     aimeat_workflow_answer (relay the owner's decision to a parked step).
 *   v1.1.0 — 2026-07-06 — aimeat_workflow_save gains opt-in propose-then-confirm (propose:true →
 *     diff + single-use payload-bound confirm_token; plain saves unchanged). Server MCP only.
 *   v1.0.0 — 2026-06-13 — Phase 8: tight MCP surface (save/get/run) for agent-authored workflows.
 */
import { McpServer } from '@modelcontextprotocol/server';
import { pendingHumanInputs } from '../services/workflow/lifecycle.js';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { emitChange } from '../services/event-bus.js';
import { localAccountName } from '../utils/gaii.js';
import { nodeContext } from '../services/node/context.js';
import { HUMAN_TIMEOUT_MIN_DEFAULT } from '../services/workflow/engine.js';
import {
  saveWorkflow, getWorkflow, listWorkflows, listRuns, getRun, validateWorkflow, deleteWorkflow, type SaveResult,
} from '../services/workflow/store.js';
import { buildBlueprint } from '../services/workflow/blueprint.js';
import { afterWorkflowSave, afterWorkflowDelete, noteRunStarted } from '../services/workflow/after-save.js';
import { readWorkflow, listDefVersions, getDefVersion, defInputOf } from '../services/workflow-record/def-versions.js';
import { foldRuns, readRunSummary, RETENTION } from '../services/workflow/run-retention.js';
import { computeHealth, healthWithMetrics, HEALTH_TREND_RUNS, HEALTH_TOOL } from '../services/workflow/health.js';
import { checkWorkflow } from '../services/workflow/integrity-check.js';
import { readsWorkspace } from '../services/workflow/team-store.js';
import { personalRefusal } from '../services/workflow/team-holder.js';
import { preflightWorkflow } from '../services/workflow/preflight.js';
import { readRunLog } from '../services/workflow/run-log-export.js';
import { compareSubflowStep, forkWorkflow } from '../services/workflow/subflow-ops.js';
import { toolError, type ToolErrorResult } from './tool-error.js';
import { workflowTeamTools } from './workflows-team.js';
import type { TeamTarget } from '../services/workflow-team/team-ops.js';
import { readerForAgent } from '../services/classification/reader.js';
import { readsAsOwner } from '../services/owner-scope/scope-read.js';
import { noteServiceRead } from '../services/operator-services/read-log.js';
import { runKey } from '../services/workflow-authority/run-store.js';
import { mintConfirmToken, verifyConfirmToken, ConfirmTokenError } from '../services/operator-record/confirm.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import type { CallerContext } from '../services/caller-context.js';

export function registerWorkflowTools(
  mcp: McpServer,
  storage: Storage,
  config: AimeatConfig,
  getAgentGaii: () => string,
  _sessionScopes: string[] = [],
  /** The session's caller (services/caller-context.ts). */
  caller: () => CallerContext,
): void {
  const agentGaii = getAgentGaii();
  const owner = localAccountName(agentGaii);
  const ownerGhii = `${owner}@${config.nodeId}`;
  // This session answers for what a workflow's steps do, at save and at start, on the same words
  // the HTTP route asks (services/workflow-authority/step-authority.ts). An MCP session is always an agent's,
  // and a save records that agent as the saver a trigger's run answers to (trigger-authority.ts).
  // Read per call from the session caller, so the scopes are the current request's.
  const stepCaller = (): { roles: string[]; scopes: string[]; principal: string } => {
    const session = caller();
    return { roles: [...session.roles], scopes: [...session.scopes], principal: session.principal };
  };

  const text = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data) }] });
  const err = (msg: string) => ({ content: [{ type: 'text' as const, text: msg }], isError: true });

  // A call that names organism_id and ws is about that workspace's workflow (workflows-team.ts).
  const team = workflowTeamTools(mcp, storage, config, caller, stepCaller);
  /** The installed workflow a call is about: the caller's own, or a workspace workflow's installed copy under its holder. */
  interface Subject { ghii: string; name: string; id: string; team?: TeamTarget }
  const failed = (s: Subject | ToolErrorResult): s is ToolErrorResult => 'isError' in s;
  /** Why the caller's own workflow `id` is not theirs to use: an installed copy whose workspace they no longer read (team-holder.ts). Null when it is. */
  const personalSubject = async (id: string): Promise<ToolErrorResult | null> => {
    const refusal = await personalRefusal({ storage, config }, ownerGhii, id);
    return refusal ? toolError(refusal.code, refusal.message) : null;
  };
  /**
   * As the REST route's `team.enter(mode)`: `read` asks the workspace's read rule, `write`
   * also its write rule, `manage` a manager of the workspace. A call that names no workspace is the
   * caller's own workflow.
   */
  const subjectOf = async (a: Record<string, unknown>, id: string, mode: 'read' | 'write' | 'manage'): Promise<Subject | ToolErrorResult> => {
    const where = team.whereOf(a);
    if (where === 'invalid') return team.invalidWhere();
    if (!where) return await personalSubject(id) ?? { ghii: ownerGhii, name: owner, id };
    const t = await team.target(where, id, mode);
    if ('isError' in t) return t;
    return { ghii: t.holderGhii, name: t.holderName, id: t.installedId, team: t };
  };

  /** What follows a save, as on the REST route (after-save.ts), and its warnings. */
  const afterSave = async (saved: SaveResult): Promise<{ warnings?: string[] }> => {
    const warnings = await afterWorkflowSave({ storage, config }, { def: saved.def!, version: saved.version, holderGhii: ownerGhii, by: agentGaii });
    return warnings.length ? { warnings } : {};
  };

  // ── aimeat_workflow_save ──
  mcp.registerTool(
    'aimeat_workflow_save',
    {
        description: descriptionFor('aimeat_workflow_save'),
        // The catalog's schema, which carries the definition text this tool wrote (secaudit 2026-10 follow-up, Part B).
        inputSchema: zodShapeFor('aimeat_workflow_save'),
        annotations: annotationsFor('aimeat_workflow_save'),
    },
    async (a) => {
      if (!owner) return err('Could not resolve caller owner');

      // A workspace workflow is saved as the workspace's draft (PUT /v1/workflows/:id?organism=&ws=),
      // which reads neither a proposal nor a version: refused by name rather than dropped.
      const where = team.whereOf(a);
      if (where === 'invalid') return team.invalidWhere();
      if (where) {
        if (a.propose !== undefined || a.confirm_token !== undefined || a.expected_version !== undefined) {
          return toolError('INVALID_INPUT', 'propose, confirm_token and expected_version are for a workflow of your own. A workspace workflow is saved as a draft with id and definition, and a manager of the workspace publishes it.');
        }
        return team.save(where, a.id, a.definition);
      }

      // Operator propose-then-confirm (opt-in; plain saves stay untouched).
      if (a.propose && !a.confirm_token) {
        const current = await getWorkflow(storage, ownerGhii, a.id);
        const INPUT_FIELDS = ['title', 'description', 'trigger', 'vars', 'steps', 'on_step_fail', 'llm'] as const;
        const diff: Record<string, { from: unknown; to: unknown }> = {};
        const cur = (current ?? {}) as Record<string, unknown>;
        const next = a.definition as Record<string, unknown>;
        for (const f of INPUT_FIELDS) {
          if (JSON.stringify(cur[f] ?? null) !== JSON.stringify(next[f] ?? null)) {
            diff[f] = { from: cur[f] ?? null, to: next[f] ?? null };
          }
        }
        const token = await mintConfirmToken(agentGaii, 'workflow_save', { id: a.id, definition: a.definition });
        return text({
          mode: 'proposal',
          id: a.id,
          exists: !!current,
          diff,
          confirm_token: token,
          expires_in_seconds: 600,
          instructions: 'Show this diff to the owner. To apply EXACTLY this definition, call again with the same id + definition plus confirm_token. Any change invalidates the token.',
        });
      }
      if (a.confirm_token) {
        try {
          await verifyConfirmToken(a.confirm_token, agentGaii, 'workflow_save', { id: a.id, definition: a.definition });
        } catch (e) {
          if (e instanceof ConfirmTokenError) return err(`${e.code}: ${e.message}`);
          throw e;
        }
      }

      const result = await saveWorkflow(storage, config, ownerGhii, owner, a.id, a.definition, agentGaii, stepCaller(),
        { ...(typeof a.expected_version === 'number' ? { expectedVersion: a.expected_version } : {}) });
      if (result.denied) return err(`SCOPE_DENIED: ${result.denied.message}`);
      // The caller named the version it read and the workflow is at another one: nothing was saved.
      if (result.conflict) return toolError('VERSION_CONFLICT', `${result.errors?.[0] ?? 'the workflow changed since it was read'} (current_version: ${result.conflict.currentVersion})`);
      // A paid loop or fan-out without maxCostUsd, or without the confirmed price: the code, the reason and the price (cost-save.ts).
      if (result.costRefusal) return toolError(result.costRefusal.code, `${result.errors?.[0] ?? ''}\ncost: ${JSON.stringify(result.costRefusal.cost)}`);
      // A sub-workflow step refused (subflow-validation.ts): its code, and CONTRACT_BROKEN's diff.
      if (result.refusal) return toolError(result.refusal.code, `${result.refusal.message}${result.refusal.details ? `\ndetails: ${JSON.stringify(result.refusal.details)}` : ''}`);
      if (!result.ok) return err(`Validation failed:\n- ${(result.errors ?? []).join('\n- ')}`);
      // `warnings`: saved, and its timer stays paused, said where the AI that saved it reads the answer.
      const warned = await afterSave(result);
      return text({
        saved: true, id: a.id, version: result.version, trigger: result.def!.trigger.kind, steps: result.def!.steps.length, ...warned,
        ...(result.cost ? { cost: result.cost } : {}), ...(result.tasks ? { tasks: result.tasks } : {}),
        ...(result.subflows ? { subflows: result.subflows, tree: result.tree } : {}),
        ...(result.integrity ? { integrity: result.integrity } : {}),
      });
    },
  );

  // ── aimeat_workflow_get ──
  mcp.registerTool(
    'aimeat_workflow_get',
    {
        description: descriptionFor('aimeat_workflow_get'),
        inputSchema: zodShapeFor('aimeat_workflow_get'),
        annotations: annotationsFor('aimeat_workflow_get'),
    },
    async (a) => {
      const where = team.whereOf(a);
      if (where === 'invalid') return team.invalidWhere();
      if (where) return a.id ? team.get(where, a.id) : team.list(where);
      if (!a.id) {
        // As GET /v1/workflows: the installed copy of a workspace workflow belongs to its workspace's list.
        const defs = (await listWorkflows(storage, ownerGhii)).filter(d => !d.scope);
        return text({ workflows: defs.map(d => ({ id: d.id, trigger: d.trigger.kind, steps: d.steps.length })), count: defs.length });
      }
      const refused = await personalSubject(a.id);
      if (refused) return refused;
      const stored = await readWorkflow(storage, ownerGhii, a.id);
      if (!stored) return err(`Workflow "${a.id}" not found`);
      const def = stored.def;
      const v = await validateWorkflow(storage, config, owner, def, def.scope);
      // The blueprint is the integrity graph, as GET /v1/workflows/:id/blueprint answers it (integrity-check.ts).
      // A sub-workflow of a workspace this session does not read is named only (security review of L6, finding 1).
      const graph = v.ok && v.resolved ? (await checkWorkflow({ storage, config }, ownerGhii, owner, a.id, { def, validated: v, mayRead: readsWorkspace({ storage, config }, caller()) }))?.graph : null;
      const blueprint = v.ok && v.resolved ? graph ?? buildBlueprint(def, v.resolved) : { stale: true, errors: v.errors };
      // `reason` when the node ended a run itself or did not start it (a spending limit, a refused
      // trigger start), so the owner's AI can say why without a second call.
      const all = await listRuns(storage, ownerGhii, a.id);
      const runs = all.slice(0, 5)
        .map(r => ({ runId: r.runId, status: r.status, mode: r.mode, startedAt: r.startedAt, ...(r.reason ? { reason: r.reason } : {}) }));
      // `health`: the trend over the last 20 runs. The metrics read the run logs, so they are aimeat_workflow_health's alone.
      return text({ definition: def, version: stored.version, blueprint, recentRuns: runs, health: { ...computeHealth(def, all.slice(0, HEALTH_TREND_RUNS)), metrics_in: HEALTH_TOOL } });
    },
  );

  /** Register one workflow tool whose description, schema and annotations are its catalog entry's. */
  const tool = (name: string, handler: (a: Record<string, unknown>) => Promise<ReturnType<typeof text> | ReturnType<typeof toolError>>): void => {
    mcp.registerTool(name, { description: descriptionFor(name), inputSchema: zodShapeFor(name), annotations: annotationsFor(name) }, handler as never);
  };
  const str = (v: unknown): string => (typeof v === 'string' ? v : '');
  const noEngine = () => toolError('UNAVAILABLE', 'Workflow engine not started');

  /** A run of the person's own workflow served with its observed values, for their feed line on an operator service's reads. */
  const noteRunRead = (s: { id: string; team?: unknown }, runId: string): void => {
    if (!s.team && readsAsOwner(caller())) noteServiceRead(caller().principal, [{ key: runKey(s.id, runId) }]);
  };

  // Each tool below calls what its REST route calls, so a check is written once.

  // ── aimeat_workflow_run_get — GET /v1/workflows/:id/runs/:runId ──
  tool('aimeat_workflow_run_get', async (a) => {
    // A run holds what its signals read out of the owner's records, so a session that does not read
    // those records as the owner is served the states without the values (run-redaction.ts).
    // A workspace workflow's observed values are workspace records, which its readers read anyway.
    const s = await subjectOf(a, str(a.id), 'read');
    if (failed(s)) return s;
    const session = caller();
    const run = await getRun(storage, s.ghii, s.id, str(a.run_id),
      readerForAgent({ storage, config }, agentGaii, [...session.scopes]), { asOwner: s.team ? true : readsAsOwner(session) });
    if (!run) return toolError('NOT_FOUND', `Run "${str(a.run_id)}" not found. A run older than the ones the workflow keeps is one line in aimeat_workflow_history.`);
    noteRunRead(s, str(a.run_id));
    return text(run);
  });

  // ── aimeat_workflow_run_log — GET /v1/workflows/:id/runs/:runId/log ──
  tool('aimeat_workflow_run_log', async (a) => {
    // Read by the run's own rules: the session's own workflow, or the workspace's read rule (subjectOf).
    const s = await subjectOf(a, str(a.id), 'read');
    if (failed(s)) return s;
    const log = await readRunLog(storage, s.ghii, s.id, str(a.run_id), {
      ...(typeof a.limit === 'number' ? { limit: a.limit } : {}), ...(typeof a.offset === 'number' ? { offset: a.offset } : {}),
      asOwner: s.team ? true : readsAsOwner(caller()), reader: readerForAgent({ storage, config }, agentGaii, [...caller().scopes]),
    });
    if (!log) return toolError('NOT_FOUND', `Run "${str(a.run_id)}" not found, or its log is no longer kept.`);
    noteRunRead(s, str(a.run_id));
    return text(log);
  });

  // ── aimeat_workflow_compare — GET /v1/workflows/:id/steps/:stepId/compare ──
  tool('aimeat_workflow_compare', async (a) => {
    const s = await subjectOf(a, str(a.id), 'read');
    if (failed(s)) return s;
    const out = await compareSubflowStep({ storage, config }, caller(), { holderGhii: s.ghii, id: s.id }, str(a.step_id), typeof a.version === 'number' ? a.version : undefined);
    return out.ok ? text(out.data) : toolError(out.code, out.message);
  });

  // ── aimeat_workflow_check — GET /v1/workflows/:id/check ──
  tool('aimeat_workflow_check', async (a) => {
    const s = await subjectOf(a, str(a.id), 'read');
    if (failed(s)) return s;
    const report = await checkWorkflow({ storage, config }, s.ghii, s.name, s.id, { mayRead: readsWorkspace({ storage, config }, caller()) });
    return report ? text(report) : toolError('NOT_FOUND', `Workflow "${str(a.id)}" not found`);
  });

  // ── aimeat_workflow_health — GET /v1/workflows/:id/health ──
  tool('aimeat_workflow_health', async (a) => {
    const s = await subjectOf(a, str(a.id), 'read');
    if (failed(s)) return s;
    const def = await getWorkflow(storage, s.ghii, s.id);
    if (!def) return toolError('NOT_FOUND', `Workflow "${str(a.id)}" not found`);
    return text(await healthWithMetrics(storage, s.ghii, def, await listRuns(storage, s.ghii, s.id)));
  });

  // ── aimeat_workflow_fork — POST /v1/workflows/:id/fork ──
  tool('aimeat_workflow_fork', async (a) => {
    const s = await subjectOf(a, str(a.id), 'read');
    if (failed(s)) return s;
    if (a.version !== undefined && !(typeof a.version === 'number' && Number.isSafeInteger(a.version) && a.version > 0)) return toolError('INVALID_INPUT', 'version is a whole number from 1.');
    const out = await forkWorkflow({ storage, config }, caller(), stepCaller(),
      { holderGhii: s.ghii, id: s.id, name: str(a.id), ...(s.team ? { where: s.team.where } : {}) }, str(a.new_id), typeof a.version === 'number' ? a.version : undefined);
    if (!out.ok) return toolError(out.code, out.message);
    const { save, ...data } = out.data;
    // A personal copy is a save like any other: its trigger is synced, as on the REST route.
    const warned = save?.def ? await afterSave(save) : {};
    emitChange('workflows');
    return text({ ...data, ...warned });
  });

  // ── aimeat_workflow_versions — GET /v1/workflows/:id/versions ──
  tool('aimeat_workflow_versions', async (a) => {
    const s = await subjectOf(a, str(a.id), 'read');
    if (failed(s)) return s;
    const listed = await listDefVersions(storage, s.ghii, s.id);
    if (!listed) return toolError('NOT_FOUND', `Workflow "${str(a.id)}" not found`);
    if (typeof a.version !== 'number') return text(listed);
    const at = await getDefVersion(storage, s.ghii, s.id, a.version);
    if (!at) return toolError('NOT_FOUND', `Version ${a.version} of workflow "${str(a.id)}" is not kept. The kept versions are ${listed.versions.map(v => v.version).join(', ')}.`);
    return text({ ...listed, version: a.version, definition: at });
  });

  // ── aimeat_workflow_restore — POST /v1/workflows/:id/versions/:version/restore ──
  tool('aimeat_workflow_restore', async (a) => {
    if (!owner) return toolError('INVALID_INPUT', 'Could not resolve caller owner');
    const id = str(a.id);
    const version = typeof a.version === 'number' ? a.version : NaN;
    const s = await subjectOf(a, id, 'manage');
    if (failed(s)) return s;
    const stored = await readWorkflow(storage, s.ghii, s.id);
    if (!stored) return toolError('NOT_FOUND', `Workflow "${id}" not found`);
    if (stored.version === version) return toolError('ALREADY_CURRENT', `Version ${version} is the current version of workflow "${id}".`);
    const at = Number.isSafeInteger(version) && version > 0 ? await getDefVersion(storage, s.ghii, s.id, version) : null;
    if (!at) return toolError('NOT_FOUND', `Version ${String(a.version)} of workflow "${id}" is not kept`);
    // A workspace workflow's earlier version goes back through its workspace: a draft, then a publish.
    if (s.team) return team.restore(s.team, defInputOf(at), version);
    // A restore is a save of that version, on the version just read, under the checks of any save.
    const result = await saveWorkflow(storage, config, ownerGhii, owner, id, defInputOf(at), agentGaii, stepCaller(), { expectedVersion: stored.version, storedDefinition: true });
    if (result.denied) return toolError('SCOPE_DENIED', result.denied.message);
    if (result.conflict) return toolError('VERSION_CONFLICT', `${result.errors?.[0] ?? 'the workflow changed meanwhile'} (current_version: ${result.conflict.currentVersion})`);
    if (!result.ok) return toolError('WORKFLOW_INVALID', `That version can no longer be saved:\n- ${(result.errors ?? []).join('\n- ')}`);
    return text({ id, restored_from: version, version: result.version, ...await afterSave(result) });
  });

  // ── aimeat_workflow_history — GET /v1/workflows/:id/history ──
  tool('aimeat_workflow_history', async (a) => {
    const id = str(a.id);
    const s = await subjectOf(a, id, 'read');
    if (failed(s)) return s;
    if (!(await getWorkflow(storage, s.ghii, s.id))) return toolError('NOT_FOUND', `Workflow "${id}" not found`);
    const [summary, pending] = await Promise.all([
      readRunSummary(storage, s.ghii, s.id),
      foldRuns(storage, s.ghii, s.id, { auto: false, dryRun: true }),
    ]);
    return text({
      runs: summary.runs, count: summary.runs.length, folded: summary.folded, foldable: pending.waiting,
      keeps: { runs: RETENTION.keepRuns, failed_days: RETENTION.keepFailedDays, checks: RETENTION.keepChecks, summary_lines: RETENTION.summaryMax },
    });
  });

  // ── aimeat_workflow_fold — POST /v1/workflows/:id/history/fold ──
  tool('aimeat_workflow_fold', async (a) => {
    const id = str(a.id);
    const s = await subjectOf(a, id, 'manage');
    if (failed(s)) return s;
    if (!(await getWorkflow(storage, s.ghii, s.id))) return toolError('NOT_FOUND', `Workflow "${id}" not found`);
    const r = await foldRuns(storage, s.ghii, s.id, { auto: false });
    emitChange('workflows');
    return text({ folded: r.folded, dropped: r.dropped });
  });

  // ── aimeat_workflow_preflight — GET /v1/workflows/:id/preflight ──
  tool('aimeat_workflow_preflight', async (a) => {
    const engine = nodeContext().workflow;
    if (!engine) return noEngine();
    const id = str(a.id);
    const s = await subjectOf(a, id, 'read');
    if (failed(s)) return s;
    // It reads the owner's records and can spend the owner's AI, so it costs what a check costs
    // (services/workflow-authority/step-authority.ts, signals-only).
    const pre = await preflightWorkflow({ storage, config, engine }, s.ghii, s.name, s.id, undefined, stepCaller(), { mayRead: readsWorkspace({ storage, config }, caller()) });
    if (!pre.ok && pre.notFound) return toolError('NOT_FOUND', `Workflow "${id}" not found`);
    if (!pre.ok && pre.denied) return toolError('SCOPE_DENIED', pre.denied.message);
    if (!pre.ok) return toolError('WORKFLOW_STALE', `This workflow cannot run as it is: ${(pre.errors ?? []).join('; ')}`);
    return text(pre.preflight);
  });

  // ── aimeat_workflow_cancel — POST /v1/workflows/:id/runs/:runId/cancel ──
  tool('aimeat_workflow_cancel', async (a) => {
    const engine = nodeContext().workflow;
    if (!engine) return noEngine();
    const s = await subjectOf(a, str(a.id), 'write');
    if (failed(s)) return s;
    const ok = await engine.cancelRun(s.ghii, s.id, str(a.run_id));
    if (!ok) return toolError('RUN_NOT_CANCELLABLE', 'Run not found or already finished');
    emitChange('workflows');
    return text({ cancelled: str(a.run_id) });
  });

  // ── aimeat_workflow_rerun — POST /v1/workflows/:id/runs/:runId/steps/:stepId/rerun ──
  tool('aimeat_workflow_rerun', async (a) => {
    const engine = nodeContext().workflow;
    if (!engine) return noEngine();
    const s = await subjectOf(a, str(a.id), 'write');
    if (failed(s)) return s;
    const r = await engine.rerunStep(s.ghii, s.id, str(a.run_id), str(a.step_id), stepCaller(), agentGaii);
    if (!r.ok) return toolError(r.code, r.message);
    emitChange('workflows');
    return text({ runId: str(a.run_id), stepId: str(a.step_id), reset: r.reset, note: 'The run continues; read it with aimeat_workflow_run_get.' });
  });

  // ── aimeat_workflow_delete — DELETE /v1/workflows/:id ──
  tool('aimeat_workflow_delete', async (a) => {
    const id = str(a.id);
    const where = team.whereOf(a);
    if (where === 'invalid') return team.invalidWhere();
    if (where) return team.remove(where, id, a.with_runs === true);
    // The installed copy of a workspace workflow goes with its workspace record, never alone, as on
    // DELETE /v1/workflows/:id: a personal delete would leave the workspace's workflow published and
    // running nothing.
    const scoped = (await getWorkflow(storage, ownerGhii, id))?.scope;
    if (scoped) {
      return toolError('WORKSPACE_WORKFLOW', `"${id}" is the installed copy of the workspace workflow "${scoped.id}". Delete it in its workspace: call again with id "${scoped.id}", organism_id "${scoped.organism}" and ws "${scoped.ws}".`);
    }
    const ok = await deleteWorkflow(storage, ownerGhii, id, { withRuns: a.with_runs === true });
    if (!ok) return toolError('NOT_FOUND', `Workflow "${id}" not found`);
    await afterWorkflowDelete({ storage, config }, { id, holderGhii: ownerGhii, deleted: { accountGhii: ownerGhii, by: agentGaii, name: id } });
    return text({ deleted: id, runsDropped: a.with_runs === true });
  });

  // ── aimeat_workflow_run ──
  mcp.registerTool(
    'aimeat_workflow_run',
    {
        description: descriptionFor('aimeat_workflow_run'),
        inputSchema: zodShapeFor('aimeat_workflow_run'),
        annotations: annotationsFor('aimeat_workflow_run'),
    },
    async (a) => {
      const engine = nodeContext().workflow;
      if (!engine) return err('Workflow engine not started');
      // Same mapping POST /v1/workflows/:id/run makes, because a chat session and an HTTP caller
      // asking for the same trial must get the same run. `target` is meaningless without a full
      // run, exactly as it is on the route.
      const mode = a.mode === 'full' ? (a.target === 'sandbox' ? 'full-sandbox' : 'full-live') : 'signals-only';
      const s = await subjectOf(a, a.id, 'write');
      if (failed(s)) return s;
      // A workspace workflow's run records the member who started it by hand.
      const result = await engine.startRun(s.ghii, s.name, s.id, {
        mode, ...(a.vars ? { vars: a.vars } : {}), caller: stepCaller(),
        ...(s.team ? { startedBy: caller().owner } : {}),
      });
      if ('error' in result) {
        // A paid loop or fan-out with no spending limit: its code and the reason (cost-guards.ts).
        if (result.code) return toolError(result.code, (result.error[0] ?? '').replace(/^COST_CAP_REQUIRED: /, ''));
        return err(result.denied ? `SCOPE_DENIED: ${result.denied.message}` : `Could not start run:\n- ${result.error.join('\n- ')}`);
      }
      // Nothing started. The id is the run that IS in flight, and the caller needs to know it is not
      // theirs: a skip that looks like a start is the failure no metric shows.
      if (result.skipped) {
        return text({
          runId: result.runId, mode, skipped: true,
          note: 'Nothing was started: a run of this workflow is already in flight and this is its id. Wait for it, or set parallel: true on the workflow to let runs overlap.',
        });
      }
      noteRunStarted({ storage, config }, { holderGhii: s.ghii, workflowId: s.id, runId: result.runId, mode, by: agentGaii });
      // For signals-only the run completes synchronously — return the per-step verdicts inline.
      if (a.mode === 'signals-only') {
        // By id, as POST /v1/workflows/:id/run reads it: the run list leaves checks out, and this is
        // a check, so a lookup in the list found nothing and answered empty steps (feature-list audit #87).
        const run = await getRun(storage, s.ghii, s.id, result.runId);
        const steps = run ? Object.fromEntries(Object.entries(run.steps).map(([k, s]) => [k, s.state])) : {};
        return text({ runId: result.runId, status: run?.status, steps });
      }
      // The mode that actually ran, not the one asked for: a sandbox run writes to prefixed keys,
      // and a caller told "full" would go looking for its output in the wrong place.
      return text({ runId: result.runId, mode, note: 'Dispatched; poll aimeat_workflow_get for run status.' });
    },
  );

  // ── aimeat_workflow_pending_inputs ──
  mcp.registerTool(
    'aimeat_workflow_pending_inputs',
    {
        description: descriptionFor('aimeat_workflow_pending_inputs'),
        inputSchema: zodShapeFor('aimeat_workflow_pending_inputs'),
        annotations: annotationsFor('aimeat_workflow_pending_inputs'),
    },
    async () => {
      // The walk and the deadline arithmetic are services/workflow/lifecycle.ts. A deadline
      // computed two ways is a deadline: an agent told one time and the dashboard showing another
      // is worse than either being wrong on its own.
      const pending = await pendingHumanInputs(storage, config.nodeId, ownerGhii, HUMAN_TIMEOUT_MIN_DEFAULT, config);
      const inputs = pending.map(p => ({
        workflow_id: p.workflowId, run_id: p.runId, step_id: p.stepId,
        question: p.question, asked_at: p.askedAt, deadline: p.deadline,
        ...(p.work ? { work: p.work } : {}), ...(p.aboutKey ? { about_key: p.aboutKey } : {}),
        // A loop's limit question: answer accept, more (the rounds in `other`) or stop.
        ...(p.loop ? { loop: p.loop } : {}),
        // A run at its cost cap: answer raise (US dollars in `other`) or stop.
        ...(p.cost ? { cost: p.cost } : {}),
        // A workspace workflow's question: answer it with these two ids, as one of the members in `to`.
        ...(p.organism ? { organism_id: p.organism, ws: p.ws, to: p.to ?? [] } : {}),
        ...(p.escalatedFrom ? { escalated_from: p.escalatedFrom } : {}),
        ...(p.escalatesAt ? { escalates_at: p.escalatesAt, escalates_to: p.escalatesTo } : {}),
      }));
      return text({ inputs, count: inputs.length });
    },
  );

  // ── aimeat_workflow_answer ──
  mcp.registerTool(
    'aimeat_workflow_answer',
    {
        description: descriptionFor('aimeat_workflow_answer'),
        inputSchema: zodShapeFor('aimeat_workflow_answer'),
        annotations: annotationsFor('aimeat_workflow_answer'),
    },
    async (a) => {
      const engine = nodeContext().workflow;
      if (!engine) return err('Workflow engine not started');
      const s = await subjectOf(a, a.workflow_id, 'read');
      if (failed(s)) return s;
      // A workspace workflow's question is answered by a member it was put to: the engine judges the
      // caller's account against the names fixed when it was asked (NOT_ASKED otherwise).
      const session = caller();
      const result = await engine.onHumanAnswer(s.ghii, s.id, a.run_id, a.step_id, {
        picks: a.picks, other: a.other, by: agentGaii,
        ...(s.team ? { owner: session.owner, scopes: [...session.scopes] } : {}),
      });
      if (!result.ok) return toolError(result.code, result.error);
      return text({ answered: a.step_id, run_id: a.run_id, note: 'Step green; the run advanced. Poll aimeat_workflow_get for status.' });
    },
  );
}

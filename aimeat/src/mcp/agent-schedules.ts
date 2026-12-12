/**
 * @file agent-schedules.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP tools letting an agent create and manage its own recurring
 *   schedules. The server owns the clock: create, update and delete go through
 *   services/schedule/write.ts, the same service the /v1/schedules routes use, which
 *   stores the record and arms it on the live Scheduler. Kinds:
 *     - ai         : server-side OpenRouter completion over predefined memory keys
 *     - agent_task : materialise a task into the agent's own queue each fire
 *     - extension  : run an installed extension action (zero-token)
 *   Plus aimeat_schedule_trigger, which runs one now so a freshly created schedule can be
 *   PROVEN rather than assumed, and aimeat_schedule_report_internal, which writes the agent's
 *   self-reported internal scheduler mirror (agents.<name>.scheduler) for display in the UI.
 * @structure
 *   - registerAgentScheduleTools() — registers the schedule tools on an McpServer
 * @usage
 *   import { registerAgentScheduleTools } from './agent-schedules.js';
 *   registerAgentScheduleTools(mcp, storage, config, () => agentGaii, emitResourceUpdated, emitResourceListChanged, scopes, caller);
 * @version-history
 *   2026-12-12 — aimeat_schedule_create hands `function` and `function_version` to createScheduleRecord (AI functions phase 2).
 *   2026-11-13 — aimeat_schedule_update hands purpose, constraints and input to updateScheduleRecord,
 *     as PATCH /v1/schedules/:id does (unit 3b).
 *   2026-11-13 — aimeat_schedule_create hands enabled and constraints to createScheduleRecord, as
 *     POST /v1/schedules does (structure programme 2026-11, unit 3b).
 *   2026-11-02 — aimeat_schedule_create and aimeat_schedule_update forward `deliver` (services/task-result-delivery.ts).
 *   2026-10-27 — aimeat_schedule_update answers `approval_request` when the agent's new instruction to a
 *     sibling's ai schedule waits for the owner (services/schedule-instruction-hold.ts; secaudit2026oct26).
 *   2026-10-25 — aimeat_schedule_list without workflow:read lists the schedules the agent may manage
 *     (canManageSchedule: its own and its sibling agents') and those that target it; app-made and
 *     ecosystem-app-made schedules, with their prompts, need workflow:read as on GET /v1/schedules
 *     (secaudit2026oct22, aimeat_schedule_list:createdByAgent-filter-without-word).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-20 — The write caller names the session's kind and roles, as the REST door does, so
 *     canManageSchedule can tell an agent from an ecosystem app (secaudit 2026-10).
 *   2026-10-05 — The caller is the session's CallerContext (services/caller-context.ts) instead of an object built here (secaudit 2026-10, C9).
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.5.0 — 2026-09-29 — aimeat_schedule_create takes kind 'refinery' (input { prefix }).
 *   v1.4.0 — 2026-09-27 — aimeat_schedule_list takes `detail` (each schedule's prompt, description, purpose
 *     and input) and aimeat_schedule_update takes `prompt` (services/schedule-prompt.ts, via the update service).
 *   v1.3.1 — 2026-09-26 — The caller's account name comes from localAccountName (utils/gaii.ts),
 *     which keeps a visitor from another node whole (secaudit 2026-09, F-1).
 *   v1.3.0 — 2026-09-05 — An extension schedule can carry the action's own `input` (and an
 *     `instance_id`), which POST /v1/schedules has stored since it was written while no tool surface
 *     declared it. Until now every scheduled action ran on its built-in defaults, which is rarely
 *     what a clock is for.
 *   v1.2.0 — 2026-08-13 — aimeat_schedule_trigger: run one now, through the same
 *     services/schedule-write.ts the HTTP trigger route uses. Creating a morning job from a chat
 *     was possible; proving it works before the user is told it works was not.
 *   v1.1.0 — 2026-08-11 — August 2026 audit step 8: create, update and delete go through
 *     services/schedule-write.ts, the same service POST/PATCH/DELETE /v1/schedules use. The record
 *     these tools built by hand had drifted from the route's: description and purpose were stored
 *     whole where HTTP cuts them to 2000 and 500 characters, an edit accepted any string as a cron
 *     where HTTP validates it, and a target agent that does not exist was caught for agent_task only.
 *   v1.0.0 — 2026-06-03 — Initial: agent-created recurring schedules + internal mirror
 */
import { McpServer } from '@modelcontextprotocol/server';
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { parseGAII, localAccountName } from '../utils/gaii.js';
import { emitChange } from '../services/event-bus.js';
import { createScheduleRecord, updateScheduleRecord, deleteScheduleRecord, triggerScheduleRecord, canManageSchedule } from '../services/schedule/write.js';
import { scopeIsCovered } from '../utils/scope-coverage.js';
import type { ScheduleWriteCaller } from '../services/schedule/write.js';
import { writeMemoryRecord } from '../services/memory/write.js';
import { schedulePromptOf } from '../services/schedule/prompt.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import type { CallerContext } from '../services/caller-context.js';

export function registerAgentScheduleTools(
  mcp: McpServer,
  storage: Storage,
  config: AimeatConfig,
  getAgentGaii: () => string,
  _emitResourceUpdated: (agentGaii: string, uri: string) => void,
  _emitResourceListChanged: (agentGaii: string) => void,
  /** The session's own scopes, for the per-kind gate in services/schedule/gate.ts. */
  sessionScopes: string[] = [],
  /** The session's caller (services/caller-context.ts). */
  caller: () => CallerContext,
): void {
  const agentGaii = getAgentGaii();
  const parsed = parseGAII(agentGaii);
  const owner = parsed ? localAccountName(agentGaii) : '';
  const ownerScope = `${owner}@${config.nodeId}`;
  const selfName = agentGaii.split('#')[0];

  const text = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data) }] });
  const err = (msg: string) => ({ content: [{ type: 'text' as const, text: msg }], isError: true });

  /**
   * This session in the terms services/schedule/write.ts speaks. An MCP session is an agent acting
   * for its owner and never an owner session, so the per-kind scope is checked rather than bypassed,
   * and everything these tools create is createdByAgent (the agent may manage its own schedules,
   * the owner may manage all of them). The session's kind is named rather than assumed, as the REST
   * door names it: canManageSchedule refuses an ecosystem app every schedule but its own, and
   * reading the kind from one place is what keeps the two doors from drifting (secaudit 2026-10).
   */
  const writeCaller = (): ScheduleWriteCaller => {
    const session = caller();
    return {
      owner, identity: agentGaii, isOwnerSession: false, scopes: sessionScopes,
      roles: [...session.roles],
      isApp: session.kind === 'app',
      isEcosystem: session.kind === 'ecosystem',
    };
  };

  // ── aimeat_schedule_create ──
  mcp.registerTool(
    'aimeat_schedule_create',
    {
        description: descriptionFor('aimeat_schedule_create'),
        inputSchema: zodShapeFor('aimeat_schedule_create'),
        annotations: annotationsFor('aimeat_schedule_create'),
    },
    async (a) => {
      if (!owner) return err('Could not resolve caller owner');

      // A schedule an agent creates is targeted at that agent by default, so it shows up in the
      // agent's own view; an agent_task may name a sibling agent under the same owner instead.
      const targetName = a.kind === 'agent_task' ? (a.target_agent ?? selfName) : selfName;

      // The write itself lives in services/schedule/write.ts, the service POST /v1/schedules calls:
      // the gate, the per-kind input checks, the record build, the store, and registering the job on
      // the live clock. The body field names below are the aliases the route already accepts, so
      // there is nothing to translate at the seam.
      const out = await createScheduleRecord({ storage, config }, writeCaller(), {
        kind: a.kind,
        cron: a.cron,
        timezone: a.timezone,
        display_name: a.display_name,
        description: a.description,
        purpose: a.purpose,
        agent_name: targetName,
        prompt: a.prompt,
        input_keys: a.input_keys,
        system_prompt: a.system_prompt,
        model: a.model,
        output_key: a.output_key,
        task_title: a.task_title,
        task_description: a.task_description,
        deliver: a.deliver,
        extension_name: a.extension_name,
        action_id: a.action_id,
        input: a.input,
        instance_id: a.instance_id,
        // A function schedule: the AI function and its version (services/ai-functions/schedule-job.ts).
        ...(a.function !== undefined ? { function: a.function } : {}),
        ...(a.function_version !== undefined ? { function_version: a.function_version } : {}),
        // Paused at birth, and the guards, as POST /v1/schedules takes them.
        ...(a.enabled !== undefined ? { enabled: a.enabled } : {}),
        ...(a.constraints !== undefined ? { constraints: a.constraints } : {}),
      });
      if (!out.ok) return err(`${out.code}: ${out.message}`);
      const created = out.schedule;
      return text({ created: true, schedule_id: created.id, kind: created.type, cron: created.cron, display_name: created.displayName });
    },
  );

  // ── aimeat_schedule_list ──
  mcp.registerTool(
    'aimeat_schedule_list',
    {
        description: descriptionFor('aimeat_schedule_list'),
        inputSchema: zodShapeFor('aimeat_schedule_list'),
        annotations: annotationsFor('aimeat_schedule_list'),
    },
    async ({ detail }) => {
      const all = await storage.listScheduledJobs({ ownerScope });
      // Without a word: the schedules this agent may manage (its own and its sibling agents', the
      // canManageSchedule rule) and those that target it. createdByAgent alone is also true for an
      // app-made and an ecosystem-app-made schedule, and those, with their prompts, are the
      // owner-wide list GET /v1/schedules gives on workflow:read, so a session holding that word
      // keeps the list it had (secaudit2026oct22).
      const withWord = scopeIsCovered(sessionScopes, 'workflow:read');
      const self = writeCaller();
      const mine = all.filter(j => j.agentGaii === agentGaii
        || (withWord ? j.createdByAgent : canManageSchedule(self, ownerScope, j)));
      return text({
        schedules: mine.map(j => ({
          id: j.id, display_name: j.displayName, kind: j.type, cron: j.cron, timezone: j.timezone,
          enabled: j.enabled, last_run_at: j.lastRunAt, last_run_result: j.lastRunResult,
          next_run_at: j.nextRunAt, run_count: j.runCount, created_by_agent: j.createdByAgent,
          // What the schedule tells the model or the agent on every fire (services/schedule/prompt.ts).
          ...(detail ? { ...schedulePromptOf(j), description: j.description ?? null, purpose: j.purpose ?? null, input: j.input ?? null } : {}),
        })),
        total: mine.length,
      });
    },
  );

  // ── aimeat_schedule_update (pause/resume/edit) ──
  mcp.registerTool(
    'aimeat_schedule_update',
    {
        description: descriptionFor('aimeat_schedule_update'),
        inputSchema: zodShapeFor('aimeat_schedule_update'),
        annotations: annotationsFor('aimeat_schedule_update'),
    },
    async (a) => {
      // Same service as PATCH /v1/schedules/:id, which means an edit here is judged the way an edit
      // there is: only a schedule this agent created, and a cron expression that parses.
      const out = await updateScheduleRecord({ storage, config }, writeCaller(), a.schedule_id, {
        enabled: a.enabled,
        cron: a.cron,
        timezone: a.timezone,
        display_name: a.display_name,
        prompt: a.prompt,
        deliver: a.deliver,
        // As PATCH /v1/schedules/:id takes them; a new input is re-checked per kind in the service.
        purpose: a.purpose,
        constraints: a.constraints,
        input: a.input,
      });
      if (!out.ok) return err(`${out.code}: ${out.message}`);
      return text({
        updated: true, schedule_id: a.schedule_id,
        ...(a.prompt !== undefined && out.schedule ? { prompt: schedulePromptOf(out.schedule).prompt } : {}),
        // An instruction held for the owner (services/schedule/instruction-hold.ts) is answered pending.
        ...(out.approval_request ? { approval_request: out.approval_request } : {}),
        ...(out.warnings ? { warnings: out.warnings } : {}),
      });
    },
  );

  // ── aimeat_schedule_delete (cancel) ──
  mcp.registerTool(
    'aimeat_schedule_delete',
    {
        description: descriptionFor('aimeat_schedule_delete'),
        inputSchema: zodShapeFor('aimeat_schedule_delete'),
        annotations: annotationsFor('aimeat_schedule_delete'),
    },
    async (a) => {
      const out = await deleteScheduleRecord({ storage, config }, writeCaller(), a.schedule_id);
      if (!out.ok) return err(`${out.code}: ${out.message}`);
      return text({ deleted: a.schedule_id });
    },
  );

  // ── aimeat_schedule_trigger (run now) ──
  // The proving step. A schedule that has never fired is a guess, so the tool that creates one is
  // worth little without the one that runs it while the caller is still there to read the result.
  mcp.registerTool(
    'aimeat_schedule_trigger',
    {
        description: descriptionFor('aimeat_schedule_trigger'),
        inputSchema: zodShapeFor('aimeat_schedule_trigger'),
        annotations: annotationsFor('aimeat_schedule_trigger'),
    },
    async (a) => {
      // Same service as POST /v1/schedules/:id/trigger: same manage rule, same clock, same outcome.
      const out = await triggerScheduleRecord({ storage, config }, writeCaller(), a.schedule_id);
      if (!out.ok) return err(`${out.code}: ${out.message}`);
      const { code, taskId, detail } = out.outcome;
      // The outcome is relayed whole, and `succeeded` is stated rather than left to be inferred:
      // 'busy', 'limited' and 'error' all come back from a call that did not throw, and a caller
      // reading only "triggered: true" would report a working job that wrote nothing.
      return text({
        triggered: true,
        succeeded: code === 'created' || code === 'ran',
        outcome: code,
        ...(taskId ? { task_id: taskId } : {}),
        ...(detail ? { reason: detail } : {}),
        next: 'Read the key this job writes to and check it has content. That is the proof, not this reply.',
      });
    },
  );

  // ── aimeat_schedule_report_internal ──
  // Agents that run their OWN cron (outside AIMEAT) publish a structured mirror
  // so the owner can see those schedules alongside AIMEAT-managed ones.
  mcp.registerTool(
    'aimeat_schedule_report_internal',
    {
        description: descriptionFor('aimeat_schedule_report_internal'),
        inputSchema: zodShapeFor('aimeat_schedule_report_internal'),
        annotations: annotationsFor('aimeat_schedule_report_internal'),
    },
    async (a) => {
      const key = `agents.${selfName}.scheduler`;
      const now = new Date().toISOString();
      const entries = a.entries.map(e => ({ id: e.id ?? randomUUID(), ...e }));
      // The mirror is a memory record, so it answers to memory's rules. Writing it straight to
      // storage meant no value-size limit, no key ceiling, no byte budget, no archive guard, no
      // schema lock and no memory change event — and the entries list is an unbounded array from the
      // caller, so the ceiling was the only thing that would ever have bounded it.
      const session = caller();
      const written = await writeMemoryRecord({ storage, config }, {
        ...session.principalView,
        targetGaii: session.principal,
      }, {
        key,
        value: { version: 1, updatedAt: now, entries },
        visibility: 'owner',
        tags: ['scheduler', 'internal'],
        pipeline: 'mcp.schedule_report_internal',
        ownerScoped: true,
      });
      if (!written.ok) return err(`${written.code}: ${written.message}`);
      emitChange('scheduler');
      return text({ reported: true, count: entries.length, key });
    },
  );
}

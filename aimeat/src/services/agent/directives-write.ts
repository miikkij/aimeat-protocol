/**
 * @file src/services/agent/directives-write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Writing and resetting the directives of ONE agent: its purpose, rules, memory areas,
 *   resources and budget limits. One implementation behind PUT and DELETE /v1/agents/:name/directives
 *   and aimeat_agent_description_set.
 *
 *   WHO. The owner in person, and another agent of the owner holding agent:write (Jouni, 2026-12-25;
 *   it was the owner's alone from 2026-10-14). Never the agent the directives are about: they hold its
 *   own rules and its own budget limits, and an agent does not set what binds it.
 *
 *   PARTIAL WRITE. The record is edited section by section, from several tabs and by several agents. The
 *   schema fills an omitted section with its default, so the sections written are the ones the RAW
 *   body names, in one storage statement (patchAgentDirectives; F-19ece15f24).
 * @structure DirectivesDeps · DirectivesRefusal · directivesView(record) · writeAgentDirectives(...) · resetAgentDirectives(...)
 * @usage const out = await writeAgentDirectives({ storage, config, webhook }, caller, 'worker', req.body);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Extracted from routes/agent-directives.ts, with the agent caller added
 *     (security review, item E1.2).
 */
import type { AimeatConfig } from '../../config.js';
import type { AgentRecord, AgentDirectivesRecord, Storage } from '../../storage/interface.js';
import type { AgentDirectivesSections } from '../../storage/repositories/agent-directives.repository.js';
import { AgentDirectivesSchema } from '../../models/agent-directives-schemas.js';
import { agentGaiiFromIdentifier } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import type { CallerContext } from '../caller-context.js';
import { emitChange } from '../event-bus.js';
import { emitResourceUpdated } from '../resource-events.js';
import { requiredAgentRefusal } from '../operator-services-record/required.js';
import type { createWebhookDispatcher } from '../webhook-dispatcher.js';
import { siblingActRefusal } from './sibling-act.js';
import { recordAgentAct } from '../agent-record/act-feed.js';

export interface DirectivesDeps {
  storage: Storage;
  config: AimeatConfig;
  /** The agent webhook fan-out, when the caller holds one (the HTTP router does, MCP does not). */
  webhook?: ReturnType<typeof createWebhookDispatcher>;
}

export interface DirectivesRefusal {
  ok: false;
  status: number;
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

const AGENT_WRITE = 'agent:write';

/** The stored record in the words the API uses. */
export function directivesView(record: AgentDirectivesRecord): Record<string, unknown> {
  return {
    agent_gaii: record.agentGaii,
    purpose: record.purpose,
    rules: record.rules,
    memory_areas: record.memoryAreas.map(ma => ({
      key_prefix: ma.keyPrefix, description: ma.description, schema: ma.schema, csm_id: ma.csmId,
    })),
    resources: record.resources,
    updated_at: record.updatedAt,
    ...(record.budgetLimits ? {
      budget_limits: {
        max_tokens_per_task: record.budgetLimits.maxTokensPerTask,
        max_tokens_per_day: record.budgetLimits.maxTokensPerDay,
        max_tasks_per_day: record.budgetLimits.maxTasksPerDay,
        alert_threshold: record.budgetLimits.alertThreshold,
      },
    } : {}),
  };
}

/** The agent whose directives this caller may write, or why not. */
async function targetOf(
  deps: DirectivesDeps, caller: CallerContext, identifier: string,
): Promise<{ ok: true; agentGaii: string; agent: AgentRecord } | DirectivesRefusal> {
  const agentGaii = agentGaiiFromIdentifier(identifier, caller.owner, deps.config.nodeId);
  const refused = await siblingActRefusal(deps, caller, agentGaii, [AGENT_WRITE], {
    what: 'Changing the directives of an agent',
    own: 'An agent does not write its own directives, which hold its own rules and budget limits.',
  });
  if (refused) return { ...refused, details: refused.details ? { ...refused.details } : undefined };
  const agent = await deps.storage.getAgent(agentGaii);
  if (!agent) return { ok: false, status: 404, code: 'NOT_FOUND', message: `Agent '${identifier}' not found` };
  return { ok: true, agentGaii, agent };
}

/** Write the sections `rawBody` names and leave the others as they are. */
export async function writeAgentDirectives(
  deps: DirectivesDeps, caller: CallerContext, identifier: string, rawBody: unknown,
): Promise<{ ok: true; record: AgentDirectivesRecord; agent: AgentRecord } | DirectivesRefusal> {
  const target = await targetOf(deps, caller, identifier);
  if (!target.ok) return target;
  const { agentGaii, agent } = target;

  const parsed = AgentDirectivesSchema.safeParse(rawBody);
  if (!parsed.success) {
    return { ok: false, status: 400, code: 'INVALID_INPUT', message: parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ') };
  }
  const body = parsed.data;
  const raw = (rawBody ?? {}) as Record<string, unknown>;

  // A required operator service's agent (services/operator-services-record/required.ts), field by field:
  // purpose, rules, memory areas and resources are the person's instructions and material, and stay
  // open. budget_limits caps how much the agent runs, which is the operator's to decide.
  if ('budget_limits' in raw) {
    const required = await requiredAgentRefusal(deps.storage, deps.config, agentGaii, 'setting its budget limits');
    if (required) return { ok: false, status: 403, code: required.code, message: required.message };
  }

  const sections: AgentDirectivesSections = {};
  if ('purpose' in raw) sections.purpose = body.purpose;
  if ('rules' in raw) sections.rules = body.rules;
  if ('memory_areas' in raw) {
    sections.memoryAreas = body.memory_areas.map(ma => ({
      keyPrefix: ma.key_prefix, description: ma.description, schema: ma.schema, csmId: ma.csm_id,
    }));
  }
  if ('resources' in raw) sections.resources = body.resources;
  if ('budget_limits' in raw) {
    sections.budgetLimits = body.budget_limits
      ? {
          maxTokensPerTask: body.budget_limits.max_tokens_per_task,
          maxTokensPerDay: body.budget_limits.max_tokens_per_day,
          maxTasksPerDay: body.budget_limits.max_tasks_per_day,
          alertThreshold: body.budget_limits.alert_threshold,
        }
      : null;
  }
  const now = new Date().toISOString();
  const record = await deps.storage.patchAgentDirectives(agentGaii, sections, now);

  // Push: webhook + MCP notification (parallel, fire-and-forget)
  if (deps.webhook) {
    const changedSections: string[] = [];
    if (body.purpose !== undefined) changedSections.push('purpose');
    if (body.rules) changedSections.push('rules');
    if (body.memory_areas) changedSections.push('memory_areas');
    if (body.resources) changedSections.push('resources');
    if (body.budget_limits) changedSections.push('budget_limits');
    if (changedSections.length > 0) {
      deps.webhook.dispatchWebhookEvent(agentGaii, 'directive.updated', {
        changed_sections: changedSections,
        rule_count: record.rules?.length ?? 0,
        memory_area_count: record.memoryAreas?.length ?? 0,
        resource_count: record.resources?.length ?? 0,
        updated_at: now,
      });
    }
  }
  try { emitResourceUpdated(agentGaii, `aimeat://agents/${agent.name}/directives`); } catch (err) { logger.warn('resources: MCP not connected', { error: String(err) }); }
  emitChange('agent-directives');
  await recordAgentAct(deps, caller, { act: 'directives_set', name: agent.name, subject: agentGaii });
  return { ok: true, record, agent };
}

/** Take the agent's own directives away; the node's and the owner's rules stay in force. */
export async function resetAgentDirectives(
  deps: DirectivesDeps, caller: CallerContext, identifier: string,
): Promise<{ ok: true; deleted: boolean; agent: AgentRecord } | DirectivesRefusal> {
  const target = await targetOf(deps, caller, identifier);
  if (!target.ok) return target;
  // The operator's limits on a required service's agent go with the record, so an agent of the person
  // does not take them away; the person's own reset stays as it was.
  if (!caller.inPerson) {
    const required = await requiredAgentRefusal(deps.storage, deps.config, target.agentGaii, 'removing its budget limits');
    if (required) return { ok: false, status: 403, code: required.code, message: required.message };
  }
  const deleted = await deps.storage.deleteAgentDirectives(target.agentGaii);
  emitChange('agent-directives');
  if (deleted) await recordAgentAct(deps, caller, { act: 'directives_reset', name: target.agent.name, subject: target.agentGaii });
  return { ok: true, deleted, agent: target.agent };
}

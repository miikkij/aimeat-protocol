/**
 * @file src/mcp/admin-usage-watch.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The usage watch on the node's MCP endpoint, for the operator's AI: aimeat_admin_usage_watch
 *   (where the watch stands, its findings, one finding, a timeline) and aimeat_admin_usage_watch_decide
 *   (correct, confirm or dismiss a finding, or apply the demo profile). Each calls the service the
 *   REST routes call (services/usage-watch/investigate.ts), so both say the same and both are logged.
 * @structure registerAdminUsageWatchTools(mcp, storage, config, getAgentGaii, scopes, caller)
 * @usage registerAdminUsageWatchTools(mcp, storage, config, () => agentGaii, scopes, caller);
 *   The steps: aimeat_admin_usage_watch_steps (the operator's) and aimeat_usage_watch_mine (the person's
 *   own), over services/usage-watch/steps.ts, which the REST routes call too.
 * @version-history
 *   v1.1.0 — 2026-12-17 — aimeat_admin_usage_watch_steps and aimeat_usage_watch_mine (slice 5).
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-).
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { toolError } from './tool-error.js';
import { resolveOperatorAgentName, OPERATOR_AGENT_REFUSAL } from '../services/owner/lifecycle.js';
import { changeNodeSettings } from '../services/config/admin-view.js';
import { provenanceOf } from '../services/config/provenance.js';
import { closeMcpSessionsForGaii } from './session-registry.js';
import {
  confirmFinding, correctFinding, demoProfileChanges, dismissFinding, readFinding, readFindings, readTimeline, watchOverview,
} from '../services/usage-watch/investigate.js';
import { NEVER_AUTOMATIC, type StepKind, type WatchClass, type WatchSeverity } from '../services/usage-watch/types.js';
import { autoStepsOf } from '../services/usage-watch/steps-policy.js';
import { findingsOfPerson, investigationBundle } from '../services/usage-watch/bundle.js';
import { listFindings } from '../services/usage-watch/findings-store.js';
import { logLook } from '../services/usage-watch/investigate.js';
import { fromSigma, rulesToSigma } from '../services/usage-watch/sigma.js';
import { stixBundle } from '../services/usage-watch/stix.js';
import { currentRules } from '../services/usage-watch/watch.js';
import { answerReview, decideStep, listSteps, requestReview, stepsOfPerson, takeStep, type StepAnswer } from '../services/usage-watch/steps.js';
import type { CallerContext } from '../services/caller-context.js';

const text = (payload: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(payload) }] });
const refuse = (message: string) => ({ content: [{ type: 'text' as const, text: message }], isError: true });

interface ReadInput {
  view?: string; id?: string; status?: string; class?: string; min_severity?: string; rule?: string; kind?: number;
  actor?: string; source?: string; target?: string; act?: string; from?: string; to?: string; days?: number; limit?: number;
  format?: string;
}

export function registerAdminUsageWatchTools(
  mcp: McpServer,
  storage: Storage,
  config: AimeatConfig,
  getAgentGaii: () => string,
  /** This session's granted scopes: operator:admin is asked of them at call time. */
  scopes: readonly string[],
  caller: () => CallerContext,
): void {
  const agentGaii = getAgentGaii();
  const operatorName = () => resolveOperatorAgentName(storage, agentGaii, scopes);
  const by = () => ({ principal: agentGaii });

  mcp.registerTool('aimeat_admin_usage_watch', { description: descriptionFor('aimeat_admin_usage_watch'),
    inputSchema: zodShapeFor('aimeat_admin_usage_watch'), annotations: annotationsFor('aimeat_admin_usage_watch') },
    async (input: ReadInput) => {
      if (!(await operatorName())) return refuse(OPERATOR_AGENT_REFUSAL);
      const view = input.view ?? 'overview';
      if (view === 'overview') return text(await watchOverview(config, storage, by()));
      if (view === 'findings') {
        return text(await readFindings(config, storage, by(), {
          ...(input.status ? { status: input.status as 'open' | 'confirmed' | 'dismissed' } : {}),
          ...(input.class ? { class: input.class as WatchClass } : {}),
          ...(input.min_severity ? { min_severity: input.min_severity as WatchSeverity } : {}),
          rule: input.rule, kind: input.kind, actor: input.actor, source: input.source, days: input.days, limit: input.limit,
        }));
      }
      if (view === 'finding') {
        if (!input.id) return toolError('INVALID_INPUT', 'view "finding" takes `id`, from view "findings".');
        const f = await readFinding(config, storage, by(), input.id);
        return f ? text({ finding: f }) : toolError('NOT_FOUND', 'No finding has this id; findings older than the retention are gone.');
      }
      if (view === 'timeline') {
        if (!input.actor && !input.source && !input.target && !input.act) return toolError('INVALID_INPUT', 'view "timeline" takes at least one of actor, source, target or act.');
        return text(await readTimeline(config, storage, by(), {
          actor: input.actor, source: input.source, target: input.target, act: input.act, from: input.from, to: input.to, limit: input.limit,
        }));
      }
      if (view === 'bundle') {
        if (!input.id) return toolError('INVALID_INPUT', 'view "bundle" takes `id`, from view "findings".');
        const b = await investigationBundle(config, storage, by(), input.id);
        return b ? text(b) : toolError('NOT_FOUND', 'No finding has this id; findings older than the retention are gone.');
      }
      if (view === 'rules') {
        const { rules, problems } = currentRules(config);
        return text(input.format === 'sigma' ? { sigma: rulesToSigma(rules) } : { rules, problems });
      }
      if (view === 'stix') {
        const { items } = await listFindings(storage, config.nodeId, config.usageWatchRetentionDays, { days: input.days, limit: 1000, status: input.status === 'open' ? 'open' : 'confirmed' });
        logLook(by(), 'usage_watch.stix', { returned: items.length });
        return text(stixBundle(items, config));
      }
      return toolError('INVALID_INPUT', 'view is overview, findings, finding, timeline, bundle, rules or stix.');
    });

  mcp.registerTool('aimeat_admin_usage_watch_decide', { description: descriptionFor('aimeat_admin_usage_watch_decide'),
    inputSchema: zodShapeFor('aimeat_admin_usage_watch_decide'), annotations: annotationsFor('aimeat_admin_usage_watch_decide') },
    async ({ decision, id, class: cls, note, sigma, save }: { decision: string; id?: string; class?: string; note?: string; sigma?: string; save?: boolean }) => {
      if (!(await operatorName())) return refuse(OPERATOR_AGENT_REFUSAL);
      if (decision === 'demo_profile') {
        const r = await changeNodeSettings({ config, storage, provenance: provenanceOf(config), closeMcpSessions: closeMcpSessionsForGaii }, caller().auth, demoProfileChanges());
        return r.ok ? text({ applied: r.applied, errors: r.errors }) : toolError(r.code, r.message);
      }
      if (decision === 'import_rule') {
        if (!sigma?.trim() || sigma.length > 100_000) return toolError('INVALID_INPUT', 'sigma is the rule\'s YAML, at most 100 000 characters.');
        const out = fromSigma(sigma);
        if (!out.ok) return toolError('INVALID_INPUT', out.message);
        if (save !== true) return text({ rule: out.rule, saved: false });
        const current = (Array.isArray(config.usageWatchCustomRules) ? config.usageWatchCustomRules : []) as Array<{ id?: string }>;
        const r = await changeNodeSettings({ config, storage, provenance: provenanceOf(config), closeMcpSessions: closeMcpSessionsForGaii }, caller().auth,
          [{ path: 'usage_watch.custom_rules', value: [...current.filter(x => x?.id !== out.rule.id), out.rule] }]);
        if (!r.ok) return toolError(r.code, r.message);
        if (r.errors?.length) return toolError('INVALID_INPUT', String((r.errors[0] as { message?: string }).message ?? 'the rule was refused'));
        return text({ rule: out.rule, saved: true });
      }
      if (!id) return toolError('INVALID_INPUT', `decision "${decision}" takes \`id\`, from aimeat_admin_usage_watch.`);
      const r = decision === 'correct' ? await correctFinding(config, storage, by(), id, cls, note)
        : decision === 'confirm' ? await confirmFinding(config, storage, by(), id, note)
        : decision === 'dismiss' ? await dismissFinding(config, storage, by(), id, note)
        : { ok: false as const, code: 'INVALID_INPUT' as const, message: 'decision is correct, confirm, dismiss or demo_profile' };
      if (!r.ok) return toolError(r.code, r.message);
      return text({ finding: r.finding, ...('incident' in r && r.incident ? { incident: r.incident } : {}) });
    });

  mcp.registerTool('aimeat_admin_usage_watch_steps', { description: descriptionFor('aimeat_admin_usage_watch_steps'),
    inputSchema: zodShapeFor('aimeat_admin_usage_watch_steps'), annotations: annotationsFor('aimeat_admin_usage_watch_steps') },
    async (input: StepsInput) => {
      if (!(await operatorName())) return refuse(OPERATOR_AGENT_REFUSAL);
      const action = input.action;
      if (action === 'list') return text({ steps: await listSteps(storage, config.nodeId, input.status), auto_steps: [...autoStepsOf(config.usageWatchAutoSteps)] });
      let r: StepAnswer;
      if (action === 'take' || action === 'request') {
        const kind = (input.kind ?? '') as StepKind;
        const external = action === 'request';
        const hold = !external || (autoStepsOf(config.usageWatchAutoSteps).has(kind) && !NEVER_AUTOMATIC.has(kind));
        r = await takeStep({
          kind, target: (input.target && typeof input.target === 'object') ? input.target : {}, reason: input.reason ?? '',
          hours: input.hours ?? 24, delay_ms: input.delay_ms, defer_hours: input.defer_hours, finding: input.finding,
          by: agentGaii, via: external ? 'external' : 'operator', hold,
        });
      } else if (!input.id) {
        return toolError('INVALID_INPUT', `action "${action}" takes \`id\`, from action "list".`);
      } else if (action === 'answer') {
        r = await answerReview(input.id, input.answer, agentGaii);
      } else {
        r = await decideStep(input.id, action, agentGaii, { defer_hours: input.defer_hours });
      }
      return r.ok ? text({ step: r.step }) : toolError(r.code, r.message);
    });

  // The person's own: the steps on their account and a review request. The account holder's own
  // agent only; the route's rule, asked here of the same caller.
  mcp.registerTool('aimeat_usage_watch_mine', { description: descriptionFor('aimeat_usage_watch_mine'),
    inputSchema: zodShapeFor('aimeat_usage_watch_mine'), annotations: annotationsFor('aimeat_usage_watch_mine') },
    async (input: { action?: string; id?: string; note?: string }) => {
      const c = caller();
      if (c.visitor || (c.kind !== 'owner' && c.kind !== 'agent')) return toolError('FORBIDDEN', 'Only the account holder or their own agent reads the steps on an account.');
      if ((input.action ?? 'list') === 'list') {
        return text({ steps: await stepsOfPerson(storage, config.nodeId, c.ownerGhii), findings: await findingsOfPerson(storage, config, c.ownerGhii) });
      }
      if (input.action !== 'review') return toolError('INVALID_INPUT', 'action is list or review.');
      if (!input.id) return toolError('INVALID_INPUT', 'action "review" takes `id`, from action "list".');
      const r = await requestReview(c.ownerGhii, input.id, input.note);
      return r.ok ? text({ step: r.step }) : toolError(r.code, r.message);
    });
}

interface StepsInput {
  action: string; id?: string; status?: string; kind?: string; target?: Record<string, unknown>; hours?: number;
  delay_ms?: number; reason?: string; finding?: string; defer_hours?: number; answer?: string;
}

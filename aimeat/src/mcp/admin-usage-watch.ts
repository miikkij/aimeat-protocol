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
 * @version-history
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
import type { WatchClass, WatchSeverity } from '../services/usage-watch/types.js';
import type { CallerContext } from '../services/caller-context.js';

const text = (payload: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(payload) }] });
const refuse = (message: string) => ({ content: [{ type: 'text' as const, text: message }], isError: true });

interface ReadInput {
  view?: string; id?: string; status?: string; class?: string; min_severity?: string; rule?: string; kind?: number;
  actor?: string; source?: string; target?: string; act?: string; from?: string; to?: string; days?: number; limit?: number;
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
      return toolError('INVALID_INPUT', 'view is overview, findings, finding or timeline.');
    });

  mcp.registerTool('aimeat_admin_usage_watch_decide', { description: descriptionFor('aimeat_admin_usage_watch_decide'),
    inputSchema: zodShapeFor('aimeat_admin_usage_watch_decide'), annotations: annotationsFor('aimeat_admin_usage_watch_decide') },
    async ({ decision, id, class: cls, note }: { decision: string; id?: string; class?: string; note?: string }) => {
      if (!(await operatorName())) return refuse(OPERATOR_AGENT_REFUSAL);
      if (decision === 'demo_profile') {
        const r = await changeNodeSettings({ config, storage, provenance: provenanceOf(config), closeMcpSessions: closeMcpSessionsForGaii }, caller().auth, demoProfileChanges());
        return r.ok ? text({ applied: r.applied, errors: r.errors }) : toolError(r.code, r.message);
      }
      if (!id) return toolError('INVALID_INPUT', `decision "${decision}" takes \`id\`, from aimeat_admin_usage_watch.`);
      const r = decision === 'correct' ? await correctFinding(config, storage, by(), id, cls, note)
        : decision === 'confirm' ? await confirmFinding(config, storage, by(), id, note)
        : decision === 'dismiss' ? await dismissFinding(config, storage, by(), id, note)
        : { ok: false as const, code: 'INVALID_INPUT' as const, message: 'decision is correct, confirm, dismiss or demo_profile' };
      if (!r.ok) return toolError(r.code, r.message);
      return text({ finding: r.finding, ...('incident' in r && r.incident ? { incident: r.incident } : {}) });
    });
}

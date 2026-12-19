/**
 * @file src/mcp/event-targets.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's MCP tools for the node's event targets and the operator alerts. Each
 *   tool calls the service function the REST route calls (routes/admin/event-targets.ts), so the
 *   checks, the sealing of a secret and the operator's log line are written once.
 * @structure registerEventTargetTools(mcp, storage, config, caller)
 * @usage import { registerEventTargetTools } from './event-targets.js';
 * @version-history
 *   v1.0.0 — 2026-12-19 — Initial (wish-aimeat-node-tapahtumien-l-hetys-useaan-ulkoiseen-j-rjestelm-).
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { toolError } from './tool-error.js';
import { OPERATOR_AGENT_REFUSAL } from '../services/owner/lifecycle.js';
import {
  deleteEventTarget, listEventTargets, setEventTarget, testEventTarget, type EventTargetResult,
} from '../services/node-admin/event-targets/service.js';
import { operatorAlertsView, setOperatorAlerts, testOperatorAlert } from '../services/notifications/operator-alerts.js';

const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });
const answer = <T>(r: EventTargetResult<T>) => (r.ok ? text(r.data) : toolError(r.code, r.message));

export function registerEventTargetTools(
  mcp: McpServer,
  storage: Storage,
  config: AimeatConfig,
  caller: () => CallerContext,
): void {
  const ctx = { storage, config };
  const reg = (name: string) => ({ description: descriptionFor(name), inputSchema: zodShapeFor(name), annotations: annotationsFor(name) });
  /** The operator behind the call, or null for anyone else. */
  const operator = async () => {
    const c = caller();
    return (await c.operator()) ? { operatorGhii: c.ownerGhii, principal: c.principal } : null;
  };

  mcp.registerTool('aimeat_admin_event_targets', reg('aimeat_admin_event_targets'), async () => {
    if (!(await operator())) return toolError('FORBIDDEN', OPERATOR_AGENT_REFUSAL);
    return text(await listEventTargets(ctx));
  });

  mcp.registerTool('aimeat_admin_event_target_set', reg('aimeat_admin_event_target_set'), async (input) => {
    const by = await operator();
    if (!by) return toolError('FORBIDDEN', OPERATOR_AGENT_REFUSAL);
    return answer(await setEventTarget(ctx, by, input as Record<string, unknown>));
  });

  mcp.registerTool('aimeat_admin_event_target_delete', reg('aimeat_admin_event_target_delete'), async ({ id }) => {
    const by = await operator();
    if (!by) return toolError('FORBIDDEN', OPERATOR_AGENT_REFUSAL);
    return answer(await deleteEventTarget(ctx, by, id));
  });

  mcp.registerTool('aimeat_admin_event_target_test', reg('aimeat_admin_event_target_test'), async ({ id }) => {
    const by = await operator();
    if (!by) return toolError('FORBIDDEN', OPERATOR_AGENT_REFUSAL);
    return answer(await testEventTarget(ctx, by, id));
  });

  mcp.registerTool('aimeat_admin_operator_alerts', reg('aimeat_admin_operator_alerts'), async ({ alerts, emails, test }) => {
    const by = await operator();
    if (!by) return toolError('FORBIDDEN', OPERATOR_AGENT_REFUSAL);
    // A change first, then the test, so a test sent with a change goes out on the new settings.
    if (alerts !== undefined || emails !== undefined) {
      const r = await setOperatorAlerts(ctx, by, { ...(alerts !== undefined ? { alerts } : {}), ...(emails !== undefined ? { emails } : {}) });
      if (!r.ok || !test) return answer(r);
    }
    if (test) {
      const r = await testOperatorAlert(ctx, by, test as 'bell' | 'email');
      if (!r.ok) return answer(r);
      return text({ test: r.data, ...(await operatorAlertsView(ctx)) });
    }
    return text(await operatorAlertsView(ctx));
  });
}

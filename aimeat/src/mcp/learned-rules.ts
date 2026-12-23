/**
 * @file src/mcp/learned-rules.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_learned_rule on the node MCP: a correction the person gave this AI, as a rule all
 *   their AIs follow once they approve it. It holds no logic of its own: every action calls the
 *   function of services/learned-rules/ that the routes /v1/learned-rules call, with the session's
 *   caller. A missing rules:approve is answered with the address where the person allows it.
 * @structure registerLearnedRuleTool(mcp, storage, config, caller)
 * @usage registerLearnedRuleTool(mcp, storage, config, caller);   // mcp/register-all.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import type { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { requiredScopeForAction } from '../tool-catalog/action-scopes.js';
import { toolError } from './tool-error.js';
import { scopeDeniedText } from './scope-denied-answer.js';
import { ACT_FIELDS, PROPOSE_FIELDS } from '../models/learned-rule-schemas.js';
import { actOnRule, proposeAndRead } from '../services/learned-rules/actions.js';
import { readRule, readRules } from '../services/learned-rules/view.js';
import { answering } from '../services/learned-rules/types.js';

const TOOL = 'aimeat_learned_rule';
const pick = (a: Record<string, unknown>, fields: readonly string[]) => Object.fromEntries(fields.filter(f => a[f] !== undefined).map(f => [f, a[f]]));

export function registerLearnedRuleTool(mcp: McpServer, storage: Storage, config: AimeatConfig, caller: () => CallerContext): void {
  const deps = { storage, config };
  mcp.registerTool(TOOL, {
    description: descriptionFor(TOOL), inputSchema: zodShapeFor(TOOL), annotations: annotationsFor(TOOL),
  }, async (args) => {
    const a = args as Record<string, unknown>;
    const c = caller();
    const action = String(a.action ?? 'list');
    const id = typeof a.id === 'string' ? a.id.trim() : '';
    // `propose` with approve: true puts the rule in force, so it needs the word approving needs.
    const needed = requiredScopeForAction(TOOL, action === 'propose' && a.approve === true ? 'approve' : action);
    if (needed && !c.has(needed)) {
      return { content: [{ type: 'text' as const, text: scopeDeniedText(TOOL, [needed], { baseUrl: config.baseUrl, agentGaii: c.principal }) }], isError: true as const };
    }
    if (action !== 'list' && action !== 'propose' && !id) return toolError('INVALID_INPUT', `action "${action}" needs id, the rule (lr_…), from action "list".`);
    const r = await answering<unknown>(() => {
      if (action === 'list') return readRules(deps, c, { include_declined: a.include_declined === true });
      if (action === 'read') return readRule(deps, c, id);
      if (action === 'propose') return proposeAndRead(deps, c, pick(a, PROPOSE_FIELDS));
      return actOnRule(deps, c, id, action, pick(a, ACT_FIELDS));
    });
    return r.ok ? { content: [{ type: 'text' as const, text: JSON.stringify(r.data) }] } : toolError(r.code, r.message);
  });
}

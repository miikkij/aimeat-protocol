/**
 * @file src/mcp/matters.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_matter on the node MCP: one thing two people settle together, each through their
 *   own AI. It holds no logic of its own: every action calls the function of services/matters/ that
 *   the routes /v1/matters call, with the session's caller, so the permissions, the checks and the
 *   writes are the ones REST runs. A missing matters:agree is answered with the address where the
 *   person allows it.
 * @structure registerMatterTool(mcp, storage, config, caller)
 * @usage registerMatterTool(mcp, storage, config, caller);   // mcp/register-all.ts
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
import { MATTER_ACT_FIELDS, MATTER_START_FIELDS } from '../models/matter-schemas.js';
import { actOnMatter, startAndRead } from '../services/matters/act.js';
import { listMatters, readMatter } from '../services/matters/view.js';
import { answering } from '../services/matters/types.js';

const TOOL = 'aimeat_matter';
const pick = (a: Record<string, unknown>, fields: readonly string[]) => Object.fromEntries(fields.filter(f => a[f] !== undefined).map(f => [f, a[f]]));

export function registerMatterTool(mcp: McpServer, storage: Storage, config: AimeatConfig, caller: () => CallerContext): void {
  const deps = { storage, config };
  mcp.registerTool(TOOL, {
    description: descriptionFor(TOOL), inputSchema: zodShapeFor(TOOL), annotations: annotationsFor(TOOL),
  }, async (args) => {
    const a = args as Record<string, unknown>;
    const c = caller();
    const action = String(a.action ?? 'list');
    const id = typeof a.id === 'string' ? a.id.trim() : '';
    const word = requiredScopeForAction(TOOL, action);
    // `propose`, or `start` with work, with agree: true says yes as well, so it needs the word agreeing needs.
    const saysYes = a.agree === true && (action === 'propose' || (action === 'start' && a.work !== undefined));
    const needed = saysYes ? requiredScopeForAction(TOOL, 'agree') : word;
    if (needed && !c.has(needed)) {
      return { content: [{ type: 'text' as const, text: scopeDeniedText(TOOL, [needed], { baseUrl: config.baseUrl, agentGaii: c.principal }) }], isError: true as const };
    }
    if (action !== 'list' && action !== 'start' && !id) return toolError('INVALID_INPUT', `action "${action}" needs id, the matter (mt_…), from action "list".`);
    const r = await answering<unknown>(() => {
      if (action === 'list') return listMatters(deps, c, { include_closed: a.include_closed === true });
      if (action === 'start') return startAndRead(deps, c, pick(a, MATTER_START_FIELDS));
      if (action === 'read') return readMatter(deps, c, id, { before: typeof a.before === 'number' ? a.before : undefined });
      return actOnMatter(deps, c, id, action, pick(a, MATTER_ACT_FIELDS));
    });
    return r.ok ? { content: [{ type: 'text' as const, text: JSON.stringify(r.data) }] } : toolError(r.code, r.message);
  });
}

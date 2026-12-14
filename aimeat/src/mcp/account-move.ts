/**
 * @file src/mcp/account-move.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_account_move on the node MCP: the person's persistent identifier and home
 *   (federation phase 4). It calls services/identity/person-status.ts, the function GET
 *   /v1/identity calls.
 * @structure registerAccountMoveTools(mcp, storage, config, caller)
 * @usage registerAccountMoveTools(mcp, storage, config, caller);
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial: action "status" (federation phase 4, 4.1).
 */
import type { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { toolError } from './tool-error.js';
import { identityStatus } from '../services/identity/person-status.js';

type Out = { ok: true; data: Record<string, unknown> } | { ok: false; code: string; message: string };

export function registerAccountMoveTools(mcp: McpServer, storage: Storage, config: AimeatConfig, caller: () => CallerContext): void {
  const ok = (data: Record<string, unknown>) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data) }] });
  const run = async (a: Record<string, unknown>): Promise<Out> => {
    if (a.action !== 'status') return { ok: false, code: 'INVALID_INPUT', message: 'action is status.' };
    const out = await identityStatus({ storage, config }, caller());
    return out.ok ? { ok: true, data: { ...out.status } } : { ok: false, code: out.code, message: out.message };
  };
  mcp.registerTool('aimeat_account_move', {
    description: descriptionFor('aimeat_account_move'), inputSchema: zodShapeFor('aimeat_account_move'), annotations: annotationsFor('aimeat_account_move'),
  }, async (args) => {
    const out = await run(args as Record<string, unknown>);
    if (!out.ok) return toolError(out.code, out.message);
    return ok(out.data);
  });
}

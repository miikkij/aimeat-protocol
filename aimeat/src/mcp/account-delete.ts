/**
 * @file src/mcp/account-delete.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_account_delete on the node MCP: what deleting the person's account would do, and
 *   the page where they do it. It calls erasurePreviewFor (services/owner/erasure-preview.ts), as GET
 *   /v1/owners/:name/erasure does.
 *
 *   IT DELETES NOTHING, for any caller. The erasure asks the person's password and two-step code
 *   (services/owner/erasure-confirmation.ts), and a chat is no place to write either: the conversation
 *   is kept. The person confirms on the page, whose address is in every answer.
 * @structure registerAccountDeleteTools(mcp, storage, config, caller)
 * @usage registerAccountDeleteTools(mcp, storage, config, caller);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (wish-poista-tilini-painike-data-wallet-sivulle-ja-mcp-ty-kaluksi).
 */
import type { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { toolError } from './tool-error.js';
import { erasurePreviewFor } from '../services/owner/erasure-preview.js';

export function registerAccountDeleteTools(mcp: McpServer, storage: Storage, config: AimeatConfig, caller: () => CallerContext): void {
  mcp.registerTool('aimeat_account_delete', {
    description: descriptionFor('aimeat_account_delete'), inputSchema: zodShapeFor('aimeat_account_delete'), annotations: annotationsFor('aimeat_account_delete'),
  }, async () => {
    const c = caller();
    const out = await erasurePreviewFor({ storage, config }, c, c.owner);
    if (!out.ok) return { ...toolError(out.code, out.message) };
    return { content: [{ type: 'text' as const, text: JSON.stringify(out.data) }] };
  });
}

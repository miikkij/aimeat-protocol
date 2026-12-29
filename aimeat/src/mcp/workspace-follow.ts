/**
 * @file src/mcp/workspace-follow.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The MCP tools of a person's follows of workspace documents and records:
 *   aimeat_workspace_follow (follow one, or stop) and aimeat_workspace_follows (what they follow).
 *   Registered from mcp/workspaces.ts. They hold no logic of their own: services/workspace-follow/follow.ts
 *   is what the REST routes call too. A follow an agent sets is its owner's, and the notice goes to the owner.
 * @structure registerWorkspaceFollowTools(mcp, deps, caller)
 * @usage registerWorkspaceFollowTools(mcp, { storage, config }, caller);
 * @version-history
 *   v1.0.1 — 2026-12-29 — A space around an id is ignored, as on REST: a stop answered done and kept the follow.
 *   v1.0.0 — 2026-12-29 — Initial (following a workspace document on the server).
 */
import type { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { toolError } from './tool-error.js';
import { readerFor } from '../services/classification/reader.js';
import { followDocument, followTargetOf, listFollows, stopFollowing } from '../services/workspace-follow/follow.js';
import type { CallerContext } from '../services/caller-context.js';

type TextResult = { content: { type: 'text'; text: string }[]; isError?: boolean };

export function registerWorkspaceFollowTools(
  mcp: McpServer, deps: { storage: Storage; config: AimeatConfig },
  /** The session's caller (services/caller-context.ts). */
  caller: () => CallerContext,
): void {
  const ok = (obj: unknown): TextResult => ({ content: [{ type: 'text', text: JSON.stringify(obj) }] });

  mcp.registerTool('aimeat_workspace_follow', { description: descriptionFor('aimeat_workspace_follow'),
    inputSchema: zodShapeFor('aimeat_workspace_follow'),
    annotations: annotationsFor('aimeat_workspace_follow') },
    async ({ organism_id, ws, space, instance_id, follow }): Promise<TextResult> => {
      const c = caller();
      const at = followTargetOf({ organism_id, ws, space, instance_id });
      const r = follow === false ? await stopFollowing(deps, c, at) : await followDocument(deps, c, readerFor(deps, c.auth), at);
      return r.ok ? ok(r.data) : toolError(r.code, r.message);
    });

  mcp.registerTool('aimeat_workspace_follows', { description: descriptionFor('aimeat_workspace_follows'),
    inputSchema: zodShapeFor('aimeat_workspace_follows'),
    annotations: annotationsFor('aimeat_workspace_follows') },
    async ({ organism_id, ws, limit, cursor }): Promise<TextResult> => {
      const c = caller();
      const r = await listFollows(deps, c, readerFor(deps, c.auth), { organismId: organism_id, ws, limit, cursor });
      return r.ok ? ok(r.data) : toolError(r.code, r.message);
    });
}

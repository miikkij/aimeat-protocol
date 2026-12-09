/**
 * @file src/mcp/app-space.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The tools of an app's own space, on the node's MCP endpoint. They do not do the work:
 *   each calls the service function the REST route calls (services/app-space/), which asks the one
 *   access decision, so a chat and an app read and change one space the same way. The scope words are
 *   applied where every tool is registered (TOOL_SCOPES, from tool-catalog/definitions/app-space.ts).
 * @structure registerAppSpaceTools(mcp, storage, config, caller)
 * @usage import { registerAppSpaceTools } from './app-space.js';
 * @version-history
 *   v1.3.0 — 2026-12-09 — aimeat_app_space_adopt: plan, copy and release (services/app-space/adopt.ts; phase 5).
 *   v1.2.0 — 2026-12-08 — aimeat_app_space_usage with by_part answers the space part by part (overview.ts).
 *   v1.1.0 — 2026-12-08 — The row tools: aimeat_app_space_rows_append, _rows_read and _rows_delete (services/app-space/rows.ts).
 *   v1.0.0 — 2026-12-08 — Initial (wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { toolError } from './tool-error.js';
import { listSpaceKeys, readSpaceKey, writeSpaceKey, deleteSpaceKey } from '../services/app-space/memory.js';
import { listSpaceFiles, readSpaceFile, uploadSpaceFile, spaceUploadUrl, deleteSpaceFile } from '../services/app-space/files.js';
import { spaceUsageView } from '../services/app-space/usage.js';
import { spaceOverview } from '../services/app-space/overview.js';
import { promoteSpace } from '../services/app-space/promote.js';
import { adoptPlan, adoptCopy, adoptRelease } from '../services/app-space/adopt.js';
import { appendSpaceRows, listSpaceRows, deleteSpaceRow } from '../services/app-space/rows.js';

const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });
/** A text file this size or smaller is answered with its text. */
const INLINE_TEXT_MAX = 100 * 1024;
const TEXT_TYPE = /^(text\/|application\/(json|xml|javascript|csv)|image\/svg\+xml)/i;

type Out = { ok: true } | { ok: false; code: string; message: string };
const answer = <T extends Out>(out: T, view: (o: Extract<T, { ok: true }>) => unknown) =>
  (out.ok ? text(view(out as Extract<T, { ok: true }>)) : toolError((out as { code: string }).code, (out as { message: string }).message));
const without = <T extends { ok: true }>(o: T) => { const { ok: _ok, ...rest } = o; void _ok; return rest; };

export function registerAppSpaceTools(
  mcp: McpServer,
  storage: Storage,
  config: AimeatConfig,
  caller: () => CallerContext,
): void {
  const deps = { storage, config };
  const reg = (name: string) => ({ description: descriptionFor(name), inputSchema: zodShapeFor(name), annotations: annotationsFor(name) });
  const askOf = (input: { app_id?: unknown; side?: unknown }) => ({
    caller: caller(), appId: String(input.app_id ?? ''),
    ...(input.side === 'draft' || input.side === 'live' ? { side: input.side as 'draft' | 'live' } : {}),
  });
  const fileUrl = (appId: string, path: string, side: string) =>
    `${config.baseUrl}/v1/apps/${appId}/space/files/${path.split('/').map(encodeURIComponent).join('/')}${side === 'draft' ? '?side=draft' : ''}`;
  const oneOf = (key: unknown, path: unknown) => (typeof key === 'string' && key) ? (typeof path === 'string' && path ? null : 'key')
    : (typeof path === 'string' && path ? 'path' : null);

  mcp.registerTool('aimeat_app_space_list', reg('aimeat_app_space_list'), async (input) => {
    const common = { ...askOf(input), limit: typeof input.limit === 'number' ? input.limit : undefined, cursor: typeof input.cursor === 'string' ? input.cursor : undefined };
    if (input.kind === 'files') {
      return answer(await listSpaceFiles(deps, { ...common, folder: typeof input.folder === 'string' ? input.folder : undefined }), without);
    }
    return answer(await listSpaceKeys(deps, { ...common, prefix: typeof input.prefix === 'string' ? input.prefix : undefined }), without);
  });

  mcp.registerTool('aimeat_app_space_read', reg('aimeat_app_space_read'), async (input) => {
    const which = oneOf(input.key, input.path);
    if (!which) return toolError('INVALID_INPUT', 'Give key or path, not both.');
    if (which === 'key') return answer(await readSpaceKey(deps, { ...askOf(input), key: String(input.key) }), without);
    const out = await readSpaceFile(deps, { ...askOf(input), path: String(input.path) });
    if (!out.ok) return toolError(out.code, out.message);
    const f = out.file;
    const inline = f.size <= INLINE_TEXT_MAX && TEXT_TYPE.test(f.mimeType);
    return text({
      side: out.side, path: String(input.path), size: f.size, mime_type: f.mimeType, audience: out.audience,
      url: fileUrl(String(input.app_id), String(input.path), out.side),
      ...(inline ? { text: Buffer.from(f.data).toString('utf8') } : {}),
    });
  });

  mcp.registerTool('aimeat_app_space_write', reg('aimeat_app_space_write'), async (input) => {
    return answer(await writeSpaceKey(deps, {
      ...askOf(input), key: String(input.key ?? ''), value: input.value,
      ...(typeof input.expected_version === 'number' ? { expectedVersion: input.expected_version } : {}),
    }), without);
  });

  mcp.registerTool('aimeat_app_space_upload', reg('aimeat_app_space_upload'), async (input) => {
    const mime = typeof input.mime_type === 'string' ? input.mime_type : undefined;
    if (typeof input.content === 'string') {
      return answer(await uploadSpaceFile(deps, {
        ...askOf(input), path: String(input.path ?? ''), data: Buffer.from(input.content, 'utf8'), mimeType: mime ?? 'text/plain',
      }), without);
    }
    return answer(await spaceUploadUrl(deps, { ...askOf(input), path: String(input.path ?? ''), mimeType: mime }), without);
  });

  mcp.registerTool('aimeat_app_space_delete', reg('aimeat_app_space_delete'), async (input) => {
    const which = oneOf(input.key, input.path);
    if (!which) return toolError('INVALID_INPUT', 'Give key or path, not both.');
    return which === 'key'
      ? answer(await deleteSpaceKey(deps, { ...askOf(input), key: String(input.key) }), o => ({ ...without(o), deleted: true }))
      : answer(await deleteSpaceFile(deps, { ...askOf(input), path: String(input.path) }), o => ({ ...without(o), deleted: true }));
  });

  mcp.registerTool('aimeat_app_space_promote', reg('aimeat_app_space_promote'), async (input) => {
    return answer(await promoteSpace(deps, {
      caller: caller(), appId: String(input.app_id ?? ''),
      prefix: typeof input.prefix === 'string' ? input.prefix : undefined,
      folder: typeof input.folder === 'string' ? input.folder : undefined,
      ...(input.only === 'keys' || input.only === 'files' ? { only: input.only } : {}),
    }), without);
  });

  mcp.registerTool('aimeat_app_space_adopt', reg('aimeat_app_space_adopt'), async (input) => {
    const ask = {
      caller: caller(), appId: String(input.app_id ?? ''),
      ...(Array.isArray(input.sources) ? { sources: (input.sources as unknown[]).filter((s): s is string => typeof s === 'string') } : {}),
    };
    if (input.action === 'copy') return answer(await adoptCopy(deps, ask), without);
    if (input.action === 'release') return answer(await adoptRelease(deps, ask), without);
    if (input.action === 'plan') return answer(await adoptPlan(deps, ask), without);
    return toolError('INVALID_INPUT', 'action is "plan", "copy" or "release".');
  });

  mcp.registerTool('aimeat_app_space_usage', reg('aimeat_app_space_usage'), async (input) => {
    if (input.by_part === true) return answer(await spaceOverview(deps, askOf(input)), without);
    return answer(await spaceUsageView(deps, askOf(input)), without);
  });

  mcp.registerTool('aimeat_app_space_rows_append', reg('aimeat_app_space_rows_append'), async (input) => {
    const rows = Array.isArray(input.rows) ? input.rows as Array<{ body?: unknown; row_id?: unknown; occurred_at?: unknown }> : [];
    return answer(await appendSpaceRows(deps, {
      ...askOf(input), space: String(input.space ?? ''),
      rows: rows.map(r => ({ body: r.body, rowId: r.row_id, occurredAt: r.occurred_at })),
    }), without);
  });

  mcp.registerTool('aimeat_app_space_rows_read', reg('aimeat_app_space_rows_read'), async (input) => {
    const s = (v: unknown) => (typeof v === 'string' ? v : undefined);
    const order = input.order === 'asc' || input.order === 'desc' || input.order === 'rank-desc' || input.order === 'rank-asc' ? input.order : undefined;
    return answer(await listSpaceRows(deps, {
      ...askOf(input), space: String(input.space ?? ''),
      where: input.where && typeof input.where === 'object' ? input.where as Record<string, unknown> : undefined,
      mine: input.mine === true, since: s(input.since), until: s(input.until), changedSince: s(input.changed_since),
      ...(order ? { order } : {}), limit: typeof input.limit === 'number' ? input.limit : undefined, cursor: s(input.cursor),
    }), without);
  });

  mcp.registerTool('aimeat_app_space_rows_delete', reg('aimeat_app_space_rows_delete'), async (input) => {
    return answer(await deleteSpaceRow(deps, { ...askOf(input), space: String(input.space ?? ''), rowId: String(input.row_id ?? '') }), without);
  });
}

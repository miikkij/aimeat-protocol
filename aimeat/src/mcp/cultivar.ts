/**
 * @file src/mcp/cultivar.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node MCP group for Cultivar, the registry of parts harvested from apps that
 *   settled in real use. Each tool hands the session's caller object to the same function of
 *   services/cultivar/ the REST route calls (routes/cultivar/cultivar.ts), so the reach, the
 *   ownership and the input rules are written once.
 * @structure registerCultivarTools(mcp, storage, config, caller)
 * @usage registerCultivarTools(mcp, storage, config, caller);
 * @version-history
 *   v1.1.0 — 2026-12-04 — view "mine": the caller's own parts and who uses them (cultivar/mine.ts).
 *   v1.0.0 — 2026-12-04 — Initial: search, get, take, copies, offer, try, status.
 */
import type { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { toolError } from './tool-error.js';
import { getPart, offerPart, removePart, searchParts, setPartStatus, takePart, tryText, type Outcome } from '../services/cultivar/service.js';
import { appParts } from '../services/cultivar/copies.js';
import { harvestQueue, registryHealth } from '../services/cultivar/overview.js';
import { myParts } from '../services/cultivar/mine.js';

export function registerCultivarTools(mcp: McpServer, storage: Storage, config: AimeatConfig, caller: () => CallerContext): void {
  const deps = { storage, config };
  // One answer shape for both outcomes: the tool's data, or toolError's `CODE: message` with the route's code.
  const answer = (out: Outcome): { [x: string]: unknown; content: Array<{ type: 'text'; text: string }>; isError?: boolean } =>
    (out.ok ? { content: [{ type: 'text', text: JSON.stringify(out.data) }] } : { ...toolError(out.code, out.message) });
  const s = (v: unknown): string => (typeof v === 'string' ? v : '');
  const given = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

  mcp.registerTool('aimeat_cultivar_search', {
    description: descriptionFor('aimeat_cultivar_search'), inputSchema: zodShapeFor('aimeat_cultivar_search'), annotations: annotationsFor('aimeat_cultivar_search'),
  }, async (args) => {
    const a = args as Record<string, unknown>;
    if (a.view === 'queue') return answer(await harvestQueue(deps, caller()));
    if (a.view === 'health') return answer(await registryHealth(deps, caller()));
    if (a.view === 'mine') return answer(await myParts(deps, caller()));
    return answer(await searchParts(deps, caller(), {
      ...(given(a.use) ? { use: given(a.use)! } : {}),
      ...(given(a.situation) ? { situation: given(a.situation)! } : {}),
      ...(given(a.status) ? { status: given(a.status)! } : {}),
      ...(typeof a.limit === 'number' ? { limit: a.limit } : {}),
    }));
  });

  mcp.registerTool('aimeat_cultivar_get', {
    description: descriptionFor('aimeat_cultivar_get'), inputSchema: zodShapeFor('aimeat_cultivar_get'), annotations: annotationsFor('aimeat_cultivar_get'),
  }, async (args) =>
    answer(await getPart(deps, caller(), s((args as Record<string, unknown>).part))));

  mcp.registerTool('aimeat_cultivar_take', {
    description: descriptionFor('aimeat_cultivar_take'), inputSchema: zodShapeFor('aimeat_cultivar_take'), annotations: annotationsFor('aimeat_cultivar_take'),
  }, async (args) => {
    const a = args as Record<string, unknown>;
    return answer(await takePart(deps, caller(), s(a.part), {
      ...(given(a.version) ? { version: given(a.version)! } : {}),
      ...(given(a.from) ? { from: given(a.from)! } : {}),
    }));
  });

  mcp.registerTool('aimeat_cultivar_copies', {
    description: descriptionFor('aimeat_cultivar_copies'), inputSchema: zodShapeFor('aimeat_cultivar_copies'), annotations: annotationsFor('aimeat_cultivar_copies'),
  }, async (args) => {
    const a = args as Record<string, unknown>;
    return answer(await appParts(deps, caller(), s(a.owner), s(a.app)));
  });

  mcp.registerTool('aimeat_cultivar_offer', {
    description: descriptionFor('aimeat_cultivar_offer'), inputSchema: zodShapeFor('aimeat_cultivar_offer'), annotations: annotationsFor('aimeat_cultivar_offer'),
  }, async (args) => {
    const a = args as Record<string, unknown>;
    return answer(await offerPart(deps, caller(), Object.fromEntries(
      (['part', 'text', 'what', 'urgent', 'promises', 'run'] as const).filter((k) => a[k] !== undefined).map((k) => [k, a[k]]))));
  });

  mcp.registerTool('aimeat_cultivar_try', {
    description: descriptionFor('aimeat_cultivar_try'), inputSchema: zodShapeFor('aimeat_cultivar_try'), annotations: annotationsFor('aimeat_cultivar_try'),
  }, async (args) => {
    const a = args as Record<string, unknown>;
    return answer(await tryText(deps, caller(), s(a.part), { text: a.text, ...(a.taken !== undefined ? { taken: a.taken } : {}) }));
  });

  mcp.registerTool('aimeat_cultivar_status', {
    description: descriptionFor('aimeat_cultivar_status'), inputSchema: zodShapeFor('aimeat_cultivar_status'), annotations: annotationsFor('aimeat_cultivar_status'),
  }, async (args) => {
    const a = args as Record<string, unknown>;
    if (a.remove === true) return answer(await removePart(deps, caller(), s(a.part)));
    return answer(await setPartStatus(deps, caller(), s(a.part), Object.fromEntries(
      (['status', 'urgent'] as const).filter((k) => a[k] !== undefined).map((k) => [k, a[k]]))));
  });
}

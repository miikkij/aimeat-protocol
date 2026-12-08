/**
 * @file src/mcp/app-organism.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The tool for an organism's app on the node's MCP endpoint. It does not do the work: it
 *   calls the service functions the REST routes call (services/app/organism-binding/service.ts), so a
 *   chat and a page bind an app the same way.
 * @structure registerAppOrganismTools(mcp, storage, config, caller)
 * @usage import { registerAppOrganismTools } from './app-organism.js';
 * @version-history
 *   v1.1.0 — 2026-12-08 — list without organism_id answers every organism of the caller's (app space phase 4).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3b).
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { toolError } from './tool-error.js';
import {
  bindingStatus, organismApps, requestBinding, acceptBinding, declineBinding, cancelBinding, unbindApp,
  setOrganismBuilders, keepApp, myOrganismApps,
} from '../services/app/organism-binding/service.js';

const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });
type Out = { ok: true } | { ok: false; code: string; message: string };
const answer = <T extends Out>(out: T) => {
  if (!out.ok) return toolError((out as { code: string }).code, (out as { message: string }).message);
  const { ok: _ok, ...rest } = out as { ok: true };
  void _ok;
  return text(rest);
};

export function registerAppOrganismTools(
  mcp: McpServer,
  storage: Storage,
  config: AimeatConfig,
  caller: () => CallerContext,
): void {
  const deps = { storage, config };
  const name = 'aimeat_app_organism';
  mcp.registerTool(name, { description: descriptionFor(name), inputSchema: zodShapeFor(name), annotations: annotationsFor(name) }, async (input) => {
    const ask = { caller: caller(), appId: String(input.app_id ?? '') };
    switch (input.action) {
      case 'status': return answer(await bindingStatus(deps, ask));
      case 'bind': return answer(await requestBinding(deps, { ...ask, organismId: input.organism_id, note: input.note }));
      case 'accept': return answer(await acceptBinding(deps, ask));
      case 'decline': return answer(await declineBinding(deps, ask));
      case 'cancel': return answer(await cancelBinding(deps, ask));
      case 'unbind': return answer(await unbindApp(deps, ask));
      case 'builders': return answer(await setOrganismBuilders(deps, { ...ask, group: input.group ?? null, level: input.level }));
      case 'keep': return answer(await keepApp(deps, ask));
      case 'list': return answer(input.organism_id
        ? await organismApps(deps, { caller: ask.caller, organismId: String(input.organism_id) })
        : await myOrganismApps(deps, { caller: ask.caller }));
      default: return toolError('INVALID_INPUT', 'action is one of status, bind, accept, decline, cancel, unbind, builders, keep, list.');
    }
  });
}

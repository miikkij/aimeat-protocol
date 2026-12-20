/**
 * @file src/mcp/app-msc-roles.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The tool for an app's roles in Microservices Central services on the node's MCP
 *   endpoint. It does not do the work: it calls the service functions the REST routes call
 *   (services/app/msc-roles/service.ts), so a chat and a page give roles the same way.
 * @structure registerAppMscRolesTools(mcp, storage, config, caller)
 * @usage import { registerAppMscRolesTools } from './app-msc-roles.js';
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial (wish-aimeat-henkil-n-roolit-msc-palveluissa-sovelluskohtaisesti-j).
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
  mscRolesStatus, linkMscService, unlinkMscService, grantMscRole, revokeMscRole,
} from '../services/app/msc-roles/service.js';

const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });
type Out = { ok: true } | { ok: false; code: string; message: string };
const answer = <T extends Out>(out: T) => {
  if (!out.ok) return toolError((out as { code: string }).code, (out as { message: string }).message);
  const { ok: _ok, ...rest } = out as { ok: true };
  void _ok;
  return text(rest);
};

export function registerAppMscRolesTools(
  mcp: McpServer,
  storage: Storage,
  config: AimeatConfig,
  caller: () => CallerContext,
): void {
  const deps = { storage, config };
  const name = 'aimeat_app_msc_roles';
  mcp.registerTool(name, { description: descriptionFor(name), inputSchema: zodShapeFor(name), annotations: annotationsFor(name) }, async (input) => {
    const ask = { caller: caller(), appId: String(input.app_id ?? '') };
    const service = typeof input.service === 'string' ? input.service : '';
    const subject = { person: input.person, group: input.group, agent: input.agent };
    switch (input.action) {
      case 'status': return answer(await mscRolesStatus(deps, { ...ask, ...(service ? { service } : {}) }));
      case 'link': return answer(await linkMscService(deps, { ...ask, service, extension: input.extension, address: input.address }));
      case 'unlink': return answer(await unlinkMscService(deps, { ...ask, service }));
      case 'grant': return answer(await grantMscRole(deps, { ...ask, service, role: input.role, ...subject }));
      case 'revoke': return answer(await revokeMscRole(deps, { ...ask, service, role: input.role, ...subject }));
      default: return toolError('INVALID_INPUT', 'action is one of status, link, unlink, grant, revoke.');
    }
  });
}

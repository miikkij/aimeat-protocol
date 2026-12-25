/**
 * @file src/mcp/extension-permissions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_extension_permissions on the node's own MCP surface: what extensions may use of the
 *   owner's data and what they used, read from a chat. One service with GET /v1/extension-permissions
 *   (services/extension/person-permission.ts); the CLI twin proxies those routes
 *   (tool-dispatch/tool-call-defs-extension-permissions.ts).
 *
 *   READ ONLY. The person allows and withdraws it themselves (Jouni, 2026-12-25), so the answer carries
 *   the address of the page where they do, and there is no tool that answers for them.
 * @structure registerExtensionPermissionTools(mcp, storage, config, caller)
 * @usage registerExtensionPermissionTools(mcp, storage, config, caller) from mcp/register-all.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (Jouni, 2026-12-25).
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { toolError } from './tool-error.js';
import { personExtensionView, personExtensionsOf } from '../services/extension/person-permission.js';

const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });

export function registerExtensionPermissionTools(mcp: McpServer, storage: Storage, config: AimeatConfig, caller: () => CallerContext): void {
  mcp.registerTool('aimeat_extension_permissions', {
    description: descriptionFor('aimeat_extension_permissions'), inputSchema: zodShapeFor('aimeat_extension_permissions'), annotations: annotationsFor('aimeat_extension_permissions'),
  }, async ({ extension }) => {
    const { ownerGhii } = caller();
    if (!extension) {
      const extensions = await personExtensionsOf({ storage, config }, ownerGhii);
      return text({ extensions, total: extensions.length });
    }
    const one = await personExtensionView({ storage, config }, ownerGhii, extension);
    return one.ok ? text(one.value) : toolError(one.code, one.message);
  });
}

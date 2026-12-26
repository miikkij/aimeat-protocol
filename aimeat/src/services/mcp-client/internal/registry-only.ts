/**
 * @file src/services/mcp-client/internal/registry-only.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node setting mcp.remote_registry_only (AIMEAT_MCP_REMOTE_REGISTRY_ONLY, default
 *   off): with it on, only the servers the operator put in the node's own registry
 *   (`ownership: 'node'`, POST /v1/mcp-servers/node) are attached and called.
 *
 *   WHAT IT STOPS. Attaching a server to one's own account or to a group (registry.ts attachMcpServer
 *   and attachOrganismServer, so the REST routes and aimeat_mcp_attach alike), and every outbound
 *   request to a server attached that way before: a call (invoke.ts callRemoteTool), a look at its
 *   tool list (listRemoteTools, so the refresh too) and a sign-in (oauth.ts startMcpOAuth, and the
 *   code exchange of a round that was started earlier, finishMcpOAuth). The row stays: its owner
 *   sees it, can detach it, and reads why it is not called. Nothing is deleted, so switching the
 *   setting off brings the servers back as they were.
 *
 *   WHAT IT DOES NOT CHANGE. Who may see which server: a server of another account is still answered
 *   as absent before this is asked (registry.ts requireUsableServer), so the refusal here is only ever
 *   given about a server the caller could otherwise use. The operator's own registry routes.
 *
 *   The setting is read on every call, so a change takes effect at once. The operator, or an operator's
 *   agent holding operator:admin, changes the setting and the node's own list, with the setting on or
 *   off; both are on the operator trail (Jouni, 2026-12-24).
 * @structure REGISTRY_ONLY · registryOnlyAttachRefusal() · registryOnlyCallRefusal()
 * @usage
 *   const refused = registryOnlyCallRefusal(config, server);
 *   if (refused) return refused;
 * @version-history
 *   v1.2.0 — 2026-12-24 — registryOnlyAddRefusal is removed: an operator's agent adds a server to the node's
 *     own list while the setting is on (security review, item 50.5b; Jouni, 2026-12-24).
 *   v1.1.0 — 2026-12-05 — registryOnlyAddRefusal: while the setting is on, only a person adds a server
 *     to the node's own list.
 *   v1.0.1 — 2026-12-05 — A sign-in is stopped too (oauth.ts asks registryOnlyCallRefusal).
 *   v1.0.0 — 2026-12-05 — Initial (wish-mcp-yhdysk-yt-v-l-htev-n-sis-ll-n-tarkistus-ja-vain-luettelo).
 */
import type { AimeatConfig } from '../../../config.js';
import type { McpServerRecord } from '../../../models/mcp-server-schemas.js';

export const REGISTRY_ONLY = 'REGISTRY_ONLY';

type Cfg = Pick<AimeatConfig, 'mcpRemoteRegistryOnly'>;

/** The refusal of an attach to an account or a group while the setting is on, or null. */
export function registryOnlyAttachRefusal(config: Cfg): { ok: false; code: typeof REGISTRY_ONLY; message: string } | null {
  if (!config.mcpRemoteRegistryOnly) return null;
  return {
    ok: false, code: REGISTRY_ONLY,
    message: 'This node takes only the MCP servers its operator offers, so a server of your own cannot be attached. '
      + 'aimeat_mcp_list shows the ones you can use; whoever runs the node can add another to the node\'s list.',
  };
}

/** The refusal of an outbound request to a server outside the node's registry while the setting is on, or null. */
export function registryOnlyCallRefusal(
  config: Cfg, server: Pick<McpServerRecord, 'ownership' | 'slug'>,
): { ok: false; code: typeof REGISTRY_ONLY; message: string } | null {
  if (!config.mcpRemoteRegistryOnly || server.ownership === 'node') return null;
  const whose = server.ownership === 'organism' ? 'a group attached' : 'attached to your own account';
  return {
    ok: false, code: REGISTRY_ONLY,
    message: `"${server.slug}" is a server ${whose}, and this node now takes only the MCP servers its operator offers, so it is not called. `
      + 'Whoever runs the node can add it to the node\'s list; aimeat_mcp_list shows the ones you can use.',
  };
}

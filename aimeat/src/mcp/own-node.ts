/**
 * @file src/mcp/own-node.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_own_node on the node MCP (federation phase C.1): the functions of
 *   services/federation/network/own-nodes.ts that the routes of routes/federation-peer/own-nodes.ts call,
 *   for the signed-in account, with the word those routes ask (tunnel:connect).
 * @structure registerOwnNodeTools(mcp, storage, config, peers, caller)
 * @usage registerOwnNodeTools(mcp, storage, config, peers, caller);
 * @version-history
 *   2026-12-24 — end_account: the permission of a home computer's account ends.
 *   2026-12-24 — The person's home computers: in the list, and removed by node_id without a network.
 *   v1.0.0 — 2026-12-16 — Initial (federation phase C.1).
 */
import type { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import type { PeerInfo } from '../services/federation.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { toolError } from './tool-error.js';
import { scopeDeniedText } from './scope-denied-answer.js';
import { listOwnNodes, ownNodeCode, removeOwnNode } from '../services/federation/network/own-nodes.js';
import { endHomeAccount } from '../services/home-link/account-access.js';
import { listHomeComputers, removeHomeComputer } from '../services/home-link/ops.js';

export function registerOwnNodeTools(
  mcp: McpServer, storage: Storage, config: AimeatConfig, peers: Map<string, PeerInfo> | undefined, caller: () => CallerContext,
): void {
  const deps = { storage, config, peers: peers ?? new Map<string, PeerInfo>() };
  mcp.registerTool('aimeat_own_node', {
    description: descriptionFor('aimeat_own_node'), inputSchema: zodShapeFor('aimeat_own_node'), annotations: annotationsFor('aimeat_own_node'),
  }, async (args) => {
    const c = caller();
    if (!c.has('tunnel:connect')) {
      return { content: [{ type: 'text' as const, text: scopeDeniedText('aimeat_own_node', ['tunnel:connect'], { baseUrl: config.baseUrl, agentGaii: c.principal }) }], isError: true as const };
    }
    const a = args as Record<string, unknown>;
    const action = String(a.action ?? 'list');
    const network = typeof a.network === 'string' ? a.network : '';
    let out;
    if (action === 'list') {
      const own = await listOwnNodes(deps, c.owner);
      const home = await listHomeComputers(deps, c);
      out = own.ok && home.ok ? { ...own, home_computers: home.data.computers, home_account_access: home.data.account_access } : own;
    }
    else if (action === 'code') {
      if (!network || typeof a.kind !== 'string') return toolError('VALIDATION_ERROR', 'code needs network and kind.');
      out = await ownNodeCode(deps, c.owner, { network, kind: a.kind, label: typeof a.label === 'string' ? a.label : undefined, ttlHours: typeof a.ttl_hours === 'number' ? a.ttl_hours : undefined });
    } else if (action === 'remove') {
      if (typeof a.node_id !== 'string') return toolError('VALIDATION_ERROR', 'remove needs node_id, and network for an own node of a network.');
      if (!network) {
        const gone = await removeHomeComputer(deps, c, a.node_id);
        if (!gone.ok) return toolError(gone.code, gone.message);
        return { content: [{ type: 'text' as const, text: JSON.stringify(gone.data) }] };
      }
      out = await removeOwnNode(deps, c.owner, { network, nodeId: a.node_id });
    } else if (action === 'end_account') {
      if (typeof a.node_id !== 'string') return toolError('VALIDATION_ERROR', 'end_account needs node_id, the home computer\'s.');
      const over = await endHomeAccount(deps, c, a.node_id);
      if (!over.ok) return toolError(over.code, over.message);
      return { content: [{ type: 'text' as const, text: JSON.stringify(over.data) }] };
    } else return toolError('VALIDATION_ERROR', 'action is list, code, remove or end_account.');
    if (!out.ok) return toolError(out.code, out.message);
    const data: Record<string, unknown> = { ...out };
    delete data.ok;
    return { content: [{ type: 'text' as const, text: JSON.stringify(data) }] };
  });
}

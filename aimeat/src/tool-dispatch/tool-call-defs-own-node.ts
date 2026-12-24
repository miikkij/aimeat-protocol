/**
 * @file src/tool-dispatch/tool-call-defs-own-node.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_own_node on the CLI dispatch (/local/call): each action is the REST route of
 *   routes/federation-peer/own-nodes.ts (federation phase C.1).
 * @structure ownNodeCliTools
 * @usage import { ownNodeCliTools } from './tool-call-defs-own-node.js';
 * @version-history
 *   2026-12-24 — end_account (DELETE /v1/home-computers/{id}/account).
 *   2026-12-24 — aimeat_own_node "remove" without network removes a home computer.
 *   v1.0.0 — 2026-12-16 — Initial (federation phase C.1).
 */
import type { ConnectCliToolDefinition } from './tool-call-helpers.js';
import { optionalString } from './tool-call-helpers.js';

export const ownNodeCliTools: ConnectCliToolDefinition[] = [
  {
    name: 'aimeat_own_node',
    handler: async ({ client }, input) => {
      const action = optionalString(input, 'action') ?? 'list';
      const network = encodeURIComponent(optionalString(input, 'network') ?? '');
      if (action === 'list') return client.get('/v1/federation/own-nodes');
      if (action === 'code') {
        return client.post(`/v1/federation/networks/${network}/own-nodes`, {
          kind: optionalString(input, 'kind') ?? '',
          ...(optionalString(input, 'label') ? { label: optionalString(input, 'label') } : {}),
          ...(typeof input.ttl_hours === 'number' ? { ttl_hours: input.ttl_hours } : {}),
        });
      }
      if (action === 'end_account') return client.delete(`/v1/home-computers/${encodeURIComponent(optionalString(input, 'node_id') ?? '')}/account`);
      if (action === 'remove' && !network) return client.delete(`/v1/home-computers/${encodeURIComponent(optionalString(input, 'node_id') ?? '')}`);
      if (action === 'remove') return client.delete(`/v1/federation/networks/${network}/own-nodes/${encodeURIComponent(optionalString(input, 'node_id') ?? '')}`);
      throw new Error('INVALID_INPUT: action is list, code, remove or end_account.');
    },
  },
];

/**
 * @file src/tool-catalog/definitions/own-node.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_own_node: a person attaches their own node (backup, trial, device, work or
 *   capability) to a network on its hub, with nobody approving it, when the network's rules allow it
 *   (federation phase C.1, decisions P10 and P14). One handler on the node MCP (mcp/own-node.ts) and the
 *   CLI dispatch, over the routes of routes/federation-peer/own-nodes.ts.
 * @structure OWN_NODE_ACTIONS · ownNodeTools
 * @usage import { ownNodeTools } from './definitions/own-node.js';
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (federation phase C.1).
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const OWN_NODE_ACTIONS = ['list', 'code', 'remove'] as const;
const KINDS = ['backup', 'trial', 'device', 'work', 'capability'] as const;

export const ownNodeTools = [
  {
    name: 'aimeat_own_node',
    description: 'Your own nodes in a network of AIMEAT nodes: a backup node, a node to try things on, a device, a work node or a node that offers a capability, attached to the network in your name with nobody approving it, when the network\'s rules let the people of your home node do it. Call it on the network\'s hub: on your own node when it is the hub, or with `node` set to the hub when you have a member account there. '
      + '"list" (the default) answers your own nodes in each network this node runs and what each network lets you attach (kinds, how many, the role they get); "code" makes a one-time code for a node of `kind` in `network`: give it to the new node\'s operator, who joins with aimeat_federation_network action "join" and the `hub_url` the answer names; "remove" withdraws your own node `node_id` from `network`, and the other members drop it at their next round. '
      + 'An own node gets the role the network names for own nodes, never more than your home node\'s, and it goes when your account here closes, your home node leaves the network or the rule stops allowing it. Refusals: OWN_NODES_NOT_ALLOWED (the rules allow your home node no own nodes), KIND_NOT_ALLOWED, OWN_NODE_LIMIT (you have the most the rules allow; remove one), NETWORK_NOT_FOUND, NOT_YOUR_NODE, OWNER_GONE. The same as GET /v1/federation/own-nodes, POST /v1/federation/networks/{id}/own-nodes and DELETE /v1/federation/networks/{id}/own-nodes/{nodeId}.',
    caller: 'agent',
    visibility: agentEverywhere,
    annotations: { title: 'Own nodes', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    scope: 'tunnel:connect',
    surfaces: ['agent'],
    input: {
      action: { type: 'string', enum: [...OWN_NODE_ACTIONS], description: 'list (the default), code or remove.', zod: z.enum(OWN_NODE_ACTIONS) },
      network: { type: 'string', description: 'For code and remove: the network id, as list shows it.', zod: z.string().min(2).max(48) },
      kind: { type: 'string', enum: [...KINDS], description: 'For code: backup, trial, device, work or capability, one the network allows.', zod: z.enum(KINDS) },
      label: { type: 'string', description: 'For code: a note, such as which machine the node is.', zod: z.string().max(200) },
      ttl_hours: { type: 'number', description: 'For code: how long the unused code holds, in hours, at most 72. Defaults to 24.', zod: z.number().positive().max(72) },
      node_id: { type: 'string', description: 'For remove: the node id of your own node, as list shows it.', zod: z.string().min(3).max(128) },
    },
  },
] as const satisfies readonly AimeatToolDefinition[];

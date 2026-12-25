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
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   2026-12-24 — end_account, and the account of each home computer.
 *   2026-12-24 — The person's home computers, listed and removed.
 *   v1.0.0 — 2026-12-16 — Initial (federation phase C.1).
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const OWN_NODE_ACTIONS = ['list', 'code', 'remove', 'end_account'] as const;
const KINDS = ['backup', 'trial', 'device', 'work', 'capability'] as const;

export const ownNodeTools = [
  {
    name: 'aimeat_own_node',
    description: 'Your own nodes in a network of AIMEAT nodes: a backup node, a node to try things on, a device, a work node or a node that offers a capability, attached to the network in your name with nobody approving it, when the network\'s rules let the people of your home node do it. Call it on the network\'s hub: on your own node when it is the hub, or with `node` set to the hub when you have a member account there. '
      + '"list" (the default) answers your own nodes in each network this node runs and what each network lets you attach (kinds, how many, the role they get); "code" makes a one-time code for a node of `kind` in `network`: give it to the new node\'s operator, who joins with aimeat_federation_network action "join" and the `hub_url` the answer names; "remove" withdraws your own node `node_id` from `network`, and the other members drop it at their next round. '
      + 'The list also has `home_computers`: the AIMEATs on the person\'s own computers that they allowed to join this one, each with its name, node_id and whether it is connected now; "remove" with that node_id and no `network` ends one at once. A computer joins from its own side (aimeat_admin_federation_join with tier home there), and only the person, signed in here, allows it. '
      + 'Such a computer\'s `account` is the person\'s account on it that they let act in their account here (its name, its rights write, notes and messages, the last use, and the day it ends by itself), or null; "end_account" with the computer\'s node_id ends that permission and keeps the computer. Only the person changes the rights, in the Data Wallet. '
      + 'An own node gets the role the network names for own nodes, never more than your home node\'s, and it goes when your account here closes, your home node leaves the network or the rule stops allowing it. Refusals: OWN_NODES_NOT_ALLOWED (the rules allow your home node no own nodes), KIND_NOT_ALLOWED, OWN_NODE_LIMIT (you have the most the rules allow; remove one), NETWORK_NOT_FOUND, NOT_YOUR_NODE, NOT_FOUND (no such home computer), HOME_ACCOUNT_NOT_CONNECTED (it has no permission to end), OWNER_GONE. The same as GET /v1/federation/own-nodes, DELETE /v1/home-computers/{id}, DELETE /v1/home-computers/{id}/account, POST /v1/federation/networks/{id}/own-nodes and DELETE /v1/federation/networks/{id}/own-nodes/{nodeId}.',
    caller: 'agent', othersText: 'none',
    visibility: agentEverywhere,
    annotations: { title: 'Own nodes', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    scope: 'tunnel:connect',
    surfaces: ['agent'],
    input: {
      action: { type: 'string', enum: [...OWN_NODE_ACTIONS], description: 'list (the default), code, remove or end_account.', zod: z.enum(OWN_NODE_ACTIONS) },
      network: { type: 'string', description: 'For code and remove: the network id, as list shows it. Leave it out to remove a home computer.', zod: z.string().min(2).max(48) },
      kind: { type: 'string', enum: [...KINDS], description: 'For code: backup, trial, device, work or capability, one the network allows.', zod: z.enum(KINDS) },
      label: { type: 'string', description: 'For code: a note, such as which machine the node is.', zod: z.string().max(200) },
      ttl_hours: { type: 'number', description: 'For code: how long the unused code holds, in hours, at most 72. Defaults to 24.', zod: z.number().positive().max(72) },
      node_id: { type: 'string', description: 'For remove and end_account: the node id of your own node or home computer, as list shows it.', zod: z.string().min(3).max(128) },
    },
  },
] as const satisfies readonly AimeatToolDefinition[];

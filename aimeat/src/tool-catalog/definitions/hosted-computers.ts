/**
 * @file src/tool-catalog/definitions/hosted-computers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's tool for the computers it runs for the accounts. On the node's MCP endpoint
 *   (src/mcp/hosted-computers.ts), the connector MCP and the CLI (src/tool-dispatch/tool-call-defs-admin-accounts.ts),
 *   the last two over GET /v1/admin/computers and /v1/admin/owners/:name/computers/:ref.
 * @structure hostedComputerTools
 * @usage imported by tool-catalog/definitions.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (consumer accounts phase 9).
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const hostedComputerTools = [
    {
        name: 'aimeat_admin_computers',
        description: 'Operator-only. The computers you run for the accounts of this server, for example agent computers people bought: each runs one account\'s agents, and you name it with your own reference of the order. '
            + 'Action "list" (the default): every one, by account; `name` keeps one account. "get" with `name` and `ref`: one. '
            + '`state` is unfinished (a call stopped before its work was done: send it again), waiting (not connected yet), online, offline, detached (the person removed the computer or its key, and the order still runs) or removed (the order ended). The person\'s agents are counted, not named. '
            + 'Action "add" with `name`, `ref` and `public_key`: gives the account a computer. The computer makes its own Ed25519 key pair and only the public key is sent. Write the answer\'s `connector_id` into the file install-id of the connector\'s home, and the key into its config with anchor: true. The person sees the computer on Your computers, and the agents they approve start on it. The same call again changes nothing, except `computer_name` and `notice` when you send others. '
            + 'Action "replace_key" with a new `public_key`: for a computer that was made again, or that the person removed. The keys that were on it end at once, and its agents wait for the same `connector_id`. '
            + 'Action "remove": ends the order. Every key on the computer ends, the agents and their data stay, and the agents wait for the person\'s next computer. It works on a closed and on a read-only account, and a repeated call answers changed: false. '
            + 'The person\'s account history names each change. To stop a computer for a while, stop it where it runs: the work waits, and `notice` tells the person why. '
            + 'Refusals: OPERATOR_ANCHORS_OFF (whoever runs the server has not set agents.operator_anchors; add and replace_key only), FEATURE_DISABLED (computers cannot connect to this node: connect_tunnel.enabled is off; a new order only), KEY_DIFFERS (that order has another key), KEY_ENDED (that key was ended), KEY_IN_USE (another computer has that key: each makes its own), COMPUTER_REMOVED (that order ended), ACCOUNT_READ_ONLY, ACCOUNT_DISABLED, NOT_FOUND.',
        caller: 'operator', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Computers You Run for Accounts', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        // Every route of it asks requireOperator.
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            action: { type: 'string', description: 'list (the default), get, add, replace_key or remove.', zod: z.enum(['list', 'get', 'add', 'replace_key', 'remove']) },
            name: { type: 'string', description: 'The account name. Needed for every action but list.', zod: z.string().min(1).max(256) },
            ref: { type: 'string', description: 'Your reference of the order: 1 to 80 letters, digits, dots, hyphens and underscores. Needed for every action but list.', zod: z.string().min(1).max(80) },
            public_key: { type: 'string', description: 'add and replace_key: the computer\'s Ed25519 public key, 32 bytes as base64url. The private key stays on the computer.', zod: z.string().min(1).max(256) },
            computer_name: { type: 'string', description: 'add: the name the person sees first, in their language. They can rename it.', zod: z.string().max(60) },
            notice: { type: 'string', description: 'add: one text the person reads on the computer, in their language, for example why it is stopped. An empty text takes it away.', zod: z.string().max(300) },
            limit: { type: 'number', description: 'list: how many in one answer, 1 to 200 (default 100).' },
            cursor: { type: 'string', description: 'list: the `next_cursor` of the page before.', zod: z.string().max(400) },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];

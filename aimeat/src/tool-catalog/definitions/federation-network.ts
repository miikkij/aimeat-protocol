/**
 * @file src/tool-catalog/definitions/federation-network.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Catalog metadata for aimeat_federation_network (mcp/admin-federation.ts): the
 *   operator's networks of nodes, through services/federation/network/operations.ts, the same
 *   functions the routes in routes/federation-peer/network.ts call. Its own file because
 *   discovery-work-boards.ts, where the other operator federation tools are, would pass the
 *   800-line ceiling with it.
 * @structure federationNetworkTools
 * @usage imported by tool-catalog/definitions.ts into CLI_FALLBACK_TOOL_DEFINITIONS
 * @version-history
 *   v1.2.0 — 2026-12-14 — `hub` for connect and leave; the code carries the hub's key fingerprint, and
 *     the refusals HUB_KEY_MISMATCH and NETWORK_AMBIGUOUS (federation phase 4, L1 and L2).
 *   v1.1.0 — 2026-12-13 — "status" says how each member stands and which are behind; "distribution" ties the
 *     network's AIMEAT group with `group` (federation phase 3, V8 and V9).
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 1, network membership).
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

/** An id of a network or a role: what networkIdProblem() and roleIdProblem() in documents.ts take. */
const NETWORK_ID = z.string().min(2).max(48);

/** One role, as PUT /v1/federation/networks/:id/roles takes it (RoleSchema in the route). */
const ROLE = z.object({
    id: NETWORK_ID,
    name: z.string().min(1).max(80),
    tier: z.enum(['member', 'visiting', 'contact']),
    flags: z.object({
        shareCatalogue: z.boolean().optional(),
        replicateMemory: z.boolean().optional(),
        allowRouting: z.boolean().optional(),
        allowMessaging: z.boolean().optional(),
        allowBroadcast: z.boolean().optional(),
        allowSettlement: z.boolean().optional(),
        allowFederatedAuth: z.boolean().optional(),
    }).strict(),
    ttl_days: z.number().int().min(1).max(365),
    connects_to: z.union([z.literal('*'), z.array(z.string().max(48)).max(50)]),
}).strict();

export const federationNetworkTools = [
    {
        name: 'aimeat_federation_network',
        description: 'Operator-only. Networks of AIMEAT nodes. A network is a set of nodes under one hub node. The hub gives each node a signed membership with a role, and the role says what the node may do with the other members (share its catalogue, copy memory, route, message, broadcast, settle, sign people in) and which roles it connects to. Members connect to each other by themselves, with no operator in between, and a member the hub withdraws loses its links at the next sync round. The roles are rows of the network\'s own organism: its owners edit them there, and `publish_rules` signs what the rows say now as the next rules version. '
            + 'ON THE HUB: "status" (the default) lists the networks this node runs and the networks it belongs to; for each network it runs, `member_status` gives every member\'s version, health, last sync and the rules and withdrawals it holds, and `behind` names the members that are behind or not healthy, which answers "which nodes are behind" in one call; "distribution" ties an AIMEAT group to the network with `group` (a group id, "new" to make one, "none" to untie it): the network\'s live members are then the group\'s members by themselves, so a package or an install bundle (a settings template its operator applies with aimeat_admin_install_set) distributed to the group reaches every member; "create" starts a network (`network` is its id, `name`; without `roles` it starts with template roles); "roles" replaces the roles with `roles` and publishes them at once; "publish_rules" publishes the roles the organism holds now; "invite" makes a one-time code that admits one node with `role` (`ttl_hours` up to 720, `label`, `node_id` to admit only that node), and the code is answered only here, so give it to the other node\'s operator; "revoke" withdraws the member `node_id`. '
            + 'ON THE JOINING OR MEMBER NODE: "join" joins the hub at `hub_url` with the `code` its operator gave; "connect" links to another member at `member_url` through `network`, when the roles connect, or with `agreement` to a member of a partner network across that agreement; "sync" fetches the newest rules and withdrawals from the hubs now, which also runs by itself. '
            + 'Refusals carry the route\'s code: NETWORK_NOT_FOUND, NETWORK_EXISTS, ROLE_UNKNOWN, NOT_A_MEMBER, ROLES_DO_NOT_CONNECT, INVALID_CODE, HUB_KEY_MISMATCH, NETWORK_AMBIGUOUS, HUB_UNREACHABLE, MEMBER_UNREACHABLE, VALIDATION_ERROR, and an operator-role error for non-operators. '
            + 'The same as GET and POST /v1/federation/networks, PUT /v1/federation/networks/{id}/roles and /distribution, POST /v1/federation/networks/{id}/publish and /invites, DELETE /v1/federation/networks/{id}/members/{nodeId}, and POST /v1/federation/network/join, /connect-to and /sync.',
        caller: 'operator',
        visibility: agentEverywhere,
        // One tool for nine actions: "status" only reads, "revoke" withdraws a member and parks the
        // link to it, and "join" and "connect" call other nodes, so the hints are the widest of them.
        annotations: { title: 'Admin: Federation Networks', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            action: { type: 'string', enum: ['status', 'create', 'roles', 'publish_rules', 'invite', 'revoke', 'distribution', 'join', 'connect', 'sync', 'leave'], description: 'What to do. "status" (the default), "create", "roles", "publish_rules", "invite", "revoke" and "distribution" run on the hub; "join", "connect", "sync" and "leave" on the joining or member node.' },
            network: { type: 'string', description: 'The network id: 2 to 48 lowercase letters, digits and hyphens. For create it is the new id; for roles, publish_rules, invite, revoke and connect it names the network.', zod: NETWORK_ID },
            name: { type: 'string', description: 'For create: the network\'s name, as people read it.', zod: z.string().min(1).max(120) },
            roles: { type: 'array', description: 'For create (optional) and roles (required): the whole role list, 1 to 50 roles. Each role has `id`, `name`, `tier` (member, visiting or contact), `flags` (true or false for shareCatalogue, replicateMemory, allowRouting, allowMessaging, allowBroadcast, allowSettlement, allowFederatedAuth), `ttl_days` (1 to 365: how long a membership holds before it is renewed) and `connects_to` ("*" or a list of role ids).', zod: z.array(ROLE).min(1).max(50) },
            role: { type: 'string', description: 'For invite: the role id the code gives.', zod: NETWORK_ID },
            ttl_hours: { type: 'number', description: 'For invite: how long the unused code holds, in hours, at most 720. Defaults to 72.', zod: z.number().positive().max(720) },
            label: { type: 'string', description: 'For invite: a note for the operator, such as who the code is for.', zod: z.string().max(200) },
            node_id: { type: 'string', description: 'For invite: the only node the code admits (optional). For revoke: the member to withdraw, as status lists it.', zod: z.string().max(200) },
            hub_url: { type: 'string', description: 'For join: the hub\'s address, such as https://hub.example.org.', zod: z.string().min(1).max(500) },
            code: { type: 'string', description: 'For join: the one-time code the hub\'s operator gave.', zod: z.string().min(1).max(200) },
            member_url: { type: 'string', description: 'For connect: the address of the member to connect to.', zod: z.string().min(1).max(500) },
            hub: { type: 'string', description: 'For connect and leave (optional): the node id of the network\'s hub, as status lists it under `hub`. Needed only when this node belongs to two networks of the same id; the answer NETWORK_AMBIGUOUS names the hubs.', zod: z.string().min(3).max(128).regex(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/) },
            agreement: { type: 'string', description: 'For connect (optional): the network agreement to connect across, as aimeat_network_agreement lists it; `member_url` is then a member of the partner network.', zod: z.string().min(8).max(80).regex(/^agr-[A-Za-z0-9_-]+$/) },
            group: { type: 'string', description: 'For distribution: the AIMEAT group id to tie to the network (aimeat_package_distribution lists them), "new" to make one named after the network, or "none" to untie it.', zod: z.string().min(2).max(64) },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];

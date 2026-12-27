/**
 * @file src/tool-catalog/definitions/federation-network.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Catalog metadata for aimeat_federation_network (mcp/admin-federation.ts): the
 *   operator's networks of nodes, through services/federation-admin/network-operations.ts, the same
 *   functions the routes in routes/federation-peer/network.ts call. Its own file because
 *   discovery-work-boards.ts, where the other operator federation tools are, would pass the
 *   800-line ceiling with it.
 * @structure federationNetworkTools
 * @usage imported by tool-catalog/definitions.ts into CLI_FALLBACK_TOOL_DEFINITIONS
 * @version-history
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   2026-12-23 — preview_rules, `digest` for publish_rules and `rejoin` for revoke (security review portion 47).
 *   2026-12-16 — A role takes own_nodes, and the action own_nodes sets the hub's own people's rule (federation phase C.1).
 *   v1.3.0 — 2026-12-15 — The anchor actions and their inputs anchor_url, tier, days and serial (federation phase 5.5).
 *   v1.2.0 — 2026-12-14 — `hub` for connect and leave; the code carries the hub's key fingerprint, and
 *     the refusals HUB_KEY_MISMATCH and NETWORK_AMBIGUOUS (federation phase 4, L1 and L2).
 *   v1.1.0 — 2026-12-13 — "status" says how each member stands and which are behind; "distribution" ties the
 *     network's AIMEAT group with `group` (federation phase 3, V8 and V9).
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 1, network membership).
 */
import { z } from 'zod';
import { OwnNodesRuleInput } from '../../models/own-nodes-schemas.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

/** An id of a network or a role: what networkIdProblem() and roleIdProblem() in documents.ts take. */
const NETWORK_ID = z.string().min(2).max(48);

/** One role, as PUT /v1/federation/networks/:id/roles takes it (RoleSchema in the route). */
/** What people may attach as their own nodes (federation phase C.1): a role's own_nodes, and the hub's own people's rule. */
const OWN_NODES_INPUT = OwnNodesRuleInput;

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
    own_nodes: OWN_NODES_INPUT.optional(),
    join: z.literal('open').optional(),
    calls: z.array(z.string().max(INPUT_LIMITS.id).regex(/^aimeat_[a-z0-9_]{1,80}$/)).max(100).optional(),
}).strict();

export const federationNetworkTools = [
    {
        name: 'aimeat_federation_network',
        description: 'Operator-only. Networks of AIMEAT nodes. A network is a set of nodes under one hub node. The hub gives each node a signed membership with a role, and the role says what the node may do with the other members (share its catalogue, copy memory, route, message, broadcast, settle, sign people in) and which roles it connects to. Members connect to each other by themselves, with no operator in between, and a member the hub withdraws loses its links at the next sync round. The roles are rows of the network\'s own organism: its owners edit them there, and `publish_rules` signs what the rows say now as the next rules version. '
            + 'ON THE HUB: "status" (the default) lists the networks this node runs and the networks it belongs to; for each network it runs, `member_status` gives every member\'s version, health, last sync and the rules and withdrawals it holds, and `behind` names the members that are behind or not healthy, which answers "which nodes are behind" in one call; "distribution" ties an AIMEAT group to the network with `group` (a group id, "new" to make one, "none" to untie it): the network\'s live members are then the group\'s members by themselves, so a package or an install bundle (a settings template its operator applies with aimeat_admin_install_set) distributed to the group reaches every member; "create" starts a network (`network` is its id, `name`; without `roles` it starts with template roles); "roles" replaces the roles with `roles` and publishes them at once; "preview_rules" says what a publish would change in the rules in force (each role added, removed and changed, field by field and in words, with how many servers hold it) and answers a `digest`; "publish_rules" publishes the roles the organism holds now: read the preview first, say its changes to the operator, and send its `digest`, then exactly those roles are published, or RULES_CHANGED answers the new difference and nothing is published. A publish without `digest` still works and its answer says from which release it is refused;"invite" makes a one-time code that admits one node with `role` (`ttl_hours` up to 720, `label`, `node_id` to admit only that node), and the code is answered only here, so give it to the other node\'s operator; "revoke" withdraws the member `node_id`: with `rejoin` "any" (the default) it may come back by an open role, a handover or any code, and with "new_code" only a code made after the withdrawal with its `node_id` lets it back (also for a server whose membership ended before; `needs_new_code` in the status lists them); "own_nodes" sets with `own_nodes` what this hub\'s own people may attach as their own nodes, and a person\'s own node shows in `members` with `owner` and `own_kind`. '
            + 'ON THE JOINING OR MEMBER NODE: "join" joins the hub at `hub_url` with the `code` its operator gave, or, for a network that any node may join (a role with join "open", the public tier), with `network` and no code; "connect" links to another member at `member_url` through `network`, when the roles connect, or with `agreement` to a member of a partner network across that agreement; "sync" fetches the newest rules and withdrawals from the hubs now, which also runs by itself. '
            + 'ANCHORS (federation phase 5.5): an anchor is a node that vouches for networks. A node trusts the anchors its operator names (and, with a genesis address, starts with that node), and another node joins that set when two anchors of the set vouch for it. A relation through a network is held to the highest tier a live vouch of a trusted anchor gives that network (its id, hub and hub key); with no vouch it is held to the setting federation.unvouched_network_tier (member by default, which keeps every network\'s own rules). "anchors" lists the anchors this node trusts, when each was last read, the tier each network it belongs to gets and by whose vouch, and the vouches this node signed; "anchor_trust" trusts the anchor at `anchor_url`; "anchor_untrust" stops trusting `node_id`; "anchor_sync" reads the anchors now (it also runs by itself, at most once an hour). As an anchor: "vouch" with `network`, `hub_url` (the hub\'s address, whose card names its key) and `tier` vouches for a network, or with `anchor_url` for another anchor, `days` long (1 to 730, default 365); "vouch_revoke" takes the vouch `serial` back. '
            + 'Refusals carry the route\'s code: NETWORK_NOT_FOUND, NETWORK_EXISTS, ROLE_UNKNOWN, RULES_CHANGED, DIGEST_REQUIRED, NOT_A_MEMBER, MEMBER_WITHDRAWN (the hub withdrew this node until its operator makes a new code for it), ROLES_DO_NOT_CONNECT, INVALID_CODE, HUB_KEY_MISMATCH, NETWORK_AMBIGUOUS, HUB_UNREACHABLE, MEMBER_UNREACHABLE, NODE_UNREACHABLE, ANCHOR_KEY_MISMATCH, SELF_VOUCH, TOO_MANY_ANCHORS, TOO_MANY_VOUCHES, NOT_FOUND, VALIDATION_ERROR, and an operator-role error for non-operators. '
            + 'The same as GET and POST /v1/federation/networks, PUT /v1/federation/networks/{id}/roles and /distribution, GET /v1/federation/networks/{id}/publish/preview, POST /v1/federation/networks/{id}/publish and /invites, DELETE /v1/federation/networks/{id}/members/{nodeId}, and POST /v1/federation/network/join, /connect-to and /sync; the anchors are GET, POST and DELETE /v1/federation/anchors, POST /v1/federation/anchors/sync, and POST and DELETE /v1/federation/anchor/vouches.',
        caller: 'operator', othersText: 'always',
        visibility: agentEverywhere,
        // One tool for nine actions: "status" only reads, "revoke" withdraws a member and parks the
        // link to it, and "join" and "connect" call other nodes, so the hints are the widest of them.
        annotations: { title: 'Admin: Federation Networks', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            action: { type: 'string', enum: ['status', 'create', 'roles', 'preview_rules', 'publish_rules', 'invite', 'revoke', 'distribution', 'own_nodes', 'join', 'connect', 'sync', 'leave', 'anchors', 'anchor_trust', 'anchor_untrust', 'anchor_sync', 'vouch', 'vouch_revoke'], description: 'What to do. "status" (the default), "create", "roles", "preview_rules", "publish_rules", "invite", "revoke" and "distribution" run on the hub; "join", "connect", "sync" and "leave" on the joining or member node; "anchors", "anchor_trust", "anchor_untrust" and "anchor_sync" on a node that trusts anchors; "vouch" and "vouch_revoke" on an anchor.' },
            network: { type: 'string', description: 'The network id: 2 to 48 lowercase letters, digits and hyphens. For create it is the new id; for roles, preview_rules, publish_rules, invite, revoke and connect it names the network.', zod: NETWORK_ID },
            name: { type: 'string', description: 'For create: the network\'s name, as people read it.', zod: z.string().min(1).max(120) },
            roles: { type: 'array', description: 'For create (optional) and roles (required): the whole role list, 1 to 50 roles. Each role has `id`, `name`, `tier` (member, visiting or contact), `flags` (true or false for shareCatalogue, replicateMemory, allowRouting, allowMessaging, allowBroadcast, allowSettlement, allowFederatedAuth), `ttl_days` (1 to 365: how long a membership holds before it is renewed), `connects_to` ("*" or a list of role ids) `join` "open" (optional: any node joins in this role with no code, the public tier; only a contact-tier role), `calls` (optional: the only tools the people of a node in this role may call on the other nodes, as for a project node) and, optionally, `own_nodes` { kinds, max, as_role }: the own nodes a person whose home node holds this role may attach with no approval (aimeat_own_node), in the role `as_role`, which may give no higher tier than this role.', zod: z.array(ROLE).min(1).max(50) },
            role: { type: 'string', description: 'For invite: the role id the code gives.', zod: NETWORK_ID },
            ttl_hours: { type: 'number', description: 'For invite: how long the unused code holds, in hours, at most 720. Defaults to 72.', zod: z.number().positive().max(720) },
            label: { type: 'string', description: 'For invite: a note for the operator, such as who the code is for.', zod: z.string().max(200) },
            tags: { type: 'array', description: 'For invite (optional): tags the member\'s membership carries, such as a region or a field (lowercase letters, digits and hyphens, at most 20). A capability with visibility tag:<tag> opens to the people of a member whose membership carries that tag.', zod: z.array(z.string().min(1).max(40).regex(/^[a-z0-9][a-z0-9-]*$/)).max(20) },
            node_id: { type: 'string', description: 'For invite: the only node the code admits (optional). For revoke: the member to withdraw, as status lists it.', zod: z.string().max(200) },
            digest: { type: 'string', description: 'For publish_rules: the `digest` preview_rules answered. Exactly what that preview showed is published, or nothing.', zod: z.string().max(INPUT_LIMITS.id).regex(/^[0-9a-f]{64}$/) },
            rejoin: { type: 'string', enum: ['any', 'new_code'], description: 'For revoke: "any" (the default), the server may come back by an open role, a handover or any code; "new_code", only a code made afterwards that names it (invite with `node_id`) lets it back.', zod: z.enum(['any', 'new_code']) },
            hub_url: { type: 'string', description: 'For join: the hub\'s address, such as https://hub.example.org.', zod: z.string().min(1).max(500) },
            code: { type: 'string', description: 'For join: the one-time code the hub\'s operator gave.', zod: z.string().min(1).max(200) },
            member_url: { type: 'string', description: 'For connect: the address of the member to connect to.', zod: z.string().min(1).max(500) },
            hub: { type: 'string', description: 'For connect and leave (optional): the node id of the network\'s hub, as status lists it under `hub`. Needed only when this node belongs to two networks of the same id; the answer NETWORK_AMBIGUOUS names the hubs.', zod: z.string().min(3).max(128).regex(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/) },
            agreement: { type: 'string', description: 'For connect (optional): the network agreement to connect across, as aimeat_network_agreement lists it; `member_url` is then a member of the partner network.', zod: z.string().min(8).max(80).regex(/^agr-[A-Za-z0-9_-]+$/) },
            anchor_url: { type: 'string', description: 'For anchor_trust: the address of the anchor to trust. For vouch: the address of the node to vouch for as an anchor (then leave network, hub_url and tier out).', zod: z.string().min(1).max(500) },
            tier: { type: 'string', description: 'For vouch of a network: the highest tier its relations may get here and at every node that trusts this anchor: member, visiting or contact.', zod: z.enum(['member', 'visiting', 'contact']) },
            days: { type: 'number', description: 'For vouch: how many days the vouch holds, 1 to 730. Defaults to 365.', zod: z.number().int().min(1).max(730) },
            serial: { type: 'string', description: 'For vouch_revoke: the serial of the vouch to take back, as "anchors" lists it under `issued`.', zod: z.string().min(3).max(80) },
            own_nodes: { type: 'object', description: 'For own_nodes: what this hub\'s own people may attach as their own nodes with no approval, { "kinds": ["backup", "trial", "device", "work", "capability"] (some of these), "max": 1 to 20 per person, "as_role": the role id an own node gets }; null clears it. People of a member node follow its role\'s own_nodes instead. A person makes the code with aimeat_own_node.', zod: OWN_NODES_INPUT.nullable() },
            group: { type: 'string', description: 'For distribution: the AIMEAT group id to tie to the network (aimeat_package_distribution lists them), "new" to make one named after the network, or "none" to untie it.', zod: z.string().min(2).max(64) },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];

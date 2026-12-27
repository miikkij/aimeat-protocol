/**
 * @file src/tool-catalog/definitions/federation-requests.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Catalog metadata for two operator tools of mcp/admin-federation.ts:
 *   aimeat_admin_federation_request_decide, the answer to a peering request (services/federation/decide-request.ts),
 *   and aimeat_admin_federation_support_set, which peer answers support here
 *   (services/federation-admin/support-switch.ts); the routes call the same services. Its own file because discovery-work-boards.ts, where the other operator federation tools are,
 *   would pass the 800-line ceiling with it.
 * @structure federationRequestTools
 * @usage imported by tool-catalog/definitions.ts into CLI_FALLBACK_TOOL_DEFINITIONS
 * @version-history
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.1.0 — 2026-12-24 — aimeat_admin_federation_support_set (Jouni, 2026-12-24).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const federationRequestTools = [
    {
        name: 'aimeat_admin_federation_request_decide',
        description: 'Operator-only. Approve or reject a peering request that waits on this node: another server asked to become a peer. Read aimeat_admin_federation first; `requests.pending` has the ids, and each row says who asks, from which address and with which `public_key`. Three things on a row change what an approval means, so say them to the operator before you approve: `held_peer` is a peer this node already holds under the same node id; `replaces_held_peer` true means the request comes under ANOTHER key than that peer, which is either the same server after it lost its key or somebody else using its name; `removed_before` is when the operator removed this server, and the approval lets it back. An approval that would replace a held peer is refused with PEER_KEY_MISMATCH, which shows both keys, until you send the held peer\'s key in `replace_key`. Send it only after the operator has confirmed with the other server\'s operator, in another channel, that the server has a new key; when they cannot confirm it, reject. An approved peer still waits for Activate on the Federation page. When the request comes from a peer this node holds under the same key, usually after a break, the approval updates its address and leaves its tier and permissions as they are. PEER_CHANGED means the link changed meanwhile and nothing was done: read the requests again. The same as PUT /v1/admin/peering/requests/{id}. Returns an operator-role error for non-operators.',
        caller: 'operator', othersText: 'none',
        visibility: agentEverywhere,
        // With replace_key it puts another key and address in the place of a held peer.
        annotations: { title: 'Admin: Decide a Peering Request', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            request_id: { type: 'string', required: true, description: 'The request, by its id in `requests.pending` of aimeat_admin_federation.' },
            decision: { type: 'string', required: true, enum: ['approve', 'reject'], description: '"approve" makes the server a peer, waiting for Activate; "reject" closes the request and changes nothing else.', zod: z.enum(['approve', 'reject']) },
            replace_key: { type: 'string', description: 'Only to replace a peer held under another key: that peer\'s own key, `held_peer.public_key` of the request.', zod: z.string().max(200) },
            reason: { type: 'string', description: 'Why, in a few words. Repeated in the answer.', zod: z.string().max(500) },
        },
    },
    {
        name: 'aimeat_admin_federation_support_set',
        description: 'Operator-only. Choose which peer answers support here: `support: true` sends every new message to support@operators to that peer\'s operators, `support: false` gives support back to this server\'s own operators. One peer at most answers it, so while another active peer does the call is refused with ONE_UPSTREAM_ONLY, which names it: call with `support: false` for that peer first. A peer that may not deliver messages here is refused with MESSAGING_DISABLED. A message that was written while the earlier support server did not answer stays addressed to that server. Every answer therefore has `support_waiting`: per server that is not the one chosen now, how many messages to support still wait for it, when the oldest was written and when it is given up. When `support_waiting_note` is not null, tell the operator what it says, because those people have no answer yet and their messages do not move to the new server. `support_answered_by` is the peer that answers now, or null for this server\'s own operators. NOT_FOUND for a node that is not a peer, and an operator-role error for non-operators. The same as PUT /v1/federation/peers/:nodeId/support.',
        caller: 'operator', othersText: 'none',
        visibility: agentEverywhere,
        // The same choice twice leaves the same peer; the earlier choice was a setting, not data.
        annotations: { title: 'Admin: Choose Which Peer Answers Support', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            node_id: { type: 'string', required: true, description: 'The peer, by its node id as aimeat_admin_federation lists it.' },
            support: { type: 'boolean', required: true, description: 'true: this peer answers support here. false: it does not, and this server\'s own operators do.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];

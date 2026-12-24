/**
 * @file src/tool-catalog/definitions/federation-requests.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Catalog metadata for aimeat_admin_federation_request_decide (mcp/admin-federation.ts): the
 *   operator's answer to a peering request, through services/peer/decide-request.ts, which the routes call
 *   too. Its own file because discovery-work-boards.ts, where the other operator federation tools are,
 *   would pass the 800-line ceiling with it.
 * @structure federationRequestTools
 * @usage imported by tool-catalog/definitions.ts into CLI_FALLBACK_TOOL_DEFINITIONS
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const federationRequestTools = [
    {
        name: 'aimeat_admin_federation_request_decide',
        description: 'Operator-only. Approve or reject a peering request that waits on this node: another server asked to become a peer. Read aimeat_admin_federation first; `requests.pending` has the ids, and each row says who asks, from which address and with which `public_key`. Three things on a row change what an approval means, so say them to the operator before you approve: `held_peer` is a peer this node already holds under the same node id; `replaces_held_peer` true means the request comes under ANOTHER key than that peer, which is either the same server after it lost its key or somebody else using its name; `removed_before` is when the operator removed this server, and the approval lets it back. An approval that would replace a held peer is refused with PEER_KEY_MISMATCH, which shows both keys, until you send the held peer\'s key in `replace_key`. Send it only after the operator has confirmed with the other server\'s operator, in another channel, that the server has a new key; when they cannot confirm it, reject. An approved peer still waits for Activate on the Federation page. When the request comes from a peer this node holds under the same key, usually after a break, the approval updates its address and leaves its tier and permissions as they are. PEER_CHANGED means the link changed meanwhile and nothing was done: read the requests again. The same as PUT /v1/admin/peering/requests/{id}. Returns an operator-role error for non-operators.',
        caller: 'operator',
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
] as const satisfies readonly AimeatToolDefinition[];

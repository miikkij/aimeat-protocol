/**
 * @file src/tool-dispatch/tool-call-defs-team-work.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_team_proposal and aimeat_team_start_message behind `/local/call/<tool>` and the
 *   connector MCP: thin calls on /v1/teams/:id/proposals and /v1/teams/:id/start-message
 *   (routes/organisms/team-work.ts), so the node decides the permissions and the limits.
 * @structure teamWorkCliTools[] — registered by tool-dispatch/index.ts
 * @usage import { teamWorkCliTools } from './tool-call-defs-team-work.js';
 * @version-history
 *   v1.0.0 -- 2026-12-24 -- Initial.
 */
import type { ConnectCliToolDefinition, JsonObject } from './tool-call-helpers.js';
import { requiredString } from './tool-call-helpers.js';

const bodyOf = (input: JsonObject, fields: readonly string[]): JsonObject =>
    Object.fromEntries(fields.filter(k => input[k] !== undefined).map(k => [k, input[k]]));

// The paths are written out in each call: scripts/inventory/field-reach.ts matches a CLI tool to its
// route by the REST call it can see in the source.
export const teamWorkCliTools: ConnectCliToolDefinition[] = [
    {
        name: 'aimeat_team_proposal',
        handler: ({ client }, input) => {
            const id = encodeURIComponent(requiredString(input, 'organism_id'));
            const action = typeof input.action === 'string' ? input.action : 'list';
            if (action === 'propose') return client.post(`/v1/teams/${id}/proposals`, bodyOf(input, ['items', 'accept']));
            if (action === 'accept') return client.post(`/v1/teams/${id}/proposals/accept`, bodyOf(input, ['ids', 'title', 'detail']));
            if (action === 'dismiss') return client.post(`/v1/teams/${id}/proposals/dismiss`, bodyOf(input, ['ids', 'reason']));
            if (action === 'mode') return client.post(`/v1/teams/${id}/proposals/mode`, bodyOf(input, ['direct']));
            return client.get(`/v1/teams/${id}/proposals`);
        },
    },
    {
        name: 'aimeat_team_start_message',
        handler: ({ client }, input) => {
            const id = encodeURIComponent(requiredString(input, 'organism_id'));
            if (typeof input.weekly === 'boolean') return client.post(`/v1/teams/${id}/start-message/weekly`, { on: input.weekly });
            return client.post(`/v1/teams/${id}/start-message`, bodyOf(input, ['to', 'note', 'dry_run']));
        },
    },
];

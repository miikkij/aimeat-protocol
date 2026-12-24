/**
 * @file src/tool-dispatch/tool-call-defs-team-unit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_team_unit behind `/local/call/<tool>` and the connector MCP: thin calls on
 *   /v1/teams/:id/unit (routes/organisms/team-unit.ts), so the node decides who may do what.
 * @structure teamUnitCliTools[] — registered by tool-dispatch/index.ts
 * @usage import { teamUnitCliTools } from './tool-call-defs-team-unit.js';
 * @version-history
 *   v1.0.0 -- 2026-12-24 -- Initial.
 */
import type { ConnectCliToolDefinition, JsonObject } from './tool-call-helpers.js';
import { requiredString } from './tool-call-helpers.js';

const bodyOf = (input: JsonObject, fields: readonly string[]): JsonObject =>
    Object.fromEntries(fields.filter(k => input[k] !== undefined).map(k => [k, input[k]]));

// The paths are written out in each call: scripts/inventory/field-reach.ts matches a CLI tool to its
// route by the REST call it can see in the source.
export const teamUnitCliTools: ConnectCliToolDefinition[] = [
    {
        name: 'aimeat_team_unit',
        handler: ({ client }, input) => {
            const id = encodeURIComponent(requiredString(input, 'organism_id'));
            const action = typeof input.action === 'string' ? input.action : 'read';
            if (action === 'ask') return client.post(`/v1/teams/${id}/unit`, bodyOf(input, ['unit', 'blockers', 'decisions']));
            if (action === 'shares') return client.post(`/v1/teams/${id}/unit/shares`, bodyOf(input, ['blockers', 'decisions']));
            if (action === 'leave') return client.delete(`/v1/teams/${id}/unit`);
            if (action === 'answer') return client.post(`/v1/teams/${id}/unit/teams/${encodeURIComponent(requiredString(input, 'team'))}`, bodyOf(input, ['accept', 'reason']));
            if (action === 'take') return client.post(`/v1/teams/${id}/unit/blockers`, bodyOf(input, ['team', 'item', 'who', 'note', 'answer']));
            if (action === 'for_teams') return client.post(`/v1/teams/${id}/unit/for-teams`, bodyOf(input, ['decision', 'on']));
            if (action === 'adopt') return client.post(`/v1/teams/${id}/unit/decisions/${encodeURIComponent(requiredString(input, 'decision'))}`, bodyOf(input, ['adopt', 'reason']));
            return client.get(`/v1/teams/${id}/unit`);
        },
    },
];

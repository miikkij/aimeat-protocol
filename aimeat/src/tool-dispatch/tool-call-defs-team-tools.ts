/**
 * @file src/tool-dispatch/tool-call-defs-team-tools.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_team_tools behind `/local/call/<tool>` and the connector MCP: thin calls on
 *   /v1/teams/:id/tools (routes/organisms/team-tools.ts), so the node decides who may do what.
 * @structure teamToolsCliTools[] — registered by tool-dispatch/index.ts
 * @usage import { teamToolsCliTools } from './tool-call-defs-team-tools.js';
 * @version-history
 *   v1.1.0 -- 2026-12-25 -- A read asks for TEAM_TOOLS_CANDIDATES candidates and sends `q`.
 *   v1.0.0 -- 2026-12-24 -- Initial.
 */
import type { ConnectCliToolDefinition, JsonObject } from './tool-call-helpers.js';
import { requiredString } from './tool-call-helpers.js';
import { TEAM_TOOLS_CANDIDATES } from '../tool-catalog/definitions/team-tools.js';

const bodyOf = (input: JsonObject, fields: readonly string[]): JsonObject =>
    Object.fromEntries(fields.filter(k => input[k] !== undefined).map(k => [k, input[k]]));

export const teamToolsCliTools: ConnectCliToolDefinition[] = [
    {
        name: 'aimeat_team_tools',
        handler: ({ client }, input) => {
            const id = encodeURIComponent(requiredString(input, 'organism_id'));
            const action = typeof input.action === 'string' ? input.action : 'read';
            if (action === 'read') return client.get(`/v1/teams/${id}/tools?limit=${TEAM_TOOLS_CANDIDATES}${typeof input.q === 'string' && input.q ? `&q=${encodeURIComponent(input.q)}` : ''}`);
            const fields = action === 'add' ? ['app', 'note'] : action === 'everyone' ? ['app', 'on'] : ['app'];
            return client.post(`/v1/teams/${id}/tools`, { action, ...bodyOf(input, fields) });
        },
    },
];

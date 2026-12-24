/**
 * @file src/tool-dispatch/tool-call-defs-team-handover.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_team_handover behind `/local/call/<tool>` and the connector MCP: thin calls on
 *   /v1/teams/:id/handovers (routes/organisms/team-handovers.ts), so the node decides who may do what.
 * @structure teamHandoverCliTools[] — registered by tool-dispatch/index.ts
 * @usage import { teamHandoverCliTools } from './tool-call-defs-team-handover.js';
 * @version-history
 *   v1.0.0 -- 2026-12-24 -- Initial.
 */
import type { ConnectCliToolDefinition, JsonObject } from './tool-call-helpers.js';
import { requiredString } from './tool-call-helpers.js';

const bodyOf = (input: JsonObject, fields: readonly string[]): JsonObject =>
    Object.fromEntries(fields.filter(k => input[k] !== undefined).map(k => [k, input[k]]));

// The paths are written out in each call: scripts/inventory/field-reach.ts matches a CLI tool to its
// route by the REST call it can see in the source.
export const teamHandoverCliTools: ConnectCliToolDefinition[] = [
    {
        name: 'aimeat_team_handover',
        handler: ({ client }, input) => {
            const team = encodeURIComponent(requiredString(input, 'organism_id'));
            const action = typeof input.action === 'string' ? input.action : 'read';
            if (action === 'intake') return client.post(`/v1/teams/${team}/handovers/intake`, bodyOf(input, ['on', 'takes', 'terms', 'receivers']));
            if (action === 'send') return client.post(`/v1/teams/${team}/handovers`, bodyOf(input, ['to', 'id', 'item', 'title', 'text', 'refs', 'checks']));
            if (['take', 'return', 'done', 'withdraw'].includes(action)) {
                return client.post(`/v1/teams/${team}/handovers/${encodeURIComponent(requiredString(input, 'id'))}`, { action, ...bodyOf(input, ['who', 'reason', 'answer', 'checks']) });
            }
            if (typeof input.to === 'string' && input.to) return client.get(`/v1/teams/${team}/handovers?to=${encodeURIComponent(input.to)}`);
            if (typeof input.id === 'string' && input.id) return client.get(`/v1/teams/${team}/handovers/${encodeURIComponent(input.id)}`);
            return client.get(`/v1/teams/${team}/handovers`);
        },
    },
];

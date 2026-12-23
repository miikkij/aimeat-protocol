/**
 * @file src/tool-dispatch/tool-call-defs-matters.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_matter behind `/local/call/<tool>` and the connector MCP: a thin call on
 *   /v1/matters (routes/matters/matters.ts), so the node decides the permissions, the limits and who may open
 *   a matter. The bodies are built from the field lists of models/matter-schemas.ts, the lists the node
 *   MCP uses.
 * @structure matterCliTools[] — registered by tool-dispatch/index.ts
 * @usage import { matterCliTools } from './tool-call-defs-matters.js';
 * @version-history
 *   v1.0.0 -- 2026-12-23 -- Initial.
 */
import type { ConnectCliToolDefinition, JsonObject } from './tool-call-helpers.js';
import { requiredString } from './tool-call-helpers.js';
import { MATTER_ACT_FIELDS, MATTER_START_FIELDS } from '../models/matter-schemas.js';

const bodyOf = (input: JsonObject, fields: readonly string[]): JsonObject =>
    Object.fromEntries(fields.filter(k => input[k] !== undefined).map(k => [k, input[k]]));

// The paths are written out in each call: scripts/inventory/field-reach.ts matches a CLI tool to its
// route by the REST call it can see in the source.
export const matterCliTools: ConnectCliToolDefinition[] = [
    {
        name: 'aimeat_matter',
        handler: ({ client }, input) => {
            const action = typeof input.action === 'string' ? input.action : 'list';
            if (action === 'list') return client.get(`/v1/matters${input.include_closed === true ? '?include_closed=true' : ''}`);
            if (action === 'start') return client.post('/v1/matters', bodyOf(input, MATTER_START_FIELDS));
            const id = encodeURIComponent(requiredString(input, 'id'));
            if (action === 'read') return client.get(`/v1/matters/${id}${typeof input.before === 'number' ? `?before=${input.before}` : ''}`);
            return client.post(`/v1/matters/${id}/act`, { action, ...bodyOf(input, MATTER_ACT_FIELDS) });
        },
    },
];

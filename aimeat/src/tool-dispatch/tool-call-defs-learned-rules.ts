/**
 * @file src/tool-dispatch/tool-call-defs-learned-rules.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_learned_rule behind `/local/call/<tool>` and the connector MCP: a thin call on
 *   /v1/learned-rules (routes/learned-rules/learned-rules.ts), so the node decides the permissions and the limits.
 *   The bodies are built from the field lists of models/learned-rule-schemas.ts, the lists the node MCP
 *   uses.
 * @structure learnedRuleCliTools[] — registered by tool-dispatch/index.ts
 * @usage import { learnedRuleCliTools } from './tool-call-defs-learned-rules.js';
 * @version-history
 *   v1.0.0 -- 2026-12-23 -- Initial.
 */
import type { ConnectCliToolDefinition, JsonObject } from './tool-call-helpers.js';
import { requiredString } from './tool-call-helpers.js';
import { ACT_FIELDS, PROPOSE_FIELDS } from '../models/learned-rule-schemas.js';

const bodyOf = (input: JsonObject, fields: readonly string[]): JsonObject =>
    Object.fromEntries(fields.filter(k => input[k] !== undefined).map(k => [k, input[k]]));

// The paths are written out in each call: scripts/inventory/field-reach.ts matches a CLI tool to its
// route by the REST call it can see in the source.
export const learnedRuleCliTools: ConnectCliToolDefinition[] = [
    {
        name: 'aimeat_learned_rule',
        handler: ({ client }, input) => {
            const action = typeof input.action === 'string' ? input.action : 'list';
            if (action === 'list') return client.get(`/v1/learned-rules${input.include_declined === true ? '?include_declined=true' : ''}`);
            if (action === 'propose') return client.post('/v1/learned-rules', bodyOf(input, PROPOSE_FIELDS));
            const id = encodeURIComponent(requiredString(input, 'id'));
            if (action === 'read') return client.get(`/v1/learned-rules/${id}`);
            return client.post(`/v1/learned-rules/${id}/act`, { action, ...bodyOf(input, ACT_FIELDS) });
        },
    },
];

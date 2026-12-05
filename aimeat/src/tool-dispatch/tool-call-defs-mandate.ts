/**
 * @file tool-dispatch/tool-call-defs-mandate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_mandate on the CLI dispatch (`/local/call/<tool>`) and so on the connector MCP:
 *   a thin proxy over /v1/mandates, one REST call per action, so the permission words, the feature
 *   switch and the owner-in-person rule are the node's answer here too. checkMandateInput (the
 *   catalog's one table) runs first, as on the node MCP. Nothing in this file decides anything.
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 4).
 */
import type { ConnectCliToolDefinition, JsonObject } from './tool-call-helpers.js';
import { requiredString, optionalString } from './tool-call-helpers.js';
import { checkMandateInput } from '../tool-catalog/definitions/mandate.js';

const PREPARE_FIELDS = ['agent', 'what', 'valid_until', 'permissions', 'in_name_of', 'limit'] as const;

export const mandateCliTools: ConnectCliToolDefinition[] = [
    {
        // → GET /v1/mandates, POST /v1/mandates/proposals, POST /v1/mandates/check, POST /v1/mandates/{id}/withdraw|present
        name: 'aimeat_mandate',
        handler: ({ client }, input) => {
            const checked = checkMandateInput(Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)));
            if (!checked.ok) throw new Error(`INVALID_INPUT: ${checked.message}`);
            switch (checked.action) {
                case 'prepare':
                    return client.post('/v1/mandates/proposals', Object.fromEntries(PREPARE_FIELDS.filter(f => input[f] !== undefined).map(f => [f, input[f]])) as JsonObject);
                case 'list': {
                    const agent = optionalString(input, 'agent');
                    return client.get(`/v1/mandates${agent ? `?agent=${encodeURIComponent(agent)}` : ''}`);
                }
                case 'withdraw':
                    return client.post(`/v1/mandates/${encodeURIComponent(requiredString(input, 'mandate'))}/withdraw`, {});
                case 'check': {
                    const presenter = optionalString(input, 'presenter');
                    return client.post('/v1/mandates/check', { mandate: requiredString(input, 'mandate'), ...(presenter ? { presenter } : {}) });
                }
                case 'present':
                    return client.post(`/v1/mandates/${encodeURIComponent(requiredString(input, 'mandate'))}/present`, { audience: requiredString(input, 'audience') });
                default: throw new Error(`INVALID_INPUT: unknown action "${checked.action}"`);
            }
        },
    },
];

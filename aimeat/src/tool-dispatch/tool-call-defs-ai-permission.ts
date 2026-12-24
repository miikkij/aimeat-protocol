/**
 * @file src/tool-dispatch/tool-call-defs-ai-permission.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_ai_permission behind `/local/call/<tool>` and the connector MCP: thin calls on
 *   /v1/organisms/:id/ai-permission (routes/organisms/ai-permission.ts), so the node decides who may do what.
 * @structure aiPermissionCliTools[] — registered by tool-dispatch/index.ts
 * @usage import { aiPermissionCliTools } from './tool-call-defs-ai-permission.js';
 * @version-history
 *   v1.0.0 -- 2026-12-24 -- Initial.
 */
import type { ConnectCliToolDefinition } from './tool-call-helpers.js';
import { requiredString } from './tool-call-helpers.js';

const FIELDS = { set: ['ws', 'allow', 'programs', 'given_by', 'until', 'note'], clear: ['ws'] };

export const aiPermissionCliTools: ConnectCliToolDefinition[] = [
    {
        name: 'aimeat_ai_permission',
        handler: ({ client }, input) => {
            const path = `/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/ai-permission`;
            if (input.action !== 'set' && input.action !== 'clear') return client.get(path);
            const given = FIELDS[input.action].filter(k => input[k] !== undefined).map(k => [k, input[k]]);
            return client.post(path, { action: input.action, ...Object.fromEntries(given) });
        },
    },
];

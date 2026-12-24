/**
 * @file src/tool-dispatch/tool-call-defs-reuse.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_reuse on the CLI dispatch (`/local/call/<tool>`) and so on the connector MCP: one
 *   REST call of /v1/reuse per action. Nothing in this file decides anything.
 * @structure reuseCliTools
 * @usage imported by tool-dispatch/index.ts
 * @version-history
 *   v1.2.0 — 2026-12-24 — The actions `look` and `untake`.
 *   v1.1.0 — 2026-12-24 — The action `import`.
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import { REUSE_ACTIONS } from '../tool-catalog/definitions/reuse.js';
import type { ConnectCliToolDefinition, JsonObject } from './tool-call-helpers.js';
import { requiredString } from './tool-call-helpers.js';

export const reuseCliTools: ConnectCliToolDefinition[] = [
    {
        // → GET /v1/reuse/find, /material, /uses, /users and /rule; POST /v1/reuse/uses, /imports, /wants, /share and /rule/ask; DELETE /v1/reuse/uses/{receipt}
        name: 'aimeat_reuse',
        handler: ({ client }, input) => {
            const action = requiredString(input, 'action');
            const spec = REUSE_ACTIONS[action];
            if (!spec) throw new Error(`action is one of ${Object.keys(REUSE_ACTIONS).join(', ')}`);
            for (const f of spec.required) requiredString(input, f);
            const body: JsonObject = Object.fromEntries([...spec.required, ...spec.optional].filter(f => input[f] !== undefined).map(f => [f, input[f]]));
            const query = (): string => {
                const q = new URLSearchParams(Object.fromEntries(Object.entries(body).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : String(v)])));
                return q.size ? `?${q.toString()}` : '';
            };
            switch (action) {
                case 'find': return client.get(`/v1/reuse/find${query()}`);
                case 'look': return client.get(`/v1/reuse/material${query()}`);
                case 'untake': return client.delete(`/v1/reuse/uses/${encodeURIComponent(String(body.receipt))}`);
                case 'take': return client.post('/v1/reuse/uses', body);
                case 'import': return client.post('/v1/reuse/imports', body);
                case 'uses': return client.get(`/v1/reuse/uses${query()}`);
                case 'users': return client.get(`/v1/reuse/users${query()}`);
                case 'want': return client.post('/v1/reuse/wants', body);
                case 'share': return client.post('/v1/reuse/share', body);
                default: return Object.keys(body).length ? client.post('/v1/reuse/rule/ask', { uses: [], ...body }) : client.get('/v1/reuse/rule');
            }
        },
    },
];

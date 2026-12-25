/**
 * @file src/tool-dispatch/tool-call-defs-reuse.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_reuse on the CLI dispatch (`/local/call/<tool>`) and so on the connector MCP: one
 *   REST call of /v1/reuse per action. Nothing in this file decides anything.
 * @structure reuseCliTools
 * @usage imported by tool-dispatch/index.ts
 * @version-history
 *   v1.3.0 — 2026-12-24 — Saved searches and the folders of the person's own computer.
 *   v1.2.0 — 2026-12-24 — The actions `look` and `untake`.
 *   v1.1.0 — 2026-12-24 — The action `import`.
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import { REUSE_ACTIONS } from '../tool-catalog/definitions/reuse.js';
import type { ConnectCliToolDefinition, JsonObject } from './tool-call-helpers.js';
import { inputError, requiredString } from './tool-call-helpers.js';

export const reuseCliTools: ConnectCliToolDefinition[] = [
    {
        // → GET /v1/reuse/find, /material, /uses, /users and /rule; POST /v1/reuse/uses, /imports, /wants, /share, /watches and /rule/ask; DELETE /v1/reuse/uses/{receipt} and /watches/{id}; POST /v1/reuse/uses/{receipt}/update and PATCH /v1/reuse/uses/{receipt}; GET /v1/home-folders and /v1/home-folders/{id}/files; PATCH, DELETE /v1/home-folders/{id}
        name: 'aimeat_reuse',
        handler: ({ client }, input) => {
            const action = requiredString(input, 'action');
            const spec = REUSE_ACTIONS[action];
            if (!spec) throw inputError(`action is one of ${Object.keys(REUSE_ACTIONS).join(', ')}`);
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
                case 'update': {
                    const { receipt, auto, ...rest } = body;
                    // Each path is written out where it is called: check:field-reach reads which route takes a field from it.
                    if (auto !== undefined) return client.patch(`/v1/reuse/uses/${encodeURIComponent(String(receipt))}`, { auto });
                    return client.post(`/v1/reuse/uses/${encodeURIComponent(String(receipt))}/update`, rest);
                }
                case 'take': return client.post('/v1/reuse/uses', body);
                case 'import': return client.post('/v1/reuse/imports', body);
                case 'uses': return client.get(`/v1/reuse/uses${query()}`);
                case 'users': return client.get(`/v1/reuse/users${query()}`);
                case 'want': return client.post('/v1/reuse/wants', body);
                case 'watch': return client.post('/v1/reuse/watches', body);
                case 'watches': return client.get('/v1/reuse/watches');
                case 'unwatch': return client.delete(`/v1/reuse/watches/${encodeURIComponent(String(body.watch))}`);
                case 'folders': {
                    const { folder, ...ask } = body;
                    const q = new URLSearchParams(Object.fromEntries(Object.entries(ask).map(([k, v]) => [k, String(v)])));
                    if (!folder) return client.get('/v1/home-folders');
                    return client.get(`/v1/home-folders/${encodeURIComponent(String(folder))}/files${q.size ? `?${q.toString()}` : ''}`);
                }
                case 'folder': {
                    const { folder, stop, ...change } = body;
                    if (stop) return client.delete(`/v1/home-folders/${encodeURIComponent(String(folder))}`);
                    return client.patch(`/v1/home-folders/${encodeURIComponent(String(folder))}`, change);
                }
                case 'share': return client.post('/v1/reuse/share', body);
                default: return Object.keys(body).length ? client.post('/v1/reuse/rule/ask', { uses: [], ...body }) : client.get('/v1/reuse/rule');
            }
        },
    },
];

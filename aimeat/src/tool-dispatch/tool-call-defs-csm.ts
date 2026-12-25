/**
 * @file src/tool-dispatch/tool-call-defs-csm.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_csm on the CLI dispatch (`/local/call/<tool>`) and so on the connector MCP: a thin
 *   proxy over /v1/csm, one REST call per action, so the owner prefix, the visibility, the version check
 *   and the in-use refusal are the node's answer here too. Nothing in this file decides anything.
 * @structure csmCliTools
 * @version-history
 *   2026-12-25 — lock_get and lock_remove pass `account`, which the operator names (Core 6.6).
 *   2026-12-25 — Actions lock_get, lock_set and lock_remove, over /v1/memory/{key}/schema (security
 *     review, item E1.7).
 *   2026-12-14 — aimeat_csm runs checkCsmInput, the node MCP tool's check, before any request: a field
 *     the action does not take is refused instead of ignored (CLI ↔ MCP parity run).
 *   v1.0.0 — 2026-11-07 — Initial (CSM owner prefix, visibility, versions, csm:write, draft; Jouni, 2026-11-07).
 */
import type { ConnectCliToolDefinition, JsonObject } from './tool-call-helpers.js';
import { inputError, requiredString, query } from './tool-call-helpers.js';
import { checkCsmInput } from '../tool-catalog/definitions/csm.js';

/** The fields of input that go into the body under their own names, when present. */
const pick = (input: JsonObject, keys: readonly string[]): JsonObject =>
    Object.fromEntries(keys.filter(k => input[k] !== undefined && input[k] !== null).map(k => [k, input[k]]));

export const csmCliTools: ConnectCliToolDefinition[] = [
    {
        // → GET /v1/csm, GET/PUT/PATCH/DELETE /v1/csm/{name}, GET .../versions(/{n}), GET /v1/csm/templates(/{type}),
        //   POST /v1/csm/draft, POST /v1/csm, GET/PUT/DELETE /v1/memory/{key}/schema
        name: 'aimeat_csm',
        handler: ({ client }, input) => {
            // The node MCP tool's own check: an unknown action, every missing field and every field the
            // action does not take, named at once. This handler skipped it and ignored such fields.
            const checked = checkCsmInput(input);
            if (!checked.ok) return Promise.resolve({ ok: false as const, error: { code: 'INVALID_INPUT', message: checked.message } });
            const action = requiredString(input, 'action');
            // The name, path-encoded; read only by the actions that take one.
            const n = () => encodeURIComponent(requiredString(input, 'name'));
            const lockPath = () => `/v1/memory/${encodeURIComponent(requiredString(input, 'key'))}/schema`;
            switch (action) {
                case 'list': return client.get(`/v1/csm${query({ service_type: typeof input.service_type === 'string' ? input.service_type : undefined })}`);
                case 'get': return client.get(`/v1/csm/${n()}`);
                case 'versions': return client.get(typeof input.version === 'number' ? `/v1/csm/${n()}/versions/${input.version}` : `/v1/csm/${n()}/versions`);
                case 'templates': return client.get(typeof input.type === 'string'
                    ? `/v1/csm/templates/${encodeURIComponent(input.type)}?format=json` : '/v1/csm/templates');
                case 'from_sample': return client.post('/v1/csm/draft', pick(input, ['name', 'sample', 'service_type', 'description']));
                case 'create': return client.post('/v1/csm', pick(input, ['yaml', 'definition', 'visibility', 'federate']));
                case 'update': return client.put(`/v1/csm/${n()}`, pick(input, ['yaml', 'definition', 'expected_version']));
                case 'set_visibility': return client.patch(`/v1/csm/${n()}`, pick(input, ['visibility']));
                case 'delete': return client.delete(`/v1/csm/${n()}`);
                case 'lock_get': return client.get(`${lockPath()}${query({ account: typeof input.account === 'string' ? input.account : undefined })}`);
                case 'lock_set': return client.put(lockPath(), pick(input, ['schema', 'apply_to', 'schema_mode', 'semantic_context']));
                case 'lock_remove': return client.delete(`${lockPath()}${query({ apply_to: typeof input.apply_to === 'string' ? input.apply_to : undefined, account: typeof input.account === 'string' ? input.account : undefined })}`);
                default: throw inputError('action is one of list, get, versions, templates, from_sample, create, update, set_visibility, delete, lock_get, lock_set, lock_remove');
            }
        },
    },
];

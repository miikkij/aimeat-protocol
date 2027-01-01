/**
 * @file src/tool-dispatch/tool-call-defs-admin-accounts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The CLI handlers of the operator's tools on one account: deactivate it or read and clear its
 *   profile, open it again, erase it, and take its two-step sign-in off. Moved from tool-call-defs-core.ts
 *   and spread into coreTools at the place they came from.
 * @structure adminAccountCliTools[] -- each a proxy over the route that does the work
 * @usage import { adminAccountCliTools } from './tool-call-defs-admin-accounts.js';
 * @version-history
 *   2027-01-02 -- aimeat_admin_account_read_only forwards an empty reason, which takes the stored one away.
 *   2026-12-29 -- aimeat_admin_computers (consumer accounts phase 9).
 *   2026-12-29 -- aimeat_admin_account_restore (consumer accounts phase 7).
 *   2026-12-27 -- aimeat_admin_account_state and aimeat_admin_account_read_only (consumer accounts phase 7).
 *   2026-12-27 -- aimeat_admin_account_limits and aimeat_admin_account_limits_set (consumer accounts phase 6).
 *   v1.0.1 -- 2026-12-25 -- The profile's two paths are written where they are called, for check:field-reach.
 *   v1.0.0 -- 2026-12-24 -- Extracted from tool-call-defs-core.ts (max-file-lines).
 */
import type { ConnectCliToolDefinition } from './tool-call-helpers.js';
import { requiredString, optionalString, editedTexts, optionalBoolean, optionalArray, optionalNumber, query } from './tool-call-helpers.js';

export const adminAccountCliTools: ConnectCliToolDefinition[] = [
    {
        // → GET /v1/admin/owners/:name/limits
        name: 'aimeat_admin_account_limits',
        handler: ({ client }, input) => client.get(`/v1/admin/owners/${encodeURIComponent(requiredString(input, 'name'))}/limits`),
    },
    {
        // → PUT /v1/admin/owners/:name/limits
        name: 'aimeat_admin_account_limits_set',
        handler: ({ client }, input) => client.put(`/v1/admin/owners/${encodeURIComponent(requiredString(input, 'name'))}/limits`, { limits: input.limits }),
    },
    {
        // → GET /v1/admin/owners/:name/state
        name: 'aimeat_admin_account_state',
        handler: ({ client }, input) => client.get(`/v1/admin/owners/${encodeURIComponent(requiredString(input, 'name'))}/state`),
    },
    {
        // → PUT /v1/admin/owners/:name/read-only
        name: 'aimeat_admin_account_read_only',
        handler: ({ client }, input) => client.put(`/v1/admin/owners/${encodeURIComponent(requiredString(input, 'name'))}/read-only`, { on: input.on, ...editedTexts(input, ['reason']) }),
    },
    {
        // → GET /v1/admin/computers, GET, PUT and DELETE /v1/admin/owners/:name/computers/:ref, PUT …/:ref/key
        name: 'aimeat_admin_computers',
        handler: ({ client }, input) => {
            const action = optionalString(input, 'action') ?? 'list';
            if (action === 'list') {
                return client.get(`/v1/admin/computers${query({ name: optionalString(input, 'name'), limit: optionalNumber(input, 'limit'), cursor: optionalString(input, 'cursor') })}`);
            }
            const name = encodeURIComponent(requiredString(input, 'name'));
            const ref = encodeURIComponent(requiredString(input, 'ref'));
            if (action === 'get') return client.get(`/v1/admin/owners/${name}/computers/${ref}`);
            if (action === 'remove') return client.delete(`/v1/admin/owners/${name}/computers/${ref}`);
            const public_key = requiredString(input, 'public_key');
            if (action === 'replace_key') return client.put(`/v1/admin/owners/${name}/computers/${ref}/key`, { public_key });
            // A word this tool does not have never makes a computer.
            if (action !== 'add') throw new Error('INVALID_INPUT: action is list, get, add, replace_key or remove. Nothing was changed.');
            return client.put(`/v1/admin/owners/${name}/computers/${ref}`, { public_key, name: optionalString(input, 'computer_name'), notice: input.notice });
        },
    },
    {
        // → GET and POST /v1/admin/owners/:name/restore, POST /v1/admin/owners/:name/restore/compare
        name: 'aimeat_admin_account_restore',
        handler: ({ client }, input) => {
            const action = optionalString(input, 'action') ?? 'status';
            if (action === 'status') {
                return client.get(`/v1/admin/owners/${encodeURIComponent(requiredString(input, 'name'))}/restore${query({
                    state: optionalString(input, 'state'), kind: optionalString(input, 'kind'), offset: optionalNumber(input, 'offset'), limit: optionalNumber(input, 'limit'),
                })}`);
            }
            const backup = requiredString(input, 'backup');
            const password = optionalString(input, 'password');
            if (action === 'compare') return client.post(`/v1/admin/owners/${encodeURIComponent(requiredString(input, 'name'))}/restore/compare`, { backup, password });
            // A word this tool does not have never starts a restore.
            if (action !== 'restore') throw new Error('INVALID_INPUT: action is status, compare or restore. Nothing was changed.');
            const missing = optionalArray(input, 'missing_ids') ?? optionalString(input, 'missing');
            return client.post(`/v1/admin/owners/${encodeURIComponent(requiredString(input, 'name'))}/restore`, { backup, password, missing, replace: optionalArray(input, 'replace_ids') });
        },
    },
    {
        name: 'aimeat_admin_owner_disable',
        handler: ({ client }, input) => {
            const stop = optionalBoolean(input, 'stop_paid_contracts');
            const action = optionalString(input, 'action');
            const parts = optionalArray(input, 'parts');
            const reason = optionalString(input, 'reason');
            // Each path is written out where it is called: check:field-reach reads which route takes a field from it.
            if (action === 'profile') return client.get(`/v1/admin/ghii/${encodeURIComponent(requiredString(input, 'name'))}/profile`);
            if (action === 'clear_profile') return client.post(`/v1/admin/ghii/${encodeURIComponent(requiredString(input, 'name'))}/profile/clear`, { parts, reason });
            // An action this tool does not have, or profile parts without the action, never closes the account.
            if ((action !== undefined && action !== 'deactivate') || parts !== undefined || reason !== undefined) {
                throw new Error('INVALID_INPUT: action is deactivate, profile or clear_profile, and parts and reason belong to clear_profile. Nothing was changed.');
            }
            return client.post(`/v1/admin/owners/${encodeURIComponent(requiredString(input, 'name'))}/disable`, stop === undefined ? {} : { stop_paid_contracts: stop });
        },
    },
    {
        name: 'aimeat_admin_owner_enable',
        handler: ({ client }, input) => client.post(`/v1/admin/owners/${encodeURIComponent(requiredString(input, 'name'))}/enable`),
    },
    {
        name: 'aimeat_admin_owner_delete',
        handler: ({ client }, input) => client.delete(`/v1/admin/owners/${encodeURIComponent(requiredString(input, 'name'))}${query({ apps: optionalString(input, 'apps') })}`),
    },
    {
        name: 'aimeat_admin_totp_reset',
        handler: ({ client }, input) => client.delete(`/v1/admin/owners/${encodeURIComponent(requiredString(input, 'name'))}/totp`),
    },
];

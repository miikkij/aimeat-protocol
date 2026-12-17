/**
 * @file src/tool-dispatch/tool-call-defs-usage-watch.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The usage watch tools for the shell / local-call dispatch and the connector MCP, over
 *   the routes in routes/admin/usage-watch.ts. The routes decide who may act; this file only forwards.
 * @structure usageWatchCliTools[]
 * @usage import { usageWatchCliTools } from './tool-call-defs-usage-watch.js';
 * @version-history
 *   v1.0.0 -- 2026-12-17 -- Initial: aimeat_admin_usage_watch and aimeat_admin_usage_watch_decide.
 */
import type { ConnectCliToolDefinition, JsonObject } from './tool-call-helpers.js';
import { requiredString, optionalString, optionalNumber, query } from './tool-call-helpers.js';

export const usageWatchCliTools: ConnectCliToolDefinition[] = [
    {
        // → GET /v1/admin/usage-watch, /findings, /findings/:id or /timeline, by `view`
        name: 'aimeat_admin_usage_watch',
        handler: ({ client }, input) => {
            const view = optionalString(input, 'view') ?? 'overview';
            if (view === 'finding') return client.get(`/v1/admin/usage-watch/findings/${encodeURIComponent(requiredString(input, 'id'))}`);
            if (view === 'findings') {
                return client.get(`/v1/admin/usage-watch/findings${query({
                    status: optionalString(input, 'status'), class: optionalString(input, 'class'),
                    min_severity: optionalString(input, 'min_severity'), rule: optionalString(input, 'rule'),
                    kind: optionalNumber(input, 'kind'), actor: optionalString(input, 'actor'), source: optionalString(input, 'source'),
                    days: optionalNumber(input, 'days'), limit: optionalNumber(input, 'limit'),
                })}`);
            }
            if (view === 'timeline') {
                return client.get(`/v1/admin/usage-watch/timeline${query({
                    actor: optionalString(input, 'actor'), source: optionalString(input, 'source'), target: optionalString(input, 'target'),
                    act: optionalString(input, 'act'), from: optionalString(input, 'from'), to: optionalString(input, 'to'),
                    limit: optionalNumber(input, 'limit'),
                })}`);
            }
            return client.get('/v1/admin/usage-watch');
        },
    },
    {
        // → POST /v1/admin/usage-watch/findings/:id/decide, or POST /v1/admin/usage-watch/profile
        name: 'aimeat_admin_usage_watch_decide',
        handler: ({ client }, input) => {
            const decision = requiredString(input, 'decision');
            if (decision === 'demo_profile') return client.post('/v1/admin/usage-watch/profile', { profile: 'demo' });
            const body: JsonObject = { decision };
            const cls = optionalString(input, 'class'); if (cls !== undefined) body.class = cls;
            const note = optionalString(input, 'note'); if (note !== undefined) body.note = note;
            return client.post(`/v1/admin/usage-watch/findings/${encodeURIComponent(requiredString(input, 'id'))}/decide`, body);
        },
    },
];

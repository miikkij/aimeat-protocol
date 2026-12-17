/**
 * @file src/tool-dispatch/tool-call-defs-usage-watch.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The usage watch tools for the shell / local-call dispatch and the connector MCP, over
 *   the routes in routes/admin/usage-watch.ts. The routes decide who may act; this file only forwards.
 * @structure usageWatchCliTools[]
 * @usage import { usageWatchCliTools } from './tool-call-defs-usage-watch.js';
 * @version-history
 *   v1.1.0 -- 2026-12-17 -- aimeat_admin_usage_watch_steps and aimeat_usage_watch_mine (slice 5).
 *   v1.0.0 -- 2026-12-17 -- Initial: aimeat_admin_usage_watch and aimeat_admin_usage_watch_decide.
 */
import type { ConnectCliToolDefinition, JsonObject } from './tool-call-helpers.js';
import { requiredString, optionalString, optionalNumber, optionalBoolean, optionalRecord, query } from './tool-call-helpers.js';

export const usageWatchCliTools: ConnectCliToolDefinition[] = [
    {
        // → GET /v1/admin/usage-watch, /findings, /findings/:id or /timeline, by `view`
        name: 'aimeat_admin_usage_watch',
        handler: ({ client }, input) => {
            const view = optionalString(input, 'view') ?? 'overview';
            if (view === 'finding') return client.get(`/v1/admin/usage-watch/findings/${encodeURIComponent(requiredString(input, 'id'))}`);
            if (view === 'bundle') return client.get(`/v1/admin/usage-watch/findings/${encodeURIComponent(requiredString(input, 'id'))}/bundle`);
            if (view === 'rules') return client.get(`/v1/admin/usage-watch/rules${query({ format: optionalString(input, 'format') })}`);
            if (view === 'stix') return client.get(`/v1/admin/usage-watch/stix${query({ status: optionalString(input, 'status'), days: optionalNumber(input, 'days') })}`);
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
            if (decision === 'import_rule') {
                const body: JsonObject = { sigma: requiredString(input, 'sigma') };
                const save = optionalBoolean(input, 'save'); if (save !== undefined) body.save = save;
                return client.post('/v1/admin/usage-watch/rules/import', body);
            }
            const body: JsonObject = { decision };
            const cls = optionalString(input, 'class'); if (cls !== undefined) body.class = cls;
            const note = optionalString(input, 'note'); if (note !== undefined) body.note = note;
            return client.post(`/v1/admin/usage-watch/findings/${encodeURIComponent(requiredString(input, 'id'))}/decide`, body);
        },
    },
    {
        // → GET /v1/admin/usage-watch/steps, POST /v1/admin/usage-watch/steps, or POST .../steps/:id/decide
        name: 'aimeat_admin_usage_watch_steps',
        handler: ({ client }, input) => {
            const action = requiredString(input, 'action');
            if (action === 'list') return client.get(`/v1/admin/usage-watch/steps${query({ status: optionalString(input, 'status') })}`);
            if (action === 'take' || action === 'request') {
                const body: JsonObject = { kind: requiredString(input, 'kind'), target: optionalRecord(input, 'target') ?? {}, external: action === 'request' };
                const reason = optionalString(input, 'reason'); if (reason !== undefined) body.reason = reason;
                const hours = optionalNumber(input, 'hours'); if (hours !== undefined) body.hours = hours;
                const delay = optionalNumber(input, 'delay_ms'); if (delay !== undefined) body.delay_ms = delay;
                const defer = optionalNumber(input, 'defer_hours'); if (defer !== undefined) body.defer_hours = defer;
                const finding = optionalString(input, 'finding'); if (finding !== undefined) body.finding = finding;
                return client.post('/v1/admin/usage-watch/steps', body);
            }
            const body: JsonObject = { decision: action === 'answer' ? 'answer' : action };
            const defer = optionalNumber(input, 'defer_hours'); if (defer !== undefined) body.defer_hours = defer;
            const answer = optionalString(input, 'answer'); if (answer !== undefined) body.answer = answer;
            return client.post(`/v1/admin/usage-watch/steps/${encodeURIComponent(requiredString(input, 'id'))}/decide`, body);
        },
    },
    {
        // → GET /v1/usage-watch/mine, or POST /v1/usage-watch/mine/:id/review
        name: 'aimeat_usage_watch_mine',
        handler: ({ client }, input) => {
            const action = optionalString(input, 'action') ?? 'list';
            if (action === 'review') {
                return client.post(`/v1/usage-watch/mine/${encodeURIComponent(requiredString(input, 'id'))}/review`, { note: requiredString(input, 'note') });
            }
            return client.get('/v1/usage-watch/mine');
        },
    },
];

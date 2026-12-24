/**
 * @file src/tool-dispatch/tool-call-defs-work-dispute.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_work_dispute on the CLI dispatch (`/local/call/<tool>`) and so on the connector MCP: a thin
 *   proxy over the dispute routes under /v1/work/:tc, one REST call per action, so who may act, the
 *   refusals and the limits are the node's answer here too.
 * @structure workDisputeCliTools
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 43, F-db2aa86e9b).
 */
import type { ConnectCliToolDefinition, JsonObject } from './tool-call-helpers.js';
import { requiredString } from './tool-call-helpers.js';
import { checkWorkDisputeInput } from '../tool-catalog/definitions/work-dispute.js';

/** action → the last part of its route, and the fields its body takes. */
const ROUTES: Record<string, { path: string; body?: readonly string[] }> = {
    open: { path: 'dispute', body: ['reason'] },
    counter: { path: 'counter-dispute', body: ['reason'] },
    redeliver: { path: 'redeliver', body: ['output'] },
    accept_fault: { path: 'accept-fault' },
    offer_partial: { path: 'offer-partial', body: ['refund_morsels', 'message'] },
    accept_redelivery: { path: 'accept-redelivery' },
    accept_partial: { path: 'accept-partial', body: ['offer'] },
    reject_partial: { path: 'reject-partial', body: ['offer'] },
    withdraw: { path: 'withdraw-dispute' },
    escalate: { path: 'escalate' },
};

export const workDisputeCliTools: ConnectCliToolDefinition[] = [
    {
        // → GET /v1/work/{tc}/dispute, POST /v1/work/{tc}/dispute, /counter-dispute, /redeliver, /accept-fault,
        //   /offer-partial, /accept-redelivery, /accept-partial, /reject-partial, /withdraw-dispute, /escalate
        name: 'aimeat_work_dispute',
        handler: ({ client }, input) => {
            // The node MCP tool's own check: an unknown action, every missing field and every field the
            // action does not take, named at once.
            const checked = checkWorkDisputeInput(input);
            if (!checked.ok) return Promise.resolve({ ok: false as const, error: { code: 'INVALID_INPUT', message: checked.message } });
            const base = `/v1/work/${encodeURIComponent(requiredString(input, 'tracking_code'))}`;
            if (checked.action === 'read') return client.get(`${base}/dispute`);
            const route = ROUTES[checked.action]!;
            const body: JsonObject = Object.fromEntries((route.body ?? []).filter(k => input[k] !== undefined && input[k] !== null).map(k => [k, input[k]]));
            return client.post(`${base}/${route.path}`, body);
        },
    },
];

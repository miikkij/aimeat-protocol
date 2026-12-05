/**
 * @file src/tool-dispatch/tool-call-defs-finance.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The bookkeeping tools on the CLI dispatch (`aimeat connect call`, POST /local/call/<tool>)
 *   and the connector MCP: aimeat_finance_invoice and aimeat_finance_report. A thin proxy over
 *   /v1/finance/* (routes/finance.ts, routes/finance-ledger.ts): each action is one route, and the
 *   route runs the scope check, the body check, the buyer lookup and the lifecycle rules.
 * @structure financeCliTools — the two definitions
 * @usage import { financeCliTools } from './tool-call-defs-finance.js';   // tool-dispatch/index.ts
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #5, wish-peppol-verkkolasku-chatista).
 */
import type { ConnectCliToolDefinition, JsonObject } from './tool-call-helpers.js';
import { requiredString, optionalString, optionalNumber, optionalBoolean, query } from './tool-call-helpers.js';
import { FINANCE_INVOICE_ACTION_NAMES, FINANCE_REPORT_NAMES } from '../tool-catalog/definitions/finance.js';

const INVOICES = '/v1/finance/invoices';

/** The draft body POST and PATCH /v1/finance/invoices take: only the fields the caller sent. */
function draftBody(input: JsonObject): JsonObject {
    const body: JsonObject = {};
    for (const key of ['company_id', 'seller', 'buyer', 'buyer_name', 'lines', 'payment_terms_days', 'notes']) {
        if (input[key] !== undefined) body[key] = input[key];
    }
    return body;
}

/** The send body POST /v1/finance/invoices/:id/send takes. */
function sendBody(input: JsonObject): JsonObject {
    return {
        ...(input.delivery_method !== undefined ? { delivery_method: input.delivery_method } : {}),
        ...(input.reference_style !== undefined ? { reference_style: input.reference_style } : {}),
    };
}

export const financeCliTools: ConnectCliToolDefinition[] = [
    {
        // → the route of the action named (routes/finance.ts)
        name: 'aimeat_finance_invoice',
        handler: ({ client }, input) => {
            const action = requiredString(input, 'action');
            const one = () => `${INVOICES}/${encodeURIComponent(requiredString(input, 'id'))}`;
            const owner = optionalString(input, 'owner');
            switch (action) {
                case 'buyers': return client.get(`/v1/finance/buyers${query({ q: optionalString(input, 'q') })}`);
                case 'list': return client.get(`${INVOICES}${query({
                    view: 'summary', page: optionalNumber(input, 'page'), per_page: optionalNumber(input, 'per_page'),
                    status: optionalString(input, 'status'), type: optionalString(input, 'type'),
                    from: optionalString(input, 'from'), to: optionalString(input, 'to'),
                    company: optionalString(input, 'company_id'), owner,
                })}`);
                case 'get': return client.get(`${one()}${query({ owner })}`);
                case 'draft': {
                    // `send` rides along only when the caller asked to send in this call.
                    const body = draftBody(input);
                    if (optionalBoolean(input, 'send_now') === true) body.send = sendBody(input);
                    return client.post(INVOICES, body);
                }
                case 'update': return client.patch(one(), draftBody(input));
                case 'delete': return client.delete(one());
                case 'send': return client.post(`${one()}/send`, sendBody(input));
                case 'deliver': return client.post(`${one()}/deliver-finvoice`, {});
                case 'delivery_status': return client.post(`${one()}/refresh-delivery`, {});
                case 'mark_paid': {
                    const paidAt = optionalString(input, 'paid_at');
                    return client.post(`${one()}/mark-paid`, paidAt ? { paid_at: paidAt } : {});
                }
                case 'credit_note': return client.post(`${one()}/credit-note`, {});
                default: throw new Error(`action is one of ${FINANCE_INVOICE_ACTION_NAMES.join(', ')}.`);
            }
        },
    },
    {
        // → GET /v1/finance/vat-report, /pnl, /vouchers, /vouchers/:id or /vat-codes (routes/finance-ledger.ts)
        name: 'aimeat_finance_report',
        handler: ({ client }, input) => {
            const report = requiredString(input, 'report');
            const owner = optionalString(input, 'owner');
            const company = optionalString(input, 'company_id');
            const from = optionalString(input, 'from');
            const to = optionalString(input, 'to');
            switch (report) {
                case 'vat': return client.get(`/v1/finance/vat-report${query({ from, to, company, owner })}`);
                case 'pnl': return client.get(`/v1/finance/pnl${query({ from, to, company, owner })}`);
                case 'vouchers': return client.get(`/v1/finance/vouchers${query({
                    page: optionalNumber(input, 'page'), per_page: optionalNumber(input, 'per_page'),
                    from, to, company, owner,
                    direction: optionalString(input, 'direction'), source: optionalString(input, 'source'),
                })}`);
                case 'voucher': return client.get(`/v1/finance/vouchers/${encodeURIComponent(requiredString(input, 'id'))}${query({ owner })}`);
                case 'vat_codes': return client.get(`/v1/finance/vat-codes${query({ date: optionalString(input, 'date') })}`);
                default: throw new Error(`report is one of ${FINANCE_REPORT_NAMES.join(', ')}.`);
            }
        },
    },
];

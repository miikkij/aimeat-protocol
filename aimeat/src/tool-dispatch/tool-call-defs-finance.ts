/**
 * @file src/tool-dispatch/tool-call-defs-finance.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The bookkeeping tools on the CLI dispatch (`aimeat connect call`, POST /local/call/<tool>)
 *   and the connector MCP: aimeat_finance_invoice, aimeat_finance_report and aimeat_finance_voucher. A thin proxy over
 *   /v1/finance/* (routes/finance.ts, routes/finance-ledger.ts): each action is one route, and the
 *   route runs the scope check, the body check, the buyer lookup and the lifecycle rules.
 * @structure financeCliTools — the three definitions
 * @usage import { financeCliTools } from './tool-call-defs-finance.js';   // tool-dispatch/index.ts
 * @version-history
 *   v1.2.0 — 2026-12-23 — aimeat_finance_voucher over /v1/finance/vouchers.
 *   v1.2.0 — 2026-12-23 — send carries content_hash, deliver carries again (security review portion 44).
 *   v1.1.1 — 2026-12-23 — send_reminder carries text_hash (security review portion 43).
 *   v1.1.0 — 2026-12-05 — Quotes (kind "quote", action to_invoice) over /v1/finance/quotes, and payment
 *     reminders (reminders, remind, send_reminder) over /v1/finance/reminders (NextGen 2026-12 #10).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #5, wish-peppol-verkkolasku-chatista).
 */
import type { ConnectCliToolDefinition, JsonObject } from './tool-call-helpers.js';
import { inputError, requiredString, optionalString, optionalNumber, optionalBoolean, query } from './tool-call-helpers.js';
import { FINANCE_INVOICE_ACTION_NAMES, FINANCE_REPORT_NAMES, FINANCE_VOUCHER_ACTION_NAMES } from '../tool-catalog/definitions/finance.js';

/** The draft body POST and PATCH /v1/finance/invoices take: only the fields the caller sent. */
function draftBody(input: JsonObject): JsonObject {
    const body: JsonObject = {};
    for (const key of ['company_id', 'seller', 'buyer', 'buyer_name', 'lines', 'payment_terms_days', 'notes']) {
        if (input[key] !== undefined) body[key] = input[key];
    }
    return body;
}

/** The quote body POST and PATCH /v1/finance/quotes take: only the fields the caller sent. */
function quoteBody(input: JsonObject): JsonObject {
    const body: JsonObject = {};
    for (const key of ['company_id', 'seller', 'buyer', 'buyer_name', 'title', 'lines', 'valid_days', 'payment_terms_days', 'notes']) {
        if (input[key] !== undefined) body[key] = input[key];
    }
    return body;
}

/** The body POST /v1/finance/vouchers takes: only the fields the caller sent. A receipt unless the caller says manual. */
function voucherBody(input: JsonObject): JsonObject {
    const body: JsonObject = { source: optionalString(input, 'source') ?? 'receipt' };
    for (const key of ['date', 'description', 'direction', 'amount_minor', 'vat', 'counterparty', 'payment_method', 'company_id', 'attachments', 'dry_run']) {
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

/** The draft the person was shown, on a send of an invoice or a quote. */
const shownDraft = (input: JsonObject): JsonObject => (input.content_hash !== undefined ? { content_hash: input.content_hash } : {});

export const financeCliTools: ConnectCliToolDefinition[] = [
    {
        // → the route of the action named (routes/finance.ts)
        name: 'aimeat_finance_invoice',
        handler: ({ client }, input) => {
            const action = requiredString(input, 'action');
            // Each route's path is written out where it is called: check:field-reach reads the routes a
            // tool calls from these literals, and a path built by a helper is a route it cannot see.
            const id = () => encodeURIComponent(requiredString(input, 'id'));
            const owner = optionalString(input, 'owner');
            // Payment reminders: the id is the overdue invoice's.
            if (action === 'reminders') return client.get('/v1/finance/reminders');
            if (action === 'remind') {
                const subject = optionalString(input, 'subject');
                return client.put(`/v1/finance/reminders/${id()}`, { message: requiredString(input, 'message'), ...(subject ? { subject } : {}) });
            }
            if (action === 'send_reminder') {
                const textHash = optionalString(input, 'text_hash');
                return client.post(`/v1/finance/reminders/${id()}/send`, textHash ? { text_hash: textHash } : {});
            }
            if (action === 'to_invoice') return client.post(`/v1/finance/quotes/${id()}/invoice`, {});
            if (optionalString(input, 'kind') === 'quote') {
                switch (action) {
                    case 'list': return client.get(`/v1/finance/quotes${query({
                        page: optionalNumber(input, 'page'), per_page: optionalNumber(input, 'per_page'),
                        status: optionalString(input, 'status'), company: optionalString(input, 'company_id'),
                    })}`);
                    case 'get': return client.get(`/v1/finance/quotes/${id()}`);
                    case 'draft': return client.post('/v1/finance/quotes', quoteBody(input));
                    case 'update': return client.patch(`/v1/finance/quotes/${id()}`, quoteBody(input));
                    case 'delete': return client.delete(`/v1/finance/quotes/${id()}`);
                    case 'send': return client.post(`/v1/finance/quotes/${id()}/send`, shownDraft(input));
                    case 'deliver': return client.post(`/v1/finance/quotes/${id()}/mail`, {});
                    default: throw inputError(`With kind "quote", action is one of list, get, draft, update, delete, send, deliver, to_invoice.`);
                }
            }
            switch (action) {
                case 'buyers': return client.get(`/v1/finance/buyers${query({ q: optionalString(input, 'q') })}`);
                case 'list': return client.get(`/v1/finance/invoices${query({
                    view: 'summary', page: optionalNumber(input, 'page'), per_page: optionalNumber(input, 'per_page'),
                    status: optionalString(input, 'status'), type: optionalString(input, 'type'),
                    from: optionalString(input, 'from'), to: optionalString(input, 'to'),
                    company: optionalString(input, 'company_id'), owner,
                })}`);
                case 'get': return client.get(`/v1/finance/invoices/${id()}${query({ owner })}`);
                case 'draft': {
                    // `send` rides along only when the caller asked to send in this call.
                    const body = draftBody(input);
                    if (optionalBoolean(input, 'send_now') === true) body.send = sendBody(input);
                    return client.post('/v1/finance/invoices', body);
                }
                case 'update': return client.patch(`/v1/finance/invoices/${id()}`, draftBody(input));
                case 'delete': return client.delete(`/v1/finance/invoices/${id()}`);
                case 'send': return client.post(`/v1/finance/invoices/${id()}/send`, { ...sendBody(input), ...shownDraft(input) });
                case 'deliver': {
                    const again = optionalBoolean(input, 'again');
                    return client.post(`/v1/finance/invoices/${id()}/deliver-finvoice`, again !== undefined ? { again } : {});
                }
                case 'delivery_status': return client.post(`/v1/finance/invoices/${id()}/refresh-delivery`, {});
                case 'mark_paid': {
                    const paidAt = optionalString(input, 'paid_at');
                    return client.post(`/v1/finance/invoices/${id()}/mark-paid`, paidAt ? { paid_at: paidAt } : {});
                }
                case 'credit_note': return client.post(`/v1/finance/invoices/${id()}/credit-note`, {});
                default: throw inputError(`action is one of ${FINANCE_INVOICE_ACTION_NAMES.join(', ')}.`);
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
                default: throw inputError(`report is one of ${FINANCE_REPORT_NAMES.join(', ')}.`);
            }
        },
    },
    {
        // → POST /v1/finance/vouchers, /:id/attachments or /:id/reverse (routes/finance-ledger.ts)
        name: 'aimeat_finance_voucher',
        handler: ({ client }, input) => {
            const action = requiredString(input, 'action');
            switch (action) {
                case 'book': return client.post('/v1/finance/vouchers', voucherBody(input));
                case 'attach': return client.post(`/v1/finance/vouchers/${encodeURIComponent(requiredString(input, 'id'))}/attachments`, { keys: input.files });
                case 'reverse': return client.post(`/v1/finance/vouchers/${encodeURIComponent(requiredString(input, 'id'))}/reverse`, { reason: requiredString(input, 'reason') });
                default: throw inputError(`action is one of ${FINANCE_VOUCHER_ACTION_NAMES.join(', ')}.`);
            }
        },
    },
];

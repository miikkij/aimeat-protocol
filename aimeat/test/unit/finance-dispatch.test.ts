/**
 * @file test/unit/finance-dispatch.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What `aimeat_finance_invoice`, `aimeat_finance_report` and `aimeat_finance_voucher` put on the wire from the CLI
 *   dispatch, the interface a fleet daemon and the connector MCP call.
 *
 *   WHY IT IS ITS OWN FILE. cli-tool-param-forwarding.test.ts probes one parameter at a time with
 *   `action` held at one branch (draft) and `report` at one (vouchers), and most parameters of these
 *   tools belong to one action each. One probe run cannot exercise them all, so they are listed
 *   there as conditional and measured here, per action.
 * @usage cd aimeat && pnpm exec vitest run test/unit/finance-dispatch.test.ts
 * @version-history
 *   v1.2.0 — 2026-12-23 — aimeat_finance_voucher: what book, attach and reverse send.
 *   v1.3.0 — 2026-12-23 — send carries content_hash for an invoice and a quote, deliver carries again
 *     (security review portion 44).
 *   v1.2.0 — 2026-12-23 — send_reminder carries text_hash to the route (security review portion 43).
 *   v1.1.0 — 2026-12-06 — The quote's title and valid_days, and the reminder's message and subject, per
 *     action; the action table's run gives remind its required message.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #5).
 */
import { describe, it, expect } from 'vitest';
import { CONNECT_CLI_TOOLS } from '../../src/cli/connect/tool-call.js';
import type { JsonObject } from '../../src/tool-dispatch/tool-call-helpers.js';
import { FINANCE_INVOICE_ACTION_NAMES, FINANCE_INVOICE_ACTIONS, FINANCE_REPORT_NAMES, FINANCE_VOUCHER_ACTION_NAMES } from '../../src/tool-catalog/definitions/finance.js';
import { requiredScopeForAction } from '../../src/tool-catalog/action-scopes.js';

interface Sent { method: string; path: string; body?: unknown }

function run(name: string, input: JsonObject): Promise<Sent[]> {
    const sent: Sent[] = [];
    const ok = { ok: true, data: {} } as never;
    const push = (method: string, path: string, body?: unknown) => { sent.push({ method, path, body }); return Promise.resolve(ok); };
    const ctx = {
        client: {
            get: (p: string) => push('GET', p),
            post: (p: string, b?: unknown) => push('POST', p, b),
            put: (p: string, b?: unknown) => push('PUT', p, b),
            patch: (p: string, b?: unknown) => push('PATCH', p, b),
            delete: (p: string) => push('DELETE', p),
        },
        config: { agent: 'probe', owner: 'prober', node_url: 'http://node.test' },
        agentPath: 'probe',
    };
    const tool = CONNECT_CLI_TOOLS.find(t => t.name === name);
    if (!tool) throw new Error(`${name} is not in the CLI dispatch table`);
    return Promise.resolve(tool.handler(ctx as never, input)).then(() => sent);
}
const invoice = (input: JsonObject) => run('aimeat_finance_invoice', input);
const report = (input: JsonObject) => run('aimeat_finance_report', input);

const voucher = (input: JsonObject) => run('aimeat_finance_voucher', input);

const LINES = [{ description: 'Work', quantityMilli: 12000, unit: 'h', unitPriceMinor: 8500, vatCodeId: 'fi-std-2550' }];

describe('aimeat_finance_invoice reaches the node from /local/call', () => {
    it('buyers carries the name', async () => {
        expect(await invoice({ action: 'buyers', q: 'Virtanen' })).toEqual([{ method: 'GET', path: '/v1/finance/buyers?q=Virtanen' }]);
    });
    it('list asks for the summary view and carries every filter and the page', async () => {
        const [s] = await invoice({ action: 'list', status: 'sent', type: 'invoice', from: '2026-01-01', to: '2026-12-31', company_id: 'c1', owner: 'alice', page: 2, per_page: 20 });
        expect(s).toEqual({ method: 'GET', path: '/v1/finance/invoices?view=summary&page=2&per_page=20&status=sent&type=invoice&from=2026-01-01&to=2026-12-31&company=c1&owner=alice' });
    });
    it('get names the invoice, and the client an accountant reads', async () => {
        expect(await invoice({ action: 'get', id: 'inv 1', owner: 'alice' })).toEqual([{ method: 'GET', path: '/v1/finance/invoices/inv%201?owner=alice' }]);
    });
    it('draft posts only the fields sent, and no send without send_now', async () => {
        const [s] = await invoice({ action: 'draft', company_id: 'c1', buyer_name: 'Virtanen', lines: LINES, payment_terms_days: 30, notes: 'n', delivery_method: 'finvoice' });
        expect(s).toEqual({ method: 'POST', path: '/v1/finance/invoices', body: { company_id: 'c1', buyer_name: 'Virtanen', lines: LINES, payment_terms_days: 30, notes: 'n' } });
    });
    it('draft with send_now carries the delivery method and the reference style', async () => {
        const [s] = await invoice({ action: 'draft', seller: { name: 'Seller Oy' }, buyer: { name: 'Buyer Oy' }, lines: LINES, send_now: true, delivery_method: 'finvoice', reference_style: 'rf' });
        expect(s!.body).toEqual({ seller: { name: 'Seller Oy' }, buyer: { name: 'Buyer Oy' }, lines: LINES, send: { delivery_method: 'finvoice', reference_style: 'rf' } });
    });
    it('update patches only the fields sent', async () => {
        expect(await invoice({ action: 'update', id: 'inv1', notes: 'new' })).toEqual([{ method: 'PATCH', path: '/v1/finance/invoices/inv1', body: { notes: 'new' } }]);
    });
    it('send carries the delivery method and the reference style', async () => {
        expect(await invoice({ action: 'send', id: 'inv1', delivery_method: 'email', reference_style: 'rf' }))
            .toEqual([{ method: 'POST', path: '/v1/finance/invoices/inv1/send', body: { delivery_method: 'email', reference_style: 'rf' } }]);
    });
    it('mark_paid carries paid_at', async () => {
        expect(await invoice({ action: 'mark_paid', id: 'inv1', paid_at: '2026-12-05T10:00:00.000Z' }))
            .toEqual([{ method: 'POST', path: '/v1/finance/invoices/inv1/mark-paid', body: { paid_at: '2026-12-05T10:00:00.000Z' } }]);
    });
    it('delete, deliver, delivery_status and credit_note name the invoice on their own routes', async () => {
        expect(await invoice({ action: 'delete', id: 'inv1' })).toEqual([{ method: 'DELETE', path: '/v1/finance/invoices/inv1' }]);
        expect((await invoice({ action: 'deliver', id: 'inv1' }))[0]).toMatchObject({ method: 'POST', path: '/v1/finance/invoices/inv1/deliver-finvoice' });
        expect((await invoice({ action: 'delivery_status', id: 'inv1' }))[0]).toMatchObject({ method: 'POST', path: '/v1/finance/invoices/inv1/refresh-delivery' });
        expect((await invoice({ action: 'credit_note', id: 'inv1' }))[0]).toMatchObject({ method: 'POST', path: '/v1/finance/invoices/inv1/credit-note' });
    });
    it('a quote draft and update carry the title and valid_days, on the quote routes', async () => {
        expect(await invoice({ action: 'draft', kind: 'quote', buyer_name: 'Virtanen', title: 'Keittiöremontti', valid_days: 14, lines: LINES }))
            .toEqual([{ method: 'POST', path: '/v1/finance/quotes', body: { buyer_name: 'Virtanen', title: 'Keittiöremontti', lines: LINES, valid_days: 14 } }]);
        const [u] = await invoice({ action: 'update', kind: 'quote', id: 'q1', title: 'Kylpyhuone', valid_days: 30 });
        expect(u).toMatchObject({ method: 'PATCH', path: '/v1/finance/quotes/q1', body: { title: 'Kylpyhuone', valid_days: 30 } });
    });
    it('remind carries the message and the subject of the reminder', async () => {
        expect(await invoice({ action: 'remind', id: 'inv1', message: 'Lasku on erääntynyt.', subject: 'Maksumuistutus' }))
            .toEqual([{ method: 'PUT', path: '/v1/finance/reminders/inv1', body: { message: 'Lasku on erääntynyt.', subject: 'Maksumuistutus' } }]);
    });
    it('send_reminder carries the hash of the text the person read, and none when the caller names none', async () => {
        const text_hash = 'a'.repeat(64);
        expect(await invoice({ action: 'send_reminder', id: 'inv1', text_hash }))
            .toEqual([{ method: 'POST', path: '/v1/finance/reminders/inv1/send', body: { text_hash } }]);
        expect(await invoice({ action: 'send_reminder', id: 'inv1' }))
            .toEqual([{ method: 'POST', path: '/v1/finance/reminders/inv1/send', body: {} }]);
    });
    it('send carries the hash of the draft the person saw, for an invoice and for a quote', async () => {
        const content_hash = 'b'.repeat(64);
        expect(await invoice({ action: 'send', id: 'inv1', delivery_method: 'manual', content_hash }))
            .toEqual([{ method: 'POST', path: '/v1/finance/invoices/inv1/send', body: { delivery_method: 'manual', content_hash } }]);
        expect(await invoice({ action: 'send', kind: 'quote', id: 'q1', content_hash }))
            .toEqual([{ method: 'POST', path: '/v1/finance/quotes/q1/send', body: { content_hash } }]);
    });
    it('deliver carries again only when the caller gave it', async () => {
        expect(await invoice({ action: 'deliver', id: 'inv1', again: true }))
            .toEqual([{ method: 'POST', path: '/v1/finance/invoices/inv1/deliver-finvoice', body: { again: true } }]);
        expect(await invoice({ action: 'deliver', id: 'inv1' }))
            .toEqual([{ method: 'POST', path: '/v1/finance/invoices/inv1/deliver-finvoice', body: {} }]);
    });
    it('an action on one invoice without an id sends nothing', async () => {
        await expect(invoice({ action: 'send', delivery_method: 'manual' })).rejects.toThrow(/id/);
    });
    it('every action has a route here and a permission word in the action table', async () => {
        for (const action of FINANCE_INVOICE_ACTION_NAMES) {
            // `message` is what a reminder says; remind refuses without it.
            // At least ten characters, as the catalog schema asks of a reminder (checked by the dispatch since 2026-12-15).
            const sent = await invoice({ action, id: 'inv1', lines: LINES, ...(action === 'remind' ? { message: 'Muistutus laskusta' } : {}) });
            expect(sent.length, action).toBe(1);
            expect(requiredScopeForAction('aimeat_finance_invoice', action), action).toBe(FINANCE_INVOICE_ACTIONS[action]);
            // A read is a GET, except the delivery status, whose route is a POST that asks finance:read.
            if (FINANCE_INVOICE_ACTIONS[action] === 'finance:read' && action !== 'delivery_status') expect(sent[0]!.method, action).toBe('GET');
        }
    });
});

describe('aimeat_finance_voucher reaches the node from /local/call', () => {
    const receipt = {
        date: '2026-12-23', description: 'Paper', direction: 'expense', amount_minor: 1255, vat: [{ vatCodeId: 'fi-std-2550', grossMinor: 1255, vatMinor: 255 }],
        counterparty: 'Kauppa Oy', payment_method: 'card', company_id: 'c1', attachments: ['receipts/1.jpg'], dry_run: true,
    };
    it('book sends every field, and calls it a receipt unless told otherwise', async () => {
        expect(await voucher({ action: 'book', ...receipt })).toEqual([{ method: 'POST', path: '/v1/finance/vouchers', body: { source: 'receipt', ...receipt } }]);
        expect((await voucher({ action: 'book', ...receipt, source: 'manual' }))[0]!.body).toMatchObject({ source: 'manual' });
    });
    it('attach and reverse name the voucher in the path', async () => {
        expect(await voucher({ action: 'attach', id: 'v 1', files: ['a.pdf'] })).toEqual([{ method: 'POST', path: '/v1/finance/vouchers/v%201/attachments', body: { keys: ['a.pdf'] } }]);
        expect(await voucher({ action: 'reverse', id: 'v1', reason: 'wrong sum' })).toEqual([{ method: 'POST', path: '/v1/finance/vouchers/v1/reverse', body: { reason: 'wrong sum' } }]);
        await expect(voucher({ action: 'reverse', id: 'v1' })).rejects.toThrow(/reason/);
        await expect(voucher({ action: 'attach', files: ['a.pdf'] })).rejects.toThrow(/id/);
    });
    it('every action asks for finance:write', () => {
        for (const action of FINANCE_VOUCHER_ACTION_NAMES) expect(requiredScopeForAction('aimeat_finance_voucher', action) ?? 'finance:write', action).toBe('finance:write');
    });
});

describe('aimeat_finance_report reaches the node from /local/call', () => {
    it('vat and pnl carry the period, the company and the client', async () => {
        expect(await report({ report: 'vat', from: '2026-10', to: '2026-12', company_id: 'c1', owner: 'alice' }))
            .toEqual([{ method: 'GET', path: '/v1/finance/vat-report?from=2026-10&to=2026-12&company=c1&owner=alice' }]);
        expect(await report({ report: 'pnl', from: '2026-10' })).toEqual([{ method: 'GET', path: '/v1/finance/pnl?from=2026-10' }]);
    });
    it('vouchers carries the filters and the page', async () => {
        expect(await report({ report: 'vouchers', from: '2026-01-01', to: '2026-12-31', direction: 'income', source: 'invoice', page: 2, per_page: 20 }))
            .toEqual([{ method: 'GET', path: '/v1/finance/vouchers?page=2&per_page=20&from=2026-01-01&to=2026-12-31&direction=income&source=invoice' }]);
    });
    it('voucher names the voucher, vat_codes the date', async () => {
        expect(await report({ report: 'voucher', id: 'v 1' })).toEqual([{ method: 'GET', path: '/v1/finance/vouchers/v%201' }]);
        expect(await report({ report: 'vat_codes', date: '2026-01-01' })).toEqual([{ method: 'GET', path: '/v1/finance/vat-codes?date=2026-01-01' }]);
    });
    it('every report is a GET', async () => {
        for (const name of FINANCE_REPORT_NAMES) {
            const sent = await report({ report: name, id: 'v1', from: '2026-10' });
            expect(sent.map(s => s.method), name).toEqual(['GET']);
        }
    });
});

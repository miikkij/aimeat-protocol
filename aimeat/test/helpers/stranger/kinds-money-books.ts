/**
 * @file test/helpers/stranger/kinds-money-books.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The closed things of a person's books, asked by test/e2e-stranger-money.ts: a company, the
 *   books of an account, an invoice, a quote, a voucher, a fiscal year, a recipient of the person's mail and
 *   a counted link. Joined into moneyKinds by kinds-money.ts.
 * @structure SELLER · BUYER · LINES · companyOf · bookKinds
 * @usage import { bookKinds } from './kinds-money-books.js';
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3).
 */
import { randomUUID } from 'node:crypto';
import { pick, type Kind } from './kind.js';
import type { World } from './world.js';

const SELLER = {
    name: 'Testifirma Oy', businessId: '1234567-8', vatId: 'FI12345678', streetAddress: 'Testikatu 1', postalCode: '02100', city: 'Espoo',
    iban: 'FI2112345600000785', bic: 'NDEAFIHH',
};
const buyer = (w: World) => ({ name: `Buyer ${w.word}`, businessId: '7654321-1', email: 'buyer@example.com' });
const lines = (text: string) => [{ description: text, quantityMilli: 1500, unit: 'h', unitPriceMinor: 10_000, vatCodeId: 'fi-std-2550' }];
const voucher = (text: string) => ({
    date: '2026-10-05', description: text, direction: 'income', source: 'manual', amount_minor: 12_550,
    vat_breakdown: [{ vatCodeId: 'fi-std-2550', vatRateBp: 2550, netMinor: 10_000, vatMinor: 2550 }],
});
const year = (n: number) => ({ label: `Year ${n}`, start_date: `${n}-01-01`, end_date: `${n}-12-31` });

/** The character that takes a character's place in a made-up id: never itself, and a hex digit stays one. */
const swapped = (c: string): string => (/\d/.test(c) ? String(9 - Number(c))
    : /[fzFZ]/.test(c) ? String.fromCharCode(c.charCodeAt(0) - 5)
        : /[a-z]/i.test(c) ? String.fromCharCode(c.charCodeAt(0) + 1) : c);

/** An id of the same form that nobody has: a UUID is drawn again, any other id has its last eight characters swapped. */
export function madeUp(real: string): string {
    const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
    if (uuid.test(real)) return real.replace(uuid, randomUUID());
    const at = Math.max(real.search(/[-_]/) + 1, real.length - 8);
    return real.slice(0, at) + real.slice(at).split('').map(swapped).join('');
}

/** Alice's company, made once: its books hold what the other kinds make. */
export async function companyOf(w: World): Promise<string> {
    const has = w.memo.get('company');
    if (has) return has;
    const c = await w.post('/v1/companies', w.alice.token, {
        name: `Company ${w.word}`, business_id: '1234567-1', street_address: 'Testikatu 1', postal_code: '02100', city: 'Espoo', iban: 'FI2112345600000785', email: 'office@example.com',
    });
    w.memo.set('company', c.company.id);
    return c.company.id;
}

export const bookKinds: Kind[] = [
    {
        name: 'company',
        make: async (w) => { const real = await companyOf(w); return { real, made: madeUp(real) }; },
        under: (p, m) => (m === 'post' && ['/v1/finance/invoices', '/v1/finance/quotes', '/v1/finance/vouchers', '/v1/finance/fiscal-years'].includes(p))
            || (m === 'get' && ['/v1/finance/vouchers', '/v1/finance/pnl', '/v1/outbound/log', '/v1/outbound/sender'].includes(p)),
        params: () => ({}), query: (_w, id) => ({ company: id, company_id: id, from: '2026-01', to: '2026-12' }),
        fill: (w, id) => ({
            'POST /v1/finance/invoices': { body: { company_id: id, buyer: buyer(w), lines: lines('Work') } },
            'POST /v1/finance/quotes': { body: { company_id: id, buyer: buyer(w), title: 'A quote', lines: lines('Work'), valid_days: 14 } },
            'POST /v1/finance/vouchers': { body: { company_id: id, ...voucher('Sale') } },
            'POST /v1/finance/fiscal-years': { body: { company_id: id, ...year(2024) } },
        }),
        args: (_w, props, id, tool) => (/finance|docsign|outbound/.test(tool) ? pick(props, id, ['company_id', 'company']) : null),
        read: (_w, id) => `/v1/companies/${id}`,
    },
    {
        name: 'the books of an account',
        make: async (w) => {
            await companyOf(w);
            return { real: w.alice.name, made: `nosuch${w.S}` };
        },
        under: (p, m) => m === 'get' && p === '/v1/finance/pnl',
        params: () => ({}), query: (_w, id) => ({ owner: id, from: '2026-01', to: '2026-12' }), args: () => null,
        read: () => '/v1/finance/pnl?from=2026-01&to=2026-12',
    },
    {
        name: 'invoice',
        make: async (w) => {
            const draft = await w.post('/v1/finance/invoices', w.alice.token, { seller: SELLER, buyer: buyer(w), lines: lines(w.word), notes: w.word });
            const real: string = draft.invoice.id;
            await w.post(`/v1/finance/invoices/${real}/send`, w.alice.token, { delivery_method: 'manual' });
            return { real, made: madeUp(real) };
        },
        under: (p) => p.startsWith('/v1/finance/invoices/{id}') || p.startsWith('/v1/finance/reminders/{invoiceId}') || p === '/v1/outbound/send',
        params: (_w, id) => ({ id, invoiceId: id }),
        fill: (w, id) => ({
            'PUT /v1/finance/invoices/{id}': { body: { seller: SELLER, buyer: buyer(w), lines: lines('Changed') } },
            'PATCH /v1/finance/invoices/{id}': { body: { notes: 'Changed' } },
            'POST /v1/finance/invoices/{id}/send': { body: { delivery_method: 'manual' } },
            'PUT /v1/finance/reminders/{invoiceId}': { body: { message: 'Please pay the invoice.' } },
            'POST /v1/outbound/send': { body: { contact_id: w.memo.get('contact') ?? 'none', kind: 'invoice', invoice_id: id, subject: 'Invoice', body: 'Here it is' } },
        }),
        args: (_w, props, id, tool) => (/finance_(invoice|report)|outbound/.test(tool) ? pick(props, id, ['id', 'invoice_id']) : null),
        read: (_w, id) => `/v1/finance/invoices/${id}`,
    },
    {
        name: 'quote',
        make: async (w) => {
            const real: string = (await w.post('/v1/finance/quotes', w.alice.token, { company_id: await companyOf(w), buyer: buyer(w), title: w.word, lines: lines(w.word), valid_days: 14 })).quote.id;
            return { real, made: madeUp(real) };
        },
        under: (p) => p.startsWith('/v1/finance/quotes/{id}'), params: (_w, id) => ({ id }),
        fill: () => ({ 'PATCH /v1/finance/quotes/{id}': { body: { title: 'Another title' } } }),
        args: (_w, props, id, tool) => (/finance_(invoice|quote)/.test(tool) ? pick(props, id, ['quote_id', 'id']) : null),
        read: (_w, id) => `/v1/finance/quotes/${id}`,
    },
    {
        name: 'voucher',
        make: async (w) => {
            const real: string = (await w.post('/v1/finance/vouchers', w.alice.token, voucher(w.word))).voucher.id;
            return { real, made: madeUp(real) };
        },
        under: (p) => p.startsWith('/v1/finance/vouchers/{id}'), params: (_w, id) => ({ id }),
        fill: () => ({
            'POST /v1/finance/vouchers/{id}/reverse': { body: { reason: 'Booked twice' } },
            'POST /v1/finance/vouchers/{id}/attachments': { body: { keys: ['receipts/one.pdf'] } },
        }),
        args: (_w, props, id, tool) => (tool === 'aimeat_finance_voucher' ? { ...pick(props, id, ['id']), reason: 'Booked twice', files: ['receipts/one.pdf'] } : null),
        read: (_w, id) => `/v1/finance/vouchers/${id}`,
    },
    {
        name: 'fiscal year',
        make: async (w) => {
            const real: string = (await w.post('/v1/finance/fiscal-years', w.alice.token, { ...year(2025), label: w.word })).fiscal_year.id;
            await w.post('/v1/finance/vouchers', w.alice.token, { ...voucher(`In the year ${w.word}`), date: '2025-10-05' });
            return { real, made: madeUp(real) };
        },
        under: (p, m) => p.startsWith('/v1/finance/fiscal-years/{id}') || (m === 'get' && p === '/v1/finance/vouchers'),
        params: (_w, id) => ({ id }), query: (_w, id) => ({ fiscal_year_id: id }), args: () => null,
        read: () => '/v1/finance/fiscal-years',
    },
    {
        name: 'a recipient of the account\'s mail',
        make: async (w) => {
            const real: string = (await w.post('/v1/outbound/contacts', w.alice.token, { email: `buyer${w.S}@example.com`, name: `Buyer ${w.word}` })).contact.id;
            // One send that the opt-out holds back: the log of the recipient has a row, and nothing is mailed.
            const optOut = (on: boolean) => w.post(`/v1/outbound/contacts/${real}/opt-out`, w.alice.token, { opted_out: on });
            await optOut(true);
            await w.send('/v1/outbound/send', w.alice.token, { contact_id: real, kind: 'marketing', subject: w.word, body: w.word });
            await optOut(false);
            w.memo.set('contact', real);
            return { real, made: madeUp(real) };
        },
        under: (p, m) => p.startsWith('/v1/outbound/contacts/{id}') || p === '/v1/outbound/send' || (m === 'get' && p === '/v1/outbound/log'),
        params: (_w, id) => ({ id }), query: (_w, id) => ({ contact_id: id }),
        fill: (_w, id) => ({
            'POST /v1/outbound/contacts/{id}/opt-out': { body: { opted_out: true } },
            'POST /v1/outbound/send': { body: { contact_id: id, kind: 'transactional', subject: 'Hello', body: 'Hello' } },
        }),
        args: (_w, props, id, tool) => (tool.includes('outbound') ? pick(props, id, ['contact_id']) : null),
        read: () => '/v1/outbound/contacts',
    },
    {
        name: 'a counted link',
        make: async (w) => {
            await w.post('/v1/signals/streams', w.alice.token, { stream_id: `closed-${w.S}`, label: w.word, enabled: false });
            return { real: `closed-${w.S}`, made: `nosuch-${w.S}` };
        },
        under: (p) => p.startsWith('/v1/signals/streams/{streamId}') || p.startsWith('/v1/signals/{owner}/{streamId}'),
        params: (w, id) => ({ owner: w.alice.name, streamId: id }), args: () => null,
        read: () => '/v1/signals/streams',
        blind: [{
            what: /\/\{owner\}\/\{streamId\}\/(px\.svg|hit)$/,
            why: 'The image and the hit are asked by a reader of a mail or a page: an unknown stream and one that is off get the same answer, whoever asks.',
        }],
    },
];

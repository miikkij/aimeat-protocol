/**
 * @file test/e2e-refusals-commerce.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The refusals of the company and finance routes that no suite refused yet
 *   (check:denial-coverage, route-refusal-exemptions.json). For each route, the second principal its
 *   own check is about is refused, the rightful caller's same call answers 2xx in the same test, and a
 *   refused write leaves the stored state as it was.
 *
 *   The callers:
 *   - an agent of the owner that holds only memory:read: 403 SCOPE_DENIED on every route here, since
 *     each one asks company:read/write or finance:read/write;
 *   - another owner: a company, an invoice or a voucher of somebody else answers the 404 of a missing
 *     record (requireOwnCompany, requireOwnInvoice), and a read of somebody else's books by name
 *     (?owner=) answers 403 ACCOUNTANT_ACCESS_DENIED without an accountant grant.
 *   Why: an owner's company, sending identity, page and books are the owner's alone, and an agent
 *   reaches them only on the permission word its owner gave it.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-refusals-commerce
 * @version-history
 *   2026-12-15 — Rule 2b: alice reads back her own portfolio removal, credit note and fiscal year.
 *   v1.0.0 — 2026-12-15 — Initial
 */
import { BASE, assert, expectHiddenFromOther, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent } from './helpers/mcp-session.js';

const STAMP = Date.now().toString(36).slice(-6);

interface Who { name: string; token: string }

/** One request as `who`, with a JSON body when one is given. */
const call = (who: Who, method: string, path: string, body?: unknown) => json(path, {
    method,
    headers: { Authorization: `Bearer ${who.token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 300);
const codeOf = (r: { body: any }): string => String(r.body?.error?.code ?? r.body?.code ?? '');

let alice: Who = { name: '', token: '' };   // owns the company and the books
let bob: Who = { name: '', token: '' };     // another owner, with no grant from alice
let agent: Who = { name: '', token: '' };   // alice's agent, memory:read only

console.log('\n=== AIMEAT refusals: companies and finance ===\n');

await test('Setup: alice, her agent with memory:read only, and bob', async () => {
    const a = await registerOwner(BASE, `rcalice${STAMP}`);
    alice = { name: a.name, token: a.token };
    const b = await registerOwner(BASE, `rcbob${STAMP}`);
    bob = { name: b.name, token: b.token };
    const ag = await makeAgent(BASE, alice, ['memory:read']);
    agent = { name: ag.name, token: ag.token };
    assert(ag.scopes.length === 1 && ag.scopes[0] === 'memory:read', `the agent's scopes: ${short(ag.scopes)}`);
});

// ── Companies ────────────────────────────────────────────────────────────────

let companyId = '';
const PAGE = '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Alice Ltd</title></head><body><h1>Alice Ltd</h1></body></html>';

await test('Setup: alice registers a company', async () => {
    const r = await call(alice, 'POST', '/v1/companies', { name: `Alice Weaving ${STAMP}` });
    assert(r.status === 201, `company: ${r.status} ${short(r.body)}`);
    companyId = r.body.data.company.id;
});

await test('GET /v1/companies/available and /sendable: an agent without company:read is refused, alice reads both', async () => {
    const avail = await call(agent, 'GET', `/v1/companies/available?slug=free${STAMP}`);
    assert(avail.status === 403 && avail.body?.error?.code === 'SCOPE_DENIED', `agent available: ${avail.status} ${codeOf(avail)}`);
    const send = await call(agent, 'GET', '/v1/companies/sendable');
    assert(send.status === 403 && send.body?.error?.code === 'SCOPE_DENIED', `agent sendable: ${send.status} ${codeOf(send)}`);
    const ownAvail = await call(alice, 'GET', `/v1/companies/available?slug=free${STAMP}`);
    assert(ownAvail.status === 200 && ownAvail.body.data.available === true, `alice available: ${ownAvail.status} ${short(ownAvail.body)}`);
    const ownSend = await call(alice, 'GET', '/v1/companies/sendable');
    assert(ownSend.status === 200 && ownSend.body.data.companies.some((c: any) => c.id === companyId),
        `alice sendable: ${ownSend.status} ${short(ownSend.body)}`);
});

await test("GET /v1/companies/{id}/smtp, /portfolio and /front-page/check: bob gets 404, the agent 403, alice 200", async () => {
    const smtp = await call(agent, 'GET', `/v1/companies/${companyId}/smtp`);
    assert(smtp.status === 403 && smtp.body?.error?.code === 'SCOPE_DENIED', `agent smtp: ${smtp.status} ${codeOf(smtp)}`);
    const page = await call(agent, 'GET', `/v1/companies/${companyId}/portfolio`);
    assert(page.status === 403 && page.body?.error?.code === 'SCOPE_DENIED', `agent portfolio: ${page.status} ${codeOf(page)}`);
    const check = await call(agent, 'GET', `/v1/companies/${companyId}/front-page/check`);
    assert(check.status === 403 && check.body?.error?.code === 'SCOPE_DENIED', `agent check: ${check.status} ${codeOf(check)}`);

    expectHiddenFromOther(await call(bob, 'GET', `/v1/companies/${companyId}/smtp`), 'bob reads the smtp settings');
    expectHiddenFromOther(await call(bob, 'GET', `/v1/companies/${companyId}/portfolio`), 'bob reads the page');
    expectHiddenFromOther(await call(bob, 'GET', `/v1/companies/${companyId}/front-page/check`), 'bob checks the front page');

    const ownSmtp = await call(alice, 'GET', `/v1/companies/${companyId}/smtp`);
    assert(ownSmtp.status === 200, `alice smtp: ${ownSmtp.status} ${short(ownSmtp.body)}`);
    const ownPage = await call(alice, 'GET', `/v1/companies/${companyId}/portfolio`);
    assert(ownPage.status === 200 && ownPage.body.data.portfolio.published === false, `alice portfolio: ${ownPage.status} ${short(ownPage.body)}`);
    const ownCheck = await call(alice, 'GET', `/v1/companies/${companyId}/front-page/check`);
    assert(ownCheck.status === 200 && 'answers' in ownCheck.body.data, `alice check: ${ownCheck.status} ${short(ownCheck.body)}`);
});

await test('PUT /v1/companies/{id}: bob gets 404, the agent 403, the name stays; alice changes it', async () => {
    const before = (await call(alice, 'GET', `/v1/companies/${companyId}`)).body.data.company.name;
    const byAgent = await call(agent, 'PUT', `/v1/companies/${companyId}`, { name: 'Taken by agent' });
    assert(byAgent.status === 403 && byAgent.body?.error?.code === 'SCOPE_DENIED', `agent PUT: ${byAgent.status} ${codeOf(byAgent)}`);
    expectHiddenFromOther(await call(bob, 'PUT', `/v1/companies/${companyId}`, { name: 'Taken by bob' }), 'bob renames the company');
    const after = (await call(alice, 'GET', `/v1/companies/${companyId}`)).body.data.company.name;
    assert(after === before, `the refused writes changed the name: ${before} -> ${after}`);
    const own = await call(alice, 'PUT', `/v1/companies/${companyId}`, { name: `Alice Weaving Ltd ${STAMP}` });
    assert(own.status === 200 && own.body.data.company.name === `Alice Weaving Ltd ${STAMP}`, `alice PUT: ${own.status} ${short(own.body)}`);
});

await test('DELETE /v1/companies/{id}/smtp: bob gets 404, the agent 403, the settings stay; alice removes them', async () => {
    const put = await call(alice, 'PUT', `/v1/companies/${companyId}/smtp`, {
        host: '127.0.0.1', port: 1, secure: false, username: 'billing@alice.example', password: 'never-out',
        from_address: 'billing@alice.example', from_name: 'Alice Weaving',
    });
    assert(put.status === 200, `smtp setup: ${put.status} ${short(put.body)}`);
    const byAgent = await call(agent, 'DELETE', `/v1/companies/${companyId}/smtp`);
    assert(byAgent.status === 403 && byAgent.body?.error?.code === 'SCOPE_DENIED', `agent DELETE smtp: ${byAgent.status} ${codeOf(byAgent)}`);
    expectHiddenFromOther(await call(bob, 'DELETE', `/v1/companies/${companyId}/smtp`), 'bob removes the smtp settings');
    const kept = await call(alice, 'GET', `/v1/companies/${companyId}/smtp`);
    assert(kept.body.data.smtp?.host === '127.0.0.1', `the refused removals changed the settings: ${short(kept.body)}`);
    const own = await call(alice, 'DELETE', `/v1/companies/${companyId}/smtp`);
    assert(own.status === 200, `alice DELETE smtp: ${own.status} ${short(own.body)}`);
    const gone = await call(alice, 'GET', `/v1/companies/${companyId}/smtp`);
    assert(gone.body.data.smtp === null, `the settings must be gone: ${short(gone.body)}`);
});

await test('DELETE /v1/companies/{id}/portfolio: bob gets 404, the agent 403, the page stays; alice removes it', async () => {
    const put = await call(alice, 'PUT', `/v1/companies/${companyId}/portfolio`, { html: PAGE });
    assert(put.status === 200, `page setup: ${put.status} ${short(put.body)}`);
    const byAgent = await call(agent, 'DELETE', `/v1/companies/${companyId}/portfolio`);
    assert(byAgent.status === 403 && byAgent.body?.error?.code === 'SCOPE_DENIED', `agent DELETE portfolio: ${byAgent.status} ${codeOf(byAgent)}`);
    expectHiddenFromOther(await call(bob, 'DELETE', `/v1/companies/${companyId}/portfolio`), 'bob removes the page');
    const kept = await call(alice, 'GET', `/v1/companies/${companyId}/portfolio`);
    assert(kept.body.data.portfolio.published === true, `the refused removals took the page: ${short(kept.body)}`);
    const own = await call(alice, 'DELETE', `/v1/companies/${companyId}/portfolio`);
    assert(own.status === 200 && own.body.data.company.frontPage.kind === 'none', `alice DELETE portfolio: ${own.status} ${short(own.body)}`);
    const gone = await call(alice, 'GET', `/v1/companies/${companyId}/portfolio`);
    assert(gone.body.data?.portfolio?.published !== true, `alice's removal did not take the page: ${short(gone.body)}`);
});

// ── Finance ──────────────────────────────────────────────────────────────────

function draftBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        seller: {
            name: 'Alice Weaving Ltd', businessId: '1234567-8', vatId: 'FI12345678',
            streetAddress: 'Test Street 1', postalCode: '02100', city: 'Espoo',
            iban: 'FI2112345600000785', bic: 'NDEAFIHH',
        },
        buyer: { name: 'Carol Buyer Ltd', businessId: '7654321-1', email: 'carol@example.com' },
        lines: [{ description: 'Consulting', quantityMilli: 1000, unit: 'h', unitPriceMinor: 10000, vatCodeId: 'fi-std-2550' }],
        ...overrides,
    };
}
const today = (): string => new Date().toISOString().slice(0, 10);

let sentId = '';      // a sent invoice of alice
let voucherId = '';   // a manual voucher of alice

await test('Setup: alice sends one invoice', async () => {
    const draft = await call(alice, 'POST', '/v1/finance/invoices', draftBody());
    assert(draft.status === 201, `draft: ${draft.status} ${short(draft.body)}`);
    sentId = draft.body.data.invoice.id;
    const sent = await call(alice, 'POST', `/v1/finance/invoices/${sentId}/send`, { delivery_method: 'manual' });
    assert(sent.status === 200 && sent.body.data.invoice.status === 'sent', `send: ${sent.status} ${short(sent.body)}`);
});

await test('POST /v1/finance/vouchers: the agent is refused and nothing is booked; alice books one', async () => {
    const voucher = { date: today(), description: 'Office supplies', direction: 'expense', source: 'receipt', amount_minor: 1250, counterparty: 'Shop Ltd' };
    const count = async () => (await call(alice, 'GET', '/v1/finance/vouchers')).body.data.total as number;
    const before = await count();
    const byAgent = await call(agent, 'POST', '/v1/finance/vouchers', voucher);
    assert(byAgent.status === 403 && byAgent.body?.error?.code === 'SCOPE_DENIED', `agent POST vouchers: ${byAgent.status} ${codeOf(byAgent)}`);
    assert(await count() === before, 'the refused booking wrote a voucher');
    const own = await call(alice, 'POST', '/v1/finance/vouchers', voucher);
    assert(own.status === 201, `alice POST vouchers: ${own.status} ${short(own.body)}`);
    voucherId = own.body.data.voucher.id;
});

await test("GET /v1/finance/vouchers/{id}: bob by name gets 403, bob without it 404, the agent 403, alice 200", async () => {
    const named = await call(bob, 'GET', `/v1/finance/vouchers/${voucherId}?owner=${alice.name}`);
    assert(named.status === 403 && named.body?.error?.code === 'ACCOUNTANT_ACCESS_DENIED', `bob ?owner: ${named.status} ${codeOf(named)}`);
    expectHiddenFromOther(await call(bob, 'GET', `/v1/finance/vouchers/${voucherId}`), 'bob reads the voucher');
    const byAgent = await call(agent, 'GET', `/v1/finance/vouchers/${voucherId}`);
    assert(byAgent.status === 403 && byAgent.body?.error?.code === 'SCOPE_DENIED', `agent voucher: ${byAgent.status} ${codeOf(byAgent)}`);
    const own = await call(alice, 'GET', `/v1/finance/vouchers/${voucherId}`);
    assert(own.status === 200 && own.body.data.voucher.id === voucherId, `alice voucher: ${own.status} ${short(own.body)}`);
});

await test('GET /v1/finance/invoices/{id}/finvoice.xml and /pdf: bob by name gets 403, bob 404, the agent 403, alice 200', async () => {
    const xmlNamed = await call(bob, 'GET', `/v1/finance/invoices/${sentId}/finvoice.xml?owner=${alice.name}`);
    assert(xmlNamed.status === 403 && xmlNamed.body?.error?.code === 'ACCOUNTANT_ACCESS_DENIED', `bob xml ?owner: ${xmlNamed.status} ${codeOf(xmlNamed)}`);
    const pdfNamed = await call(bob, 'GET', `/v1/finance/invoices/${sentId}/pdf?owner=${alice.name}`);
    assert(pdfNamed.status === 403 && pdfNamed.body?.error?.code === 'ACCOUNTANT_ACCESS_DENIED', `bob pdf ?owner: ${pdfNamed.status} ${codeOf(pdfNamed)}`);
    expectHiddenFromOther(await call(bob, 'GET', `/v1/finance/invoices/${sentId}/finvoice.xml`), 'bob reads the Finvoice XML');
    expectHiddenFromOther(await call(bob, 'GET', `/v1/finance/invoices/${sentId}/pdf`), 'bob reads the PDF');
    const xmlAgent = await call(agent, 'GET', `/v1/finance/invoices/${sentId}/finvoice.xml`);
    assert(xmlAgent.status === 403 && xmlAgent.body?.error?.code === 'SCOPE_DENIED', `agent xml: ${xmlAgent.status} ${codeOf(xmlAgent)}`);
    const pdfAgent = await call(agent, 'GET', `/v1/finance/invoices/${sentId}/pdf`);
    assert(pdfAgent.status === 403 && pdfAgent.body?.error?.code === 'SCOPE_DENIED', `agent pdf: ${pdfAgent.status} ${codeOf(pdfAgent)}`);
    const xml = await fetch(`${BASE}/v1/finance/invoices/${sentId}/finvoice.xml`, { headers: { Authorization: `Bearer ${alice.token}` } });
    assert(xml.status === 200 && (await xml.text()).includes('<Finvoice'), `alice xml: ${xml.status}`);
    const pdf = await fetch(`${BASE}/v1/finance/invoices/${sentId}/pdf`, { headers: { Authorization: `Bearer ${alice.token}` } });
    assert(pdf.status === 200 && (pdf.headers.get('content-type') ?? '').includes('application/pdf'), `alice pdf: ${pdf.status}`);
    await pdf.arrayBuffer();
});

await test('GET /v1/finance/export/invoices.csv and /finvoice.zip: bob by name gets 403, the agent 403, alice 200', async () => {
    const csvNamed = await call(bob, 'GET', `/v1/finance/export/invoices.csv?owner=${alice.name}`);
    assert(csvNamed.status === 403 && csvNamed.body?.error?.code === 'ACCOUNTANT_ACCESS_DENIED', `bob csv ?owner: ${csvNamed.status} ${codeOf(csvNamed)}`);
    const zipNamed = await call(bob, 'GET', `/v1/finance/export/finvoice.zip?owner=${alice.name}`);
    assert(zipNamed.status === 403 && zipNamed.body?.error?.code === 'ACCOUNTANT_ACCESS_DENIED', `bob zip ?owner: ${zipNamed.status} ${codeOf(zipNamed)}`);
    const csvAgent = await call(agent, 'GET', '/v1/finance/export/invoices.csv');
    assert(csvAgent.status === 403 && csvAgent.body?.error?.code === 'SCOPE_DENIED', `agent csv: ${csvAgent.status} ${codeOf(csvAgent)}`);
    const zipAgent = await call(agent, 'GET', '/v1/finance/export/finvoice.zip');
    assert(zipAgent.status === 403 && zipAgent.body?.error?.code === 'SCOPE_DENIED', `agent zip: ${zipAgent.status} ${codeOf(zipAgent)}`);
    const csv = await fetch(`${BASE}/v1/finance/export/invoices.csv`, { headers: { Authorization: `Bearer ${alice.token}` } });
    assert(csv.status === 200 && (csv.headers.get('content-type') ?? '').includes('text/csv'), `alice csv: ${csv.status}`);
    await csv.text();
    const zip = await fetch(`${BASE}/v1/finance/export/finvoice.zip`, { headers: { Authorization: `Bearer ${alice.token}` } });
    assert(zip.status === 200 && (zip.headers.get('content-type') ?? '').includes('application/zip'), `alice zip: ${zip.status}`);
    await zip.arrayBuffer();
});

await test('GET /v1/finance/vat-codes: the agent is refused, alice reads the registry', async () => {
    const byAgent = await call(agent, 'GET', '/v1/finance/vat-codes');
    assert(byAgent.status === 403 && byAgent.body?.error?.code === 'SCOPE_DENIED', `agent vat-codes: ${byAgent.status} ${codeOf(byAgent)}`);
    const own = await call(alice, 'GET', '/v1/finance/vat-codes');
    assert(own.status === 200 && Array.isArray(own.body.data.vat_codes) && own.body.data.vat_codes.length > 0, `alice vat-codes: ${own.status} ${short(own.body)}`);
});

await test('PUT /v1/finance/invoices/{id}: bob gets 404, the agent 403, the draft keeps its total; alice edits it', async () => {
    const draft = await call(alice, 'POST', '/v1/finance/invoices', draftBody());
    assert(draft.status === 201, `draft: ${draft.status}`);
    const id = draft.body.data.invoice.id as string;
    const changed = draftBody({ lines: [{ description: 'Consulting', quantityMilli: 3000, unit: 'h', unitPriceMinor: 10000, vatCodeId: 'fi-std-2550' }] });
    const byAgent = await call(agent, 'PUT', `/v1/finance/invoices/${id}`, changed);
    assert(byAgent.status === 403 && byAgent.body?.error?.code === 'SCOPE_DENIED', `agent PUT invoice: ${byAgent.status} ${codeOf(byAgent)}`);
    expectHiddenFromOther(await call(bob, 'PUT', `/v1/finance/invoices/${id}`, changed), 'bob edits the draft');
    const kept = await call(alice, 'GET', `/v1/finance/invoices/${id}`);
    assert(kept.body.data.invoice.totalNetMinor === 10000, `the refused edits changed the draft: ${kept.body.data.invoice.totalNetMinor}`);
    const own = await call(alice, 'PUT', `/v1/finance/invoices/${id}`, changed);
    assert(own.status === 200 && own.body.data.invoice.totalNetMinor === 30000, `alice PUT invoice: ${own.status} ${short(own.body)}`);
});

await test('DELETE /v1/finance/invoices/{id}: bob gets 404, the agent 403, the draft stays; alice deletes it', async () => {
    const draft = await call(alice, 'POST', '/v1/finance/invoices', draftBody());
    const id = draft.body.data.invoice.id as string;
    const byAgent = await call(agent, 'DELETE', `/v1/finance/invoices/${id}`);
    assert(byAgent.status === 403 && byAgent.body?.error?.code === 'SCOPE_DENIED', `agent DELETE invoice: ${byAgent.status} ${codeOf(byAgent)}`);
    expectHiddenFromOther(await call(bob, 'DELETE', `/v1/finance/invoices/${id}`), 'bob deletes the draft');
    const kept = await call(alice, 'GET', `/v1/finance/invoices/${id}`);
    assert(kept.status === 200 && kept.body.data.invoice.status === 'draft', `the refused deletes removed the draft: ${kept.status}`);
    const own = await call(alice, 'DELETE', `/v1/finance/invoices/${id}`);
    assert(own.status === 200, `alice DELETE invoice: ${own.status} ${short(own.body)}`);
    const gone = await call(alice, 'GET', `/v1/finance/invoices/${id}`);
    assert(gone.status === 404, `the draft must be gone: ${gone.status}`);
});

await test('POST /v1/finance/invoices/{id}/send: bob gets 404, the agent 403, the draft stays a draft; alice sends it', async () => {
    const draft = await call(alice, 'POST', '/v1/finance/invoices', draftBody());
    const id = draft.body.data.invoice.id as string;
    const byAgent = await call(agent, 'POST', `/v1/finance/invoices/${id}/send`, { delivery_method: 'manual' });
    assert(byAgent.status === 403 && byAgent.body?.error?.code === 'SCOPE_DENIED', `agent send: ${byAgent.status} ${codeOf(byAgent)}`);
    expectHiddenFromOther(await call(bob, 'POST', `/v1/finance/invoices/${id}/send`, { delivery_method: 'manual' }), 'bob sends the draft');
    const kept = await call(alice, 'GET', `/v1/finance/invoices/${id}`);
    assert(kept.body.data.invoice.status === 'draft' && kept.body.data.invoice.invoiceNumber === null, `the refused sends changed the draft: ${short(kept.body.data.invoice)}`);
    const own = await call(alice, 'POST', `/v1/finance/invoices/${id}/send`, { delivery_method: 'manual' });
    assert(own.status === 200 && own.body.data.invoice.status === 'sent', `alice send: ${own.status} ${short(own.body)}`);
});

await test('POST /v1/finance/invoices/{id}/mark-paid: bob gets 404, the agent 403, the invoice stays sent; alice marks it paid', async () => {
    const byAgent = await call(agent, 'POST', `/v1/finance/invoices/${sentId}/mark-paid`, {});
    assert(byAgent.status === 403 && byAgent.body?.error?.code === 'SCOPE_DENIED', `agent mark-paid: ${byAgent.status} ${codeOf(byAgent)}`);
    expectHiddenFromOther(await call(bob, 'POST', `/v1/finance/invoices/${sentId}/mark-paid`, {}), 'bob marks the invoice paid');
    const kept = await call(alice, 'GET', `/v1/finance/invoices/${sentId}`);
    assert(kept.body.data.invoice.status === 'sent', `the refused calls changed the status: ${kept.body.data.invoice.status}`);
    const own = await call(alice, 'POST', `/v1/finance/invoices/${sentId}/mark-paid`, {});
    assert(own.status === 200 && own.body.data.invoice.status === 'paid', `alice mark-paid: ${own.status} ${short(own.body)}`);
});

await test('POST /v1/finance/invoices/{id}/credit-note: bob gets 404, the agent 403, no note is made; alice makes one', async () => {
    const count = async () => (await call(alice, 'GET', '/v1/finance/invoices')).body.data.total as number;
    const before = await count();
    const byAgent = await call(agent, 'POST', `/v1/finance/invoices/${sentId}/credit-note`, {});
    assert(byAgent.status === 403 && byAgent.body?.error?.code === 'SCOPE_DENIED', `agent credit-note: ${byAgent.status} ${codeOf(byAgent)}`);
    expectHiddenFromOther(await call(bob, 'POST', `/v1/finance/invoices/${sentId}/credit-note`, {}), 'bob credits the invoice');
    assert(await count() === before, 'a refused call made a credit note');
    const own = await call(alice, 'POST', `/v1/finance/invoices/${sentId}/credit-note`, {});
    assert(own.status === 201 && own.body.data.invoice.type === 'credit_note', `alice credit-note: ${own.status} ${short(own.body)}`);
    const note = await call(alice, 'GET', `/v1/finance/invoices/${own.body.data.invoice.id}`);
    assert(note.status === 200 && note.body.data.invoice.type === 'credit_note' && await count() === before + 1, `alice reads her credit note: ${note.status} ${short(note.body)}`);
});

await test('POST /v1/finance/invoices/{id}/deliver-finvoice and /refresh-delivery: bob gets 404, the agent 403', async () => {
    const deliverAgent = await call(agent, 'POST', `/v1/finance/invoices/${sentId}/deliver-finvoice`, {});
    assert(deliverAgent.status === 403 && deliverAgent.body?.error?.code === 'SCOPE_DENIED', `agent deliver: ${deliverAgent.status} ${codeOf(deliverAgent)}`);
    const refreshAgent = await call(agent, 'POST', `/v1/finance/invoices/${sentId}/refresh-delivery`, {});
    assert(refreshAgent.status === 403 && refreshAgent.body?.error?.code === 'SCOPE_DENIED', `agent refresh: ${refreshAgent.status} ${codeOf(refreshAgent)}`);
    expectHiddenFromOther(await call(bob, 'POST', `/v1/finance/invoices/${sentId}/deliver-finvoice`, {}), 'bob delivers the invoice');
    expectHiddenFromOther(await call(bob, 'POST', `/v1/finance/invoices/${sentId}/refresh-delivery`, {}), 'bob refreshes the delivery');
    // A 2xx needs an invoice the e-invoice operator took, which needs the buyer's e-invoice address
    // (e2e-einvoice-operator covers that path): alice's own calls reach the handler and answer what
    // is missing, not a refusal.
    const deliverOwn = await call(alice, 'POST', `/v1/finance/invoices/${sentId}/deliver-finvoice`, {});
    assert(deliverOwn.status === 422 && codeOf(deliverOwn) === 'MISSING_EINVOICE_ADDRESS', `alice deliver: ${deliverOwn.status} ${codeOf(deliverOwn)}`);
    const refreshOwn = await call(alice, 'POST', `/v1/finance/invoices/${sentId}/refresh-delivery`, {});
    assert(refreshOwn.status === 409 && codeOf(refreshOwn) === 'NOT_SUBMITTED', `alice refresh: ${refreshOwn.status} ${codeOf(refreshOwn)}`);
});

await test('POST /v1/finance/vouchers/{id}/reverse and /attachments: bob gets 404, the agent 403, the voucher is unchanged; alice does both', async () => {
    const revAgent = await call(agent, 'POST', `/v1/finance/vouchers/${voucherId}/reverse`, { reason: 'wrong amount' });
    assert(revAgent.status === 403 && revAgent.body?.error?.code === 'SCOPE_DENIED', `agent reverse: ${revAgent.status} ${codeOf(revAgent)}`);
    const attAgent = await call(agent, 'POST', `/v1/finance/vouchers/${voucherId}/attachments`, { keys: ['receipts/agent.jpg'] });
    assert(attAgent.status === 403 && attAgent.body?.error?.code === 'SCOPE_DENIED', `agent attachments: ${attAgent.status} ${codeOf(attAgent)}`);
    expectHiddenFromOther(await call(bob, 'POST', `/v1/finance/vouchers/${voucherId}/reverse`, { reason: 'wrong amount' }), 'bob reverses the voucher');
    expectHiddenFromOther(await call(bob, 'POST', `/v1/finance/vouchers/${voucherId}/attachments`, { keys: ['receipts/bob.jpg'] }), 'bob attaches to the voucher');
    const reversals = await call(alice, 'GET', '/v1/finance/vouchers');
    assert(!reversals.body.data.vouchers.some((v: any) => v.reversesVoucherId === voucherId), 'a refused call booked a reversal');
    const kept = await call(alice, 'GET', `/v1/finance/vouchers/${voucherId}`);
    assert((kept.body.data.voucher.attachments ?? []).length === 0, `a refused call attached evidence: ${short(kept.body.data.voucher.attachments)}`);
    const att = await call(alice, 'POST', `/v1/finance/vouchers/${voucherId}/attachments`, { keys: ['receipts/alice.jpg'] });
    assert(att.status === 200 && att.body.data.voucher.attachments.includes('receipts/alice.jpg'), `alice attachments: ${att.status} ${short(att.body)}`);
    const rev = await call(alice, 'POST', `/v1/finance/vouchers/${voucherId}/reverse`, { reason: 'wrong amount' });
    assert(rev.status === 201 && rev.body.data.voucher.reversesVoucherId === voucherId, `alice reverse: ${rev.status} ${short(rev.body)}`);
});

await test('POST /v1/finance/fiscal-years: the agent is refused and no year is made; alice makes one', async () => {
    const year = { label: `FY2031-${STAMP}`, start_date: '2031-01-01', end_date: '2031-12-31' };
    const count = async () => ((await call(alice, 'GET', '/v1/finance/fiscal-years')).body.data.fiscal_years as unknown[]).length;
    const before = await count();
    const byAgent = await call(agent, 'POST', '/v1/finance/fiscal-years', year);
    assert(byAgent.status === 403 && byAgent.body?.error?.code === 'SCOPE_DENIED', `agent fiscal-years: ${byAgent.status} ${codeOf(byAgent)}`);
    assert(await count() === before, 'the refused call made a fiscal year');
    const own = await call(alice, 'POST', '/v1/finance/fiscal-years', year);
    assert(own.status === 201 && own.body.data.fiscal_year.label === year.label, `alice fiscal-years: ${own.status} ${short(own.body)}`);
    const years = (await call(alice, 'GET', '/v1/finance/fiscal-years')).body.data.fiscal_years as Array<{ label?: string }>;
    assert(years.length === before + 1 && years.some((y) => y.label === year.label), `alice reads her fiscal year: ${short(years)}`);
});

finish();

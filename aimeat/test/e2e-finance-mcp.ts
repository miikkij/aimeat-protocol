/**
 * @file test/e2e-finance-mcp.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Bookkeeping from chat, end to end over the node MCP endpoint: aimeat_finance_invoice and
 *   aimeat_finance_report (mcp/finance.ts), called the way a person's AI calls them, by an agent that
 *   holds exactly the permissions the case names.
 *
 *   The path a person takes: "invoice Virtanen for 12 hours". The buyer is found by name from an
 *   earlier invoice, the draft comes back with its totals, the send goes through the e-invoice
 *   operator (the in-process mock on this node), and the payment books the income voucher the VAT
 *   report and the profit and loss then show.
 *
 *   The refusals: a buyer with no e-invoice address (the invoice stays a draft, so the address can
 *   still be added), a sent invoice that will not change, an ambiguous and an unknown buyer name,
 *   another owner's invoice (answers as an absent one), an agent without finance:write, and an agent
 *   without finance:read. The finance permission does not open the address book: a buyer who is only
 *   a contact is found with contacts:read and not without it.
 * @version-history
 *   2026-12-23 — 20b: a company outside the VAT register, set over MCP: a line with a rate is refused, and the
 *     sent invoice's PDF and Finvoice carry no VAT.
 *   2026-12-15 — Rule 2b: the stored invoice is read back after each send and company move, the
 *     list count after each refused draft, and the company after a refused and a cleared Peppol id.
 *   v1.1.1 — 2026-12-06 — Test 8: the P&L income is the invoice's net, the source was broken (it
 *     counted the VAT as income).
 *   v1.1.0 — 2026-12-06 — 22: the owner chooses to approve each send (send_waits_for_owner): an
 *     agent's send then waits, an agent cannot switch the wait off, and off again it goes out at once.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #5, wish-peppol-verkkolasku-chatista).
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-finance-mcp
import { BASE, assert, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, toolNames, type McpSession } from './helpers/mcp-session.js';
import { readPdfBounded, DEFAULT_PDF_READ_LIMITS } from '../src/services/file-text/pdf-bounded.js';

type Body = Record<string, any>;
const stamp = Date.now().toString(36).slice(-6);
const MONTH = new Date().toISOString().slice(0, 7);

const rest = (path: string, token: string, opts: { body?: unknown; method?: string } = {}) => json<Body>(path, {
  method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
});

/** The seller every draft here is sent as: a company block, so no company record is needed. */
const SELLER = {
  name: 'Alice Remontti Oy', businessId: '1234567-1', vatId: 'FI12345671',
  streetAddress: 'Testikatu 1', postalCode: '02100', city: 'Espoo', iban: 'FI2112345600000785', bic: 'NDEAFIHH',
};
const HOURS = (n: number) => ({ description: 'Asennustyö', quantityMilli: n * 1000, unit: 'h', unitPriceMinor: 8500, vatCodeId: 'fi-std-2550' });

console.log('\n=== AIMEAT bookkeeping from chat E2E ===\n');

let alice = { name: '', token: '', ghii: '' };
let bob = { name: '', token: '', ghii: '' };
let full: McpSession, readOnly: McpSession, noFinance: McpSession, withContacts: McpSession, bobSession: McpSession;
/** The REST tokens of two of alice's agents: one that only reads the books, one with no finance permission. */
let readOnlyToken = '', noFinanceToken = '';
let virtanenFirst = '';
let invoiceId = '';

await test('Setup: alice with four agents, bob with one', async () => {
  alice = await registerOwner(BASE, `alice${stamp}`);
  bob = await registerOwner(BASE, `bob${stamp}`);
  full = await openSession(BASE, (await makeAgent(BASE, alice, ['finance:read', 'finance:write'])).token, 'finance-full');
  readOnlyToken = (await makeAgent(BASE, alice, ['finance:read'])).token;
  noFinanceToken = (await makeAgent(BASE, alice, ['memory:read'])).token;
  readOnly = await openSession(BASE, readOnlyToken, 'finance-read');
  noFinance = await openSession(BASE, noFinanceToken, 'finance-none');
  withContacts = await openSession(BASE, (await makeAgent(BASE, alice, ['finance:read', 'finance:write', 'contacts:read'])).token, 'finance-contacts');
  bobSession = await openSession(BASE, (await makeAgent(BASE, bob, ['finance:read', 'finance:write'])).token, 'finance-bob');
  assert(alice.ghii !== bob.ghii && [full, readOnly, noFinance, withContacts, bobSession].every(s => typeof s.sessionId === 'string'), 'two owners and five sessions');
});

console.log('\nThe tools are offered by permission');

await test('1. an agent with finance:read and finance:write is offered both tools', async () => {
  const names = await toolNames(full);
  assert(names.includes('aimeat_finance_invoice') && names.includes('aimeat_finance_report'), `missing: ${names.filter(n => n.includes('finance')).join(',')}`);
});

await test('2. an agent without a finance permission is refused both, with SCOPE_DENIED', async () => {
  const inv = await callTool(noFinance, 'aimeat_finance_invoice', { action: 'list' });
  assert(inv.isError && inv.text.startsWith('SCOPE_DENIED'), `invoice list: ${inv.text.slice(0, 200)}`);
  const rep = await callTool(noFinance, 'aimeat_finance_report', { report: 'vouchers' });
  assert(rep.isError && rep.text.startsWith('SCOPE_DENIED'), `report: ${rep.text.slice(0, 200)}`);
});

console.log('\nAn invoice from draft to paid');

await test('3. the VAT codes an invoice line names are readable', async () => {
  const r = await callTool(readOnly, 'aimeat_finance_report', { report: 'vat_codes' });
  assert(!r.isError, r.text.slice(0, 200));
  assert((r.data.vat_codes as Body[]).some(c => c.id === 'fi-std-2550'), `no fi-std-2550 in ${JSON.stringify(r.data.vat_codes).slice(0, 200)}`);
});

await test('4. a draft answers the invoice with its totals and says which delivery would work', async () => {
  const r = await callTool(full, 'aimeat_finance_invoice', {
    action: 'draft', seller: SELLER,
    buyer: { name: 'Virtanen Rakennus Oy', businessId: '7654321-9', email: 'laskut@virtanen.example', einvoiceAddress: '003776543219', einvoiceOperator: '003721291126' },
    lines: [HOURS(3)],
  });
  assert(!r.isError, r.text.slice(0, 300));
  const inv = r.data.invoice;
  assert(inv.status === 'draft' && inv.invoiceNumber === null, `status ${inv.status}, number ${inv.invoiceNumber}`);
  assert(inv.totalNetMinor === 25500 && inv.totalVatMinor === 6503 && inv.totalGrossMinor === 32003, `totals ${inv.totalNetMinor}/${inv.totalVatMinor}/${inv.totalGrossMinor}`);
  assert(r.data.delivery.finvoice.ready === true && r.data.delivery.email.ready === true, `delivery ${JSON.stringify(r.data.delivery)}`);
  assert(r.data.sent === undefined, 'a draft without send_now must not report a send');
  virtanenFirst = inv.id;
});

await test('5. send as an e-invoice: the number is claimed and the mock operator takes it', async () => {
  const r = await callTool(full, 'aimeat_finance_invoice', { action: 'send', id: virtanenFirst, delivery_method: 'finvoice' });
  assert(!r.isError, r.text.slice(0, 300));
  const inv = r.data.invoice;
  assert(inv.status === 'sent' && /^\d{4}-\d+$/.test(inv.invoiceNumber), `status ${inv.status}, number ${inv.invoiceNumber}`);
  assert(inv.operatorMessageId && inv.deliveryStatus === 'pending', `operator ${inv.operatorMessageId}, ${inv.deliveryStatus}`);
  const st = await callTool(full, 'aimeat_finance_invoice', { action: 'delivery_status', id: virtanenFirst });
  assert(!st.isError && st.data.invoice.deliveryStatus === 'delivered', `delivery ${st.text.slice(0, 200)}`);
});

await test('6. "invoice Virtanen for 12 hours": the buyer is found by name from the earlier invoice', async () => {
  const found = await callTool(full, 'aimeat_finance_invoice', { action: 'buyers', q: 'virtanen' });
  assert(!found.isError, found.text.slice(0, 200));
  assert(found.data.buyers.length === 1 && found.data.buyers[0].source === 'invoice' && found.data.buyers[0].has_einvoice_address === true,
    `buyers ${JSON.stringify(found.data.buyers).slice(0, 300)}`);
  assert(found.data.searched.contacts === false, 'finance:read alone must not read the contacts');

  const r = await callTool(full, 'aimeat_finance_invoice', { action: 'draft', seller: SELLER, buyer_name: 'Virtanen', lines: [HOURS(12)] });
  assert(!r.isError, r.text.slice(0, 300));
  const inv = r.data.invoice;
  assert(r.data.buyer_from === 'invoice' && inv.buyer.name === 'Virtanen Rakennus Oy' && inv.buyer.einvoiceAddress === '003776543219',
    `buyer ${JSON.stringify(inv.buyer)} from ${r.data.buyer_from}`);
  assert(inv.totalNetMinor === 102000 && inv.status === 'draft', `net ${inv.totalNetMinor}, status ${inv.status}`);
  invoiceId = inv.id;
});

await test('7. update changes only the field sent, and the totals follow', async () => {
  const r = await callTool(full, 'aimeat_finance_invoice', { action: 'update', id: invoiceId, lines: [HOURS(13)] });
  assert(!r.isError, r.text.slice(0, 300));
  assert(r.data.invoice.totalNetMinor === 110500, `net ${r.data.invoice.totalNetMinor}`);
  assert(r.data.invoice.buyer.einvoiceAddress === '003776543219' && r.data.invoice.seller.iban === SELLER.iban, 'the buyer and the seller must stay');
});

await test('8. send, then the payment books the income voucher the reports show', async () => {
  const sent = await callTool(full, 'aimeat_finance_invoice', { action: 'send', id: invoiceId, delivery_method: 'finvoice' });
  assert(!sent.isError && sent.data.invoice.status === 'sent', sent.text.slice(0, 300));
  const paid = await callTool(full, 'aimeat_finance_invoice', { action: 'mark_paid', id: invoiceId });
  assert(!paid.isError && paid.data.invoice.status === 'paid' && paid.data.invoice.paidAt, paid.text.slice(0, 300));

  const vouchers = await callTool(readOnly, 'aimeat_finance_report', { report: 'vouchers', source: 'invoice' });
  assert(!vouchers.isError, vouchers.text.slice(0, 200));
  const booked = (vouchers.data.vouchers as Body[]).find(v => v.invoiceId === invoiceId);
  assert(booked && booked.direction === 'income' && booked.amountMinor === paid.data.invoice.totalGrossMinor, `voucher ${JSON.stringify(booked)}`);
  const one = await callTool(readOnly, 'aimeat_finance_report', { report: 'voucher', id: booked.id });
  assert(!one.isError && one.data.voucher.id === booked.id, one.text.slice(0, 200));

  const vat = await callTool(readOnly, 'aimeat_finance_report', { report: 'vat', from: MONTH });
  assert(!vat.isError && vat.data.report.totalSalesVatMinor === paid.data.invoice.totalVatMinor, `vat ${vat.text.slice(0, 300)}`);
  const pnl = await callTool(readOnly, 'aimeat_finance_report', { report: 'pnl', from: MONTH });
  // The P&L counts income without VAT; the voucher above keeps the gross money that moved.
  assert(!pnl.isError && pnl.data.report.totalIncomeMinor === paid.data.invoice.totalNetMinor, `pnl ${pnl.text.slice(0, 300)}`);
});

await test('9. the list answers one line per invoice, and get the whole invoice', async () => {
  const list = await callTool(readOnly, 'aimeat_finance_invoice', { action: 'list' });
  assert(!list.isError && list.data.total === 2, list.text.slice(0, 300));
  const row = (list.data.invoices as Body[]).find(i => i.id === invoiceId);
  assert(row && row.status === 'paid' && row.buyerName === 'Virtanen Rakennus Oy' && row.lines === undefined, `row ${JSON.stringify(row)}`);
  const unpaid = await callTool(readOnly, 'aimeat_finance_invoice', { action: 'list', status: 'sent' });
  assert(unpaid.data.total === 1 && unpaid.data.invoices[0].id === virtanenFirst, `sent filter ${unpaid.text.slice(0, 200)}`);
  const get = await callTool(readOnly, 'aimeat_finance_invoice', { action: 'get', id: invoiceId });
  assert(!get.isError && get.data.invoice.lines.length === 1 && get.data.delivery, get.text.slice(0, 200));
});

console.log('\nWhat is refused');

await test('10. a buyer with no e-invoice address: the draft says so, and the send is refused while it is still a draft', async () => {
  const draft = await callTool(full, 'aimeat_finance_invoice', {
    action: 'draft', seller: SELLER, buyer: { name: 'Carol Paperilasku Tmi', email: 'carol@paperi.example' }, lines: [HOURS(1)],
  });
  assert(!draft.isError, draft.text.slice(0, 300));
  const d = draft.data.delivery;
  assert(d.finvoice.ready === false && d.finvoice.code === 'MISSING_EINVOICE_ADDRESS' && /no e-invoice address/.test(d.finvoice.reason), `delivery ${JSON.stringify(d)}`);
  assert(d.email.ready === true, 'email must be offered');
  const id = draft.data.invoice.id;

  const sent = await callTool(full, 'aimeat_finance_invoice', { action: 'send', id, delivery_method: 'finvoice' });
  assert(sent.isError && sent.text.startsWith('MISSING_EINVOICE_ADDRESS'), `send: ${sent.text.slice(0, 200)}`);
  const after = await callTool(full, 'aimeat_finance_invoice', { action: 'get', id });
  assert(after.data.invoice.status === 'draft' && after.data.invoice.invoiceNumber === null, `the refused invoice is ${after.data.invoice.status}`);

  // The address is added to the draft, as a Peppol id, and the same send then goes out.
  const fixed = await callTool(full, 'aimeat_finance_invoice', { action: 'update', id, buyer: { name: 'Carol Paperilasku Tmi', email: 'carol@paperi.example', peppolId: '0216:003734782098' } });
  assert(!fixed.isError && fixed.data.delivery.finvoice.ready === true, fixed.text.slice(0, 300));
  const again = await callTool(full, 'aimeat_finance_invoice', { action: 'send', id, delivery_method: 'finvoice' });
  assert(!again.isError && again.data.invoice.status === 'sent' && again.data.invoice.operatorMessageId, again.text.slice(0, 300));
  const stored = await callTool(readOnly, 'aimeat_finance_invoice', { action: 'get', id });
  assert(stored.data.invoice.status === 'sent' && stored.data.invoice.buyer.peppolId === '0216:003734782098', `stored: ${stored.text.slice(0, 300)}`);
});

await test('11. a malformed Peppol id is refused before anything is stored', async () => {
  const count = async () => (await callTool(readOnly, 'aimeat_finance_invoice', { action: 'list' })).data.total as number;
  const before = await count();
  const r = await callTool(full, 'aimeat_finance_invoice', {
    action: 'draft', seller: SELLER, buyer: { name: 'Carol Paperilasku Tmi', peppolId: '0216:12345' }, lines: [HOURS(1)],
  });
  assert(r.isError && r.text.startsWith('INVALID_PEPPOL_ID'), r.text.slice(0, 200));
  assert(await count() === before, 'a refused draft stored an invoice');
});

await test('12. a sent invoice refuses a change and a delete; the correction is a credit note', async () => {
  const upd = await callTool(full, 'aimeat_finance_invoice', { action: 'update', id: virtanenFirst, notes: 'changed after sending' });
  assert(upd.isError && upd.text.startsWith('NOT_DRAFT'), `update: ${upd.text.slice(0, 200)}`);
  const del = await callTool(full, 'aimeat_finance_invoice', { action: 'delete', id: virtanenFirst });
  assert(del.isError && del.text.startsWith('NOT_DRAFT'), `delete: ${del.text.slice(0, 200)}`);
  const unchanged = await callTool(full, 'aimeat_finance_invoice', { action: 'get', id: virtanenFirst });
  assert(unchanged.data.invoice.notes === null && unchanged.data.invoice.status === 'sent', 'the sent invoice changed');

  const credit = await callTool(full, 'aimeat_finance_invoice', { action: 'credit_note', id: virtanenFirst });
  assert(!credit.isError && credit.data.invoice.type === 'credit_note' && credit.data.invoice.status === 'draft', credit.text.slice(0, 300));
  const sent = await callTool(full, 'aimeat_finance_invoice', { action: 'send', id: credit.data.invoice.id, delivery_method: 'manual' });
  assert(!sent.isError && typeof sent.data.next === 'string', sent.text.slice(0, 300));
  const original = await callTool(full, 'aimeat_finance_invoice', { action: 'get', id: virtanenFirst });
  assert(original.data.invoice.status === 'credited', `the original is ${original.data.invoice.status}`);
});

await test('13. an unknown buyer name and an ambiguous one are refused with what to do', async () => {
  const count = async () => (await callTool(readOnly, 'aimeat_finance_invoice', { action: 'list' })).data.total as number;
  const before = await count();
  const none = await callTool(full, 'aimeat_finance_invoice', { action: 'draft', seller: SELLER, buyer_name: 'Nobodyhere', lines: [HOURS(1)] });
  assert(none.isError && none.text.startsWith('BUYER_NOT_FOUND'), none.text.slice(0, 200));
  assert(await count() === before, 'a refused draft for an unknown buyer stored an invoice');
  const second = await callTool(full, 'aimeat_finance_invoice', {
    action: 'draft', seller: SELLER, buyer: { name: 'Virtanen Sähkö Oy', businessId: '2345678-0' }, lines: [HOURS(1)],
  });
  assert(!second.isError, second.text.slice(0, 200));
  const many = await callTool(full, 'aimeat_finance_invoice', { action: 'draft', seller: SELLER, buyer_name: 'Virtanen', lines: [HOURS(1)] });
  assert(many.isError && many.text.startsWith('BUYER_AMBIGUOUS') && many.text.includes('Virtanen Sähkö Oy') && many.text.includes('Virtanen Rakennus Oy'), many.text.slice(0, 300));
  assert(await count() === before + 1, 'a refused ambiguous draft stored an invoice');
  // The exact name of one of them is not ambiguous.
  const exact = await callTool(full, 'aimeat_finance_invoice', { action: 'draft', seller: SELLER, buyer_name: 'virtanen sähkö oy', lines: [HOURS(1)] });
  assert(!exact.isError && exact.data.invoice.buyer.businessId === '2345678-0', exact.text.slice(0, 300));
  const stored = await callTool(readOnly, 'aimeat_finance_invoice', { action: 'get', id: exact.data.invoice.id });
  assert(stored.data.invoice.buyer.businessId === '2345678-0' && stored.data.invoice.status === 'draft', `stored: ${stored.text.slice(0, 300)}`);
});

await test('14. send_now sends in the same call only when asked, and a draft that cannot go as an e-invoice is not stored', async () => {
  const before = (await callTool(readOnly, 'aimeat_finance_invoice', { action: 'list' })).data.total as number;
  const refused = await callTool(full, 'aimeat_finance_invoice', {
    action: 'draft', seller: SELLER, buyer: { name: 'Carol Toinen Tmi' }, lines: [HOURS(1)], send_now: true, delivery_method: 'finvoice',
  });
  assert(refused.isError && refused.text.startsWith('MISSING_EINVOICE_ADDRESS'), refused.text.slice(0, 200));
  const after = (await callTool(readOnly, 'aimeat_finance_invoice', { action: 'list' })).data.total as number;
  assert(after === before, `a refused send_now stored an invoice: ${before} -> ${after}`);

  const sent = await callTool(full, 'aimeat_finance_invoice', {
    action: 'draft', seller: SELLER, buyer_name: 'Virtanen Rakennus Oy', lines: [HOURS(2)], send_now: true, delivery_method: 'finvoice',
  });
  assert(!sent.isError && sent.data.sent === true && sent.data.invoice.status === 'sent' && sent.data.invoice.operatorMessageId, sent.text.slice(0, 300));
  const stored = await callTool(readOnly, 'aimeat_finance_invoice', { action: 'get', id: sent.data.invoice.id });
  assert(stored.data.invoice.status === 'sent' && stored.data.invoice.invoiceNumber === sent.data.invoice.invoiceNumber, `stored: ${stored.text.slice(0, 300)}`);
});

console.log('\nWho may');

await test('15. an agent with finance:read reads, and every write is refused with SCOPE_DENIED', async () => {
  for (const args of [
    { action: 'draft', seller: SELLER, buyer: { name: 'Carol Kolmas Tmi' }, lines: [HOURS(1)] },
    { action: 'update', id: virtanenFirst, notes: 'x' },
    { action: 'send', id: virtanenFirst, delivery_method: 'manual' },
    { action: 'mark_paid', id: virtanenFirst },
    { action: 'credit_note', id: invoiceId },
    { action: 'delete', id: virtanenFirst },
    { action: 'deliver', id: virtanenFirst },
  ]) {
    const r = await callTool(readOnly, 'aimeat_finance_invoice', args);
    assert(r.isError && r.text.startsWith('SCOPE_DENIED'), `${args.action}: ${r.text.slice(0, 160)}`);
  }
  const paid = await callTool(readOnly, 'aimeat_finance_invoice', { action: 'get', id: invoiceId });
  assert(paid.data.invoice.status === 'paid', 'a refused write changed the invoice');
});

await test('16. another owner is refused every invoice and voucher, as if it did not exist', async () => {
  for (const args of [
    { action: 'get', id: invoiceId }, { action: 'update', id: invoiceId, notes: 'x' }, { action: 'send', id: invoiceId, delivery_method: 'manual' },
    { action: 'mark_paid', id: virtanenFirst }, { action: 'credit_note', id: invoiceId }, { action: 'delete', id: invoiceId },
    { action: 'deliver', id: invoiceId }, { action: 'delivery_status', id: invoiceId },
  ]) {
    const r = await callTool(bobSession, 'aimeat_finance_invoice', args);
    assert(r.isError && r.text.startsWith('NOT_FOUND'), `${args.action}: ${r.text.slice(0, 160)}`);
  }
  const absent = await callTool(bobSession, 'aimeat_finance_invoice', { action: 'get', id: '00000000-0000-4000-8000-000000000000' });
  const theirs = await callTool(bobSession, 'aimeat_finance_invoice', { action: 'get', id: invoiceId });
  assert(absent.text === theirs.text, `absent and not-yours differ: "${absent.text.slice(0, 120)}" / "${theirs.text.slice(0, 120)}"`);
  const list = await callTool(bobSession, 'aimeat_finance_invoice', { action: 'list' });
  assert(list.data.total === 0, `bob lists ${list.data.total} invoices`);
  const buyers = await callTool(bobSession, 'aimeat_finance_invoice', { action: 'buyers', q: 'virtanen' });
  assert(buyers.data.buyers.length === 0, `bob finds alice's buyers: ${JSON.stringify(buyers.data.buyers).slice(0, 200)}`);
  const vouchers = await callTool(bobSession, 'aimeat_finance_report', { report: 'vouchers' });
  assert(vouchers.data.total === 0, `bob lists ${vouchers.data.total} vouchers`);
  // Without the accountant grant, naming alice as the client is refused.
  const asClient = await callTool(bobSession, 'aimeat_finance_invoice', { action: 'list', owner: alice.name });
  assert(asClient.isError && asClient.text.startsWith('ACCOUNTANT_ACCESS_DENIED'), asClient.text.slice(0, 200));
});

await test('17. the accountant grant opens the reads, and no write', async () => {
  const grant = await rest('/v1/finance/accountants', alice.token, { body: { accountant: bob.name } });
  assert(grant.status === 201, `grant ${grant.status} ${JSON.stringify(grant.body).slice(0, 200)}`);
  const list = await callTool(bobSession, 'aimeat_finance_invoice', { action: 'list', owner: alice.name });
  assert(!list.isError && list.data.total > 0, list.text.slice(0, 200));
  const vat = await callTool(bobSession, 'aimeat_finance_report', { report: 'vat', from: MONTH, owner: alice.name });
  assert(!vat.isError && vat.data.report.totalSalesVatMinor > 0, vat.text.slice(0, 200));
  const write = await callTool(bobSession, 'aimeat_finance_invoice', { action: 'mark_paid', id: virtanenFirst });
  assert(write.isError && write.text.startsWith('NOT_FOUND'), `an accountant's write: ${write.text.slice(0, 160)}`);
});

await test('18. a buyer who is only a contact is found with contacts:read, and not without it', async () => {
  const add = await rest('/v1/contacts', alice.token, { body: { name: 'Dave Asiakas', email: 'dave@asiakas.example' } });
  assert(add.status === 201, `contact ${add.status} ${JSON.stringify(add.body).slice(0, 200)}`);
  const without = await callTool(full, 'aimeat_finance_invoice', { action: 'buyers', q: 'dave' });
  assert(without.data.buyers.length === 0 && without.data.searched.contacts === false, `without contacts:read: ${without.text.slice(0, 200)}`);
  const withIt = await callTool(withContacts, 'aimeat_finance_invoice', { action: 'buyers', q: 'dave' });
  assert(withIt.data.buyers.length === 1 && withIt.data.buyers[0].source === 'contact' && withIt.data.buyers[0].has_einvoice_address === false,
    `with contacts:read: ${withIt.text.slice(0, 300)}`);
  const draft = await callTool(withContacts, 'aimeat_finance_invoice', { action: 'draft', seller: SELLER, buyer_name: 'Dave Asiakas', lines: [HOURS(1)] });
  assert(!draft.isError && draft.data.buyer_from === 'contact' && draft.data.invoice.buyer.email === 'dave@asiakas.example', draft.text.slice(0, 300));
  assert(draft.data.delivery.finvoice.ready === false && draft.data.delivery.email.ready === true, `delivery ${JSON.stringify(draft.data.delivery)}`);
});

await test('19. the REST route answers the same buyer lookup the tool does', async () => {
  const r = await rest('/v1/finance/buyers?q=virtanen%20rakennus', alice.token);
  assert(r.status === 200 && r.body.data.buyers.length === 1 && r.body.data.buyers[0].party.einvoiceAddress === '003776543219', `${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  const other = await rest('/v1/finance/buyers?q=virtanen', bob.token);
  assert(other.status === 200 && other.body.data.buyers.length === 0, `bob over REST: ${JSON.stringify(other.body).slice(0, 200)}`);
});

await test('20. a company keeps its Peppol id and its invoices carry it; a malformed one is refused', async () => {
  const s = await openSession(BASE, (await makeAgent(BASE, alice, ['finance:read', 'finance:write', 'company:read', 'company:write'])).token, 'finance-company');
  const name = `Alice Peppol ${stamp}`;
  const bad = await callTool(s, 'aimeat_company_create', { name, peppol_id: '0216:003712345678' });
  assert(bad.isError && bad.text.startsWith('INVALID_PEPPOL_ID'), `a wrong check digit: ${bad.text.slice(0, 200)}`);
  const made = await callTool(s, 'aimeat_company_create', { name, business_id: '1234567-1', iban: SELLER.iban });
  assert(!made.isError && made.data.company.peppolId === null, made.text.slice(0, 300));
  const id = made.data.company.id as string;
  const set = await callTool(s, 'aimeat_company_update', { company_id: id, peppol_id: '0216:003712345671' });
  assert(!set.isError && set.data.company.peppolId === '0216:003712345671' && set.data.company.iban === SELLER.iban, set.text.slice(0, 300));
  const listed = await callTool(s, 'aimeat_company_list', {});
  assert((listed.data.companies as Body[]).find(c => c.id === id)?.peppolId === '0216:003712345671', 'the stored company must carry the Peppol id');

  const draft = await callTool(s, 'aimeat_finance_invoice', { action: 'draft', company_id: id, buyer_name: 'Virtanen Rakennus Oy', lines: [HOURS(1)] });
  assert(!draft.isError && draft.data.invoice.seller.peppolId === '0216:003712345671' && draft.data.invoice.seller.name === name, draft.text.slice(0, 300));

  // A draft changed to another company takes that company's details and moves to its books, and back.
  const other = await callTool(s, 'aimeat_company_create', { name: `Alice Toinen ${stamp}`, organism_id: `org-books-${stamp}`, iban: SELLER.iban });
  assert(!other.isError && other.data.company.organismId === `org-books-${stamp}`, other.text.slice(0, 300));
  assert(draft.data.invoice.organismId === null, `the first company has no books of its own: ${draft.data.invoice.organismId}`);
  const moved = await callTool(s, 'aimeat_finance_invoice', { action: 'update', id: draft.data.invoice.id, company_id: other.data.company.id });
  assert(!moved.isError && moved.data.invoice.seller.name === `Alice Toinen ${stamp}` && moved.data.invoice.organismId === `org-books-${stamp}`,
    `moved to the other company: ${moved.text.slice(0, 300)}`);
  const movedRead = await callTool(s, 'aimeat_finance_invoice', { action: 'get', id: draft.data.invoice.id });
  assert(movedRead.data.invoice.organismId === `org-books-${stamp}`, `stored after the move: ${movedRead.text.slice(0, 300)}`);
  const notes = await callTool(s, 'aimeat_finance_invoice', { action: 'update', id: draft.data.invoice.id, notes: 'x' });
  assert(!notes.isError && notes.data.invoice.organismId === `org-books-${stamp}`, 'a change of another field keeps the books');
  const back = await callTool(s, 'aimeat_finance_invoice', { action: 'update', id: draft.data.invoice.id, company_id: id });
  assert(!back.isError && back.data.invoice.seller.name === name && back.data.invoice.organismId === null, `moved back: ${back.text.slice(0, 300)}`);
  const backRead = await callTool(s, 'aimeat_finance_invoice', { action: 'get', id: draft.data.invoice.id });
  assert(backRead.data.invoice.seller.name === name && backRead.data.invoice.organismId === null && backRead.data.invoice.notes === 'x',
    `stored after the move back: ${backRead.text.slice(0, 300)}`);

  const peppolOf = async () => ((await callTool(s, 'aimeat_company_list', {})).data.companies as Body[]).find(c => c.id === id)?.peppolId;
  const refused = await callTool(s, 'aimeat_company_update', { company_id: id, peppol_id: 'not an id' });
  assert(refused.isError && refused.text.startsWith('INVALID_PEPPOL_ID'), refused.text.slice(0, 200));
  assert(await peppolOf() === '0216:003712345671', 'a refused Peppol id changed the stored company');
  const cleared = await callTool(s, 'aimeat_company_update', { company_id: id, peppol_id: '' });
  assert(!cleared.isError && cleared.data.company.peppolId === null, `an empty string clears it: ${cleared.text.slice(0, 200)}`);
  assert(await peppolOf() === null, 'the cleared Peppol id is still stored');
});

await test('20b. a company outside the VAT register invoices without VAT, and joining the register changes the next invoice', async () => {
  const s = await openSession(BASE, (await makeAgent(BASE, alice, ['finance:read', 'finance:write', 'company:read', 'company:write'])).token, 'finance-novat');
  const name = `Alice Pienyritys ${stamp}`;
  const bad = await callTool(s, 'aimeat_company_create', { name, vat_status: 'maybe' });
  assert(bad.isError && bad.text.startsWith('INVALID_VAT_STATUS'), `another word: ${bad.text.slice(0, 200)}`);
  const made = await callTool(s, 'aimeat_company_create', { name, business_id: '2345678-0', vat_id: 'FI23456780', iban: SELLER.iban, vat_status: 'not_registered' });
  assert(!made.isError && made.data.company.vatStatus === 'not_registered', made.text.slice(0, 300));
  const id = made.data.company.id as string;
  const phone = await callTool(s, 'aimeat_company_update', { company_id: id, phone: '+358401234567' });
  assert(!phone.isError && phone.data.company.vatStatus === 'not_registered', `another field kept it: ${phone.text.slice(0, 200)}`);

  const count = async () => (await callTool(s, 'aimeat_finance_invoice', { action: 'list' })).data.total as number;
  const before = await count();
  const taxed = await callTool(s, 'aimeat_finance_invoice', { action: 'draft', company_id: id, buyer_name: 'Virtanen Rakennus Oy', lines: [HOURS(1)] });
  assert(taxed.isError && taxed.text.startsWith('SELLER_NOT_VAT_REGISTERED') && /fi-exempt/.test(taxed.text), `a rate: ${taxed.text.slice(0, 300)}`);
  assert(await count() === before, 'a refused draft was stored');

  const line = { ...HOURS(1), vatCodeId: 'fi-exempt' };
  const draft = await callTool(s, 'aimeat_finance_invoice', { action: 'draft', company_id: id, buyer_name: 'Virtanen Rakennus Oy', lines: [line] });
  assert(!draft.isError && draft.data.invoice.seller.vatStatus === 'not_registered', draft.text.slice(0, 300));
  const invoice = draft.data.invoice.id as string;
  const sent = await callTool(s, 'aimeat_finance_invoice', { action: 'send', id: invoice, delivery_method: 'finvoice' });
  assert(!sent.isError && sent.data.invoice.operatorMessageId, `the operator took it: ${sent.text.slice(0, 300)}`);
  const auth = { headers: { Authorization: `Bearer ${alice.token}` } };
  const xml = await (await fetch(`${BASE}/v1/finance/invoices/${invoice}/finvoice.xml`, auth)).text();
  assert(xml.includes('<VatCode>O</VatCode>') && !/VatRatePercent|VatRateAmount|InvoiceTotalVatAmount|SellerOrganisationTaxCode/.test(xml), `finvoice: ${xml.slice(0, 600)}`);
  const pdf = await fetch(`${BASE}/v1/finance/invoices/${invoice}/pdf`, auth);
  const text = String((await readPdfBounded(Buffer.from(await pdf.arrayBuffer()), DEFAULT_PDF_READ_LIMITS, { text: true })).text ?? '');
  assert(/ei ole arvonlisäverovelvollisten rekisterissä/.test(text) && !/\bALV\b|FI23456780/.test(text), `pdf: ${text.slice(0, 500)}`);

  // The use that stays: in the register, the same company invoices with VAT.
  const joined = await rest(`/v1/companies/${id}`, alice.token, { method: 'PUT', body: { vat_status: 'registered' } });
  assert(joined.status === 200 && joined.body.data.company.vatStatus === 'registered', JSON.stringify(joined.body).slice(0, 300));
  const next = await callTool(s, 'aimeat_finance_invoice', { action: 'draft', company_id: id, buyer_name: 'Virtanen Rakennus Oy', lines: [HOURS(1)] });
  assert(!next.isError && next.data.invoice.totalVatMinor === 2168, `with VAT: ${next.text.slice(0, 300)}`);
  const other = await rest(`/v1/companies/${id}`, bob.token, { method: 'PUT', body: { vat_status: 'not_registered' } });
  assert(other.status === 404, `bob changed it: ${other.status}`);
  const kept = await callTool(s, 'aimeat_company_list', {});
  assert((kept.data.companies as Body[]).find(c => c.id === id)?.vatStatus === 'registered', 'the stored status after the refusal');
});

await test('21. over REST the buyer lookup and the draft PATCH refuse an agent without the permission, and another owner', async () => {
  const as = (token: string) => ({
    get: (path: string) => rest(path, token),
    patch: (path: string, body: unknown) => rest(path, token, { method: 'PATCH', body }),
  });
  const draft = await callTool(full, 'aimeat_finance_invoice', { action: 'draft', seller: SELLER, buyer_name: 'Virtanen Rakennus Oy', lines: [HOURS(1)] });
  assert(!draft.isError, draft.text.slice(0, 200));
  const id = draft.data.invoice.id as string;

  const noRead = await as(noFinanceToken).get('/v1/finance/buyers?q=virtanen');
  assert(noRead.status === 403, `an agent without finance:read reads the buyers: ${noRead.status} ${JSON.stringify(noRead.body).slice(0, 200)}`);
  const noWrite = await as(readOnlyToken).patch(`/v1/finance/invoices/${id}`, { notes: 'changed without the permission' });
  assert(noWrite.status === 403, `an agent without finance:write changes a draft: ${noWrite.status} ${JSON.stringify(noWrite.body).slice(0, 200)}`);
  const other = await as(bob.token).patch(`/v1/finance/invoices/${id}`, { notes: 'changed by another owner' });
  assert(other.status === 404 && other.body.error?.code === 'NOT_FOUND', `another owner changes a draft: ${other.status} ${JSON.stringify(other.body).slice(0, 200)}`);
  const kept = await callTool(full, 'aimeat_finance_invoice', { action: 'get', id });
  assert(!kept.isError && kept.data.invoice.notes === null, 'a refused PATCH changed the draft');

  // The owner's own PATCH changes the one field and keeps the rest.
  const own = await as(alice.token).patch(`/v1/finance/invoices/${id}`, { notes: 'Viite: työmaa 12' });
  assert(own.status === 200 && own.body.data.invoice.notes === 'Viite: työmaa 12' && own.body.data.invoice.buyer.einvoiceAddress === '003776543219', `own PATCH: ${own.status}`);
  const badBody = await as(alice.token).patch(`/v1/finance/invoices/${id}`, { total: 1 });
  assert(badBody.status === 400 && badBody.body.error?.code === 'INVALID_INVOICE', `an unknown field: ${badBody.status} ${JSON.stringify(badBody.body.error)}`);
});

await test('22. the owner chooses to approve each send: an agent\'s send then waits, and an agent cannot switch the wait off', async () => {
  const settings = (token: string, body?: unknown) => rest('/v1/finance/settings', token, body === undefined ? {} : { method: 'PUT', body });
  const before = await settings(alice.token);
  assert(before.status === 200 && before.body.data.settings.send_waits_for_owner === false, `off by default: ${JSON.stringify(before.body)}`);
  const on = await settings(alice.token, { send_waits_for_owner: true });
  assert(on.status === 200 && on.body.data.settings.send_waits_for_owner === true, `the owner in person switches it on: ${on.status} ${JSON.stringify(on.body).slice(0, 200)}`);
  try {
    const draft = await callTool(full, 'aimeat_finance_invoice', { action: 'draft', seller: SELLER, buyer_name: 'Virtanen Rakennus Oy', lines: [HOURS(1)] });
    assert(!draft.isError, draft.text.slice(0, 200));
    const waits = await callTool(full, 'aimeat_finance_invoice', { action: 'send', id: draft.data.invoice.id, delivery_method: 'manual' });
    assert(!waits.isError && waits.data.waiting_for_owner && waits.data.invoice.status === 'draft', `the send waits for the owner: ${waits.text.slice(0, 300)}`);
    const agentOff = await settings(full.token, { send_waits_for_owner: false });
    assert(agentOff.status === 403, `an agent cannot switch the wait off: ${agentOff.status} ${JSON.stringify(agentOff.body).slice(0, 200)}`);
  } finally {
    const off = await settings(alice.token, { send_waits_for_owner: false });
    assert(off.status === 200 && off.body.data.settings.send_waits_for_owner === false, `the owner switches it off: ${off.status}`);
  }
  const draft = await callTool(full, 'aimeat_finance_invoice', { action: 'draft', seller: SELLER, buyer_name: 'Virtanen Rakennus Oy', lines: [HOURS(1)] });
  const sent = await callTool(full, 'aimeat_finance_invoice', { action: 'send', id: draft.data.invoice.id, delivery_method: 'manual' });
  assert(!sent.isError && !sent.data.waiting_for_owner && sent.data.invoice.status === 'sent', `off again, the send goes out at once: ${sent.text.slice(0, 300)}`);
  const stored = await callTool(readOnly, 'aimeat_finance_invoice', { action: 'get', id: draft.data.invoice.id });
  assert(stored.data.invoice.status === 'sent', `stored: ${stored.text.slice(0, 200)}`);
});

finish();

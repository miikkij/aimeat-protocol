/**
 * @file test/e2e-finance-books-held.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Security review portion 44, the books as a person and their agent reach them (REST, and
 *   aimeat_finance_invoice / aimeat_finance_report): what is sent is what was shown, an e-invoice goes to
 *   the operator a second time only when that is asked for, a credit note is at most what is left, one
 *   payment is one income, one company's books are its own, a locked fiscal year is opened by the
 *   owner alone, two currencies are two sums, and the exports hold what the reports do.
 *
 *   The orders of two writes that race are in test/unit/finance-invoice-once.test.ts and
 *   finance-books.test.ts; the quote's acceptance is in quote-acceptance.test.ts.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=finance-books-held
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { BASE, assert, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpSession } from './helpers/mcp-session.js';

type Body = Record<string, any>;
const stamp = Date.now().toString(36).slice(-6);
const YEAR = new Date().toISOString().slice(0, 4);
const MONTH = new Date().toISOString().slice(0, 7);
const TODAY = new Date().toISOString().slice(0, 10);

const rest = (path: string, token: string, opts: { body?: unknown; method?: string } = {}) => json<Body>(path, {
  method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
});
/** A refusal, by its exact status and code. */
const refusal = async (what: string, call: ReturnType<typeof rest>, status: number, code: string): Promise<Body> => {
  const r = await call;
  assert(r.status === status && r.body.error?.code === code, `${what}: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  return r.body.error as Body;
};
const file = async (path: string, token: string): Promise<{ status: number; type: string; bytes: Buffer }> => {
  const res = await fetch(`${BASE}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  return { status: res.status, type: res.headers.get('content-type') ?? '', bytes: Buffer.from(await res.arrayBuffer()) };
};

const SELLER = { name: 'Alice Remontti Oy', businessId: '1234567-1', country: 'FI', iban: 'FI2112345600000785', bic: 'NDEAFIHH' };
const BUYER = { name: 'Bob Rakennus Oy', businessId: '7654321-9', country: 'FI', einvoiceAddress: '003776543219', einvoiceOperator: '003721291126' };
const work = (cents: number) => [{ description: 'Asennustyö', quantityMilli: 1000, unit: 'h', unitPriceMinor: cents, vatCodeId: 'fi-std-2550' }];

console.log('\n=== The books of a business: shown, sent, paid and reported ===\n');

let alice = { name: '', token: '', ghii: '' };
let bob = { name: '', token: '', ghii: '' };
let agent: McpSession, bobAgent: McpSession;
let agentToken = '';

const draftOf = async (cents: number, more: Body = {}): Promise<Body> => {
  const r = await callTool(agent, 'aimeat_finance_invoice', { action: 'draft', ...(more.company_id ? {} : { seller: SELLER }), buyer: BUYER, lines: work(cents), ...more });
  assert(!r.isError, r.text.slice(0, 300));
  return r.data;
};
const invoiceNow = async (id: string): Promise<Body> => (await rest(`/v1/finance/invoices/${id}`, alice.token)).body.data;
const vouchersOf = async (trackingOrText: string): Promise<Body[]> => ((await rest('/v1/finance/vouchers?per_page=200', alice.token)).body.data.vouchers as Body[])
  .filter((v) => JSON.stringify(v).includes(trackingOrText));

await test('Setup: alice with an agent that keeps her books, bob with another', async () => {
  alice = await registerOwner(BASE, `alice${stamp}`);
  bob = await registerOwner(BASE, `bob${stamp}`);
  agentToken = (await makeAgent(BASE, alice, ['finance:read', 'finance:write'])).token;
  agent = await openSession(BASE, agentToken, 'books-held');
  bobAgent = await openSession(BASE, (await makeAgent(BASE, bob, ['finance:read', 'finance:write'])).token, 'books-held-bob');
  assert(alice.ghii !== bob.ghii && typeof agent.sessionId === 'string' && typeof bobAgent.sessionId === 'string', 'two owners, two sessions');
});

await test('1. a draft that changed after it was shown is not sent, over REST and in chat, and the refusal says what changed', async () => {
  const shown = await draftOf(10_000);
  assert(/^[0-9a-f]{64}$/.test(shown.content_hash), `the draft answers its content_hash: ${shown.content_hash}`);
  const id = shown.invoice.id as string;
  await rest(`/v1/finance/invoices/${id}`, alice.token, { method: 'PATCH', body: { seller: { ...SELLER, iban: 'FI4250001510000023' }, lines: work(90_000) } });

  const e = await refusal('the changed draft', rest(`/v1/finance/invoices/${id}/send`, alice.token, { body: { delivery_method: 'manual', content_hash: shown.content_hash } }), 409, 'INVOICE_CHANGED');
  assert(typeof e.message === 'string' && e.message.length > 20, `the refusal has words: ${JSON.stringify(e)}`);
  const chat = await callTool(agent, 'aimeat_finance_invoice', { action: 'send', id, delivery_method: 'manual', content_hash: shown.content_hash });
  assert(chat.isError && chat.text.startsWith('INVOICE_CHANGED'), `in chat: ${chat.text.slice(0, 200)}`);
  const kept = await invoiceNow(id);
  assert(kept.invoice.status === 'draft' && kept.invoice.invoiceNumber === null, `a refused send took a number: ${kept.invoice.status} ${kept.invoice.invoiceNumber}`);

  const bad = await rest(`/v1/finance/invoices/${id}/send`, alice.token, { body: { delivery_method: 'manual', content_hash: 'x' } });
  assert(bad.status === 400, `a hash that is none: ${bad.status}`);
  const now = await callTool(agent, 'aimeat_finance_invoice', { action: 'get', id });
  const sent = await callTool(agent, 'aimeat_finance_invoice', { action: 'send', id, delivery_method: 'manual', content_hash: now.data.content_hash });
  assert(!sent.isError && sent.data.invoice.status === 'sent' && sent.data.invoice.totalNetMinor === 90_000, `the draft as it is now goes out: ${sent.text.slice(0, 200)}`);
});

await test('2. an e-invoice goes to the operator once, and again only when that is asked for by name', async () => {
  const id = (await draftOf(20_000)).invoice.id as string;
  const sent = await callTool(agent, 'aimeat_finance_invoice', { action: 'send', id, delivery_method: 'finvoice' });
  assert(!sent.isError && sent.data.invoice.operatorMessageId, sent.text.slice(0, 200));
  const first = sent.data.invoice.operatorMessageId as string;

  await refusal('a second delivery', rest(`/v1/finance/invoices/${id}/deliver-finvoice`, alice.token, { body: {} }), 409, 'ALREADY_SUBMITTED');
  const chat = await callTool(agent, 'aimeat_finance_invoice', { action: 'deliver', id });
  assert(chat.isError && chat.text.startsWith('ALREADY_SUBMITTED'), `in chat: ${chat.text.slice(0, 200)}`);
  assert((await invoiceNow(id)).invoice.operatorMessageId === first, 'a refused delivery changed the message id');

  const again = await callTool(agent, 'aimeat_finance_invoice', { action: 'deliver', id, again: true });
  assert(!again.isError && again.data.invoice.operatorMessageId && again.data.invoice.operatorMessageId !== first, `again: ${again.text.slice(0, 200)}`);
  assert((await invoiceNow(id)).invoice.operatorMessageId === again.data.invoice.operatorMessageId, 'the second message id is stored');
});

await test('3. an invoice credited in part is paid by the rest, a larger credit note is refused, and the money is in the books once', async () => {
  const id = (await draftOf(30_000)).invoice.id as string;
  const inv = (await callTool(agent, 'aimeat_finance_invoice', { action: 'send', id, delivery_method: 'manual' })).data.invoice;
  const note = (await callTool(agent, 'aimeat_finance_invoice', { action: 'credit_note', id })).data.invoice;
  const part = await callTool(agent, 'aimeat_finance_invoice', { action: 'update', id: note.id, lines: work(10_000) });
  assert(!part.isError, part.text.slice(0, 200));
  const noteSent = await callTool(agent, 'aimeat_finance_invoice', { action: 'send', id: note.id, delivery_method: 'manual' });
  assert(!noteSent.isError, noteSent.text.slice(0, 200));

  const over = (await callTool(agent, 'aimeat_finance_invoice', { action: 'credit_note', id })).data.invoice;
  await rest(`/v1/finance/invoices/${over.id}`, alice.token, { method: 'PATCH', body: { lines: work(20_001) } });
  await refusal('a credit note over what is left', rest(`/v1/finance/invoices/${over.id}/send`, alice.token, { body: { delivery_method: 'manual' } }), 409, 'CREDIT_TOO_LARGE');
  assert((await invoiceNow(over.id)).invoice.status === 'draft', 'the refused credit note stays a draft');

  const both = await Promise.all([1, 2].map(() => rest(`/v1/finance/invoices/${id}/mark-paid`, alice.token, { body: {} })));
  assert(both.filter((r) => r.status === 200).length >= 1, `mark paid: ${both.map((r) => r.status)}`);
  const rows = await vouchersOf(inv.invoiceNumber);
  const net = rows.reduce((s, v) => s + (v.direction === 'income' ? v.amountMinor : -v.amountMinor), 0);
  assert(net === 25_100, `the books hold 200 euros and its VAT once, not ${net}: ${JSON.stringify(rows.map((v) => [v.direction, v.amountMinor]))}`);
  assert((await invoiceNow(id)).invoice.status !== 'sent', 'the invoice is settled');
});

await test('4. a voucher whose VAT is not the VAT of its code is refused, and one is reversed once', async () => {
  const body = (vat: number) => ({ date: TODAY, description: `Kuitti ${stamp}`, direction: 'income', source: 'manual', amount_minor: 10_000 + vat, vat_breakdown: [{ vatCodeId: 'fi-std-2550', vatRateBp: 2550, netMinor: 10_000, vatMinor: vat }] });
  await refusal('a VAT of 90 percent', rest('/v1/finance/vouchers', alice.token, { body: body(9_000) }), 422, 'INVALID_VAT_BREAKDOWN');
  const ok = await rest('/v1/finance/vouchers', alice.token, { body: body(2_550) });
  assert(ok.status === 201, `${ok.status} ${JSON.stringify(ok.body).slice(0, 200)}`);
  const id = ok.body.data.voucher.id as string;
  const back = await rest(`/v1/finance/vouchers/${id}/reverse`, alice.token, { body: { reason: 'Väärä kuitti' } });
  assert(back.status === 201, `reverse: ${back.status} ${JSON.stringify(back.body).slice(0, 200)}`);
  await refusal('a second reversal', rest(`/v1/finance/vouchers/${id}/reverse`, alice.token, { body: { reason: 'Väärä kuitti' } }), 409, 'ALREADY_REVERSED');
  assert((await vouchersOf(id)).length === 2, 'the voucher and one reversal');
});

await test('5. an organism that is no company of the owner is refused in chat and over REST, and company_id books a voucher', async () => {
  // The tool has no organism_id: what a caller sends of its own reaches no invoice.
  await callTool(agent, 'aimeat_finance_invoice', { action: 'draft', seller: SELLER, buyer: BUYER, lines: work(100), organism_id: `org-nobody-${stamp}` });
  const all = (await rest('/v1/finance/invoices?per_page=200', alice.token)).body.data.invoices as Body[];
  assert(all.every((i) => i.organismId !== `org-nobody-${stamp}`), 'an invoice is in the books of an organism that is none of the owner\'s');
  await refusal('an invoice', rest('/v1/finance/invoices', agentToken, { body: { seller: SELLER, buyer: BUYER, lines: work(100), organism_id: `org-nobody-${stamp}` } }), 422, 'UNKNOWN_BOOKS');
  await refusal('a voucher', rest('/v1/finance/vouchers', agentToken, { body: { date: TODAY, description: 'x y', direction: 'expense', source: 'manual', amount_minor: 100, organism_id: `org-nobody-${stamp}` } }), 422, 'UNKNOWN_BOOKS');

  const made = await rest('/v1/companies', alice.token, { body: { name: `Alice Toinen ${stamp}`, organism_id: `org-books-${stamp}`, iban: SELLER.iban } });
  assert(made.status === 201, `company: ${made.status} ${JSON.stringify(made.body).slice(0, 200)}`);
  const companyId = made.body.data.company.id as string;
  const v = await rest('/v1/finance/vouchers', agentToken, { body: { date: TODAY, description: `Toisen kulu ${stamp}`, direction: 'expense', source: 'manual', amount_minor: 700, company_id: companyId } });
  assert(v.status === 201 && v.body.data.voucher.organismId === `org-books-${stamp}`, `${v.status} ${JSON.stringify(v.body).slice(0, 200)}`);
  const own = await callTool(agent, 'aimeat_finance_report', { report: 'pnl', from: MONTH, company_id: companyId });
  assert(!own.isError && own.data.report.totalExpenseMinor === 700 && own.data.report.vatPayableMinor === 0 && own.data.report.aiCostScope === 'account', `one company's result: ${own.text.slice(0, 400)}`);
  await refusal('another owner\'s company', rest('/v1/finance/vouchers', bob.token, { body: { date: TODAY, description: 'x y', direction: 'expense', source: 'manual', amount_minor: 100, company_id: companyId } }), 404, 'NOT_FOUND');
});

await test('6. a locked year takes no booking until the owner opens it, and an agent does not open it', async () => {
  const past = String(Number(YEAR) - 3);
  const y = await rest('/v1/finance/fiscal-years', alice.token, { body: { label: past, start_date: `${past}-01-01`, end_date: `${past}-12-31` } });
  assert(y.status === 201, `${y.status} ${JSON.stringify(y.body).slice(0, 200)}`);
  await refusal('a year over it', rest('/v1/finance/fiscal-years', alice.token, { body: { label: 'over', start_date: `${past}-06-01`, end_date: `${Number(past) + 1}-05-31` } }), 409, 'FISCAL_YEAR_OVERLAP');
  // The contract's date format answers first on this route; the service has the same refusal for every caller.
  await refusal('a day that is none', rest('/v1/finance/vouchers', alice.token, { body: { date: `${past}-02-30`, description: 'x y', direction: 'expense', source: 'manual', amount_minor: 100 } }), 400, 'VALIDATION_ERROR');
  const lock = (token: string, locked: boolean) => rest(`/v1/finance/fiscal-years/${y.body.data.fiscal_year.id}/lock`, token, { body: { locked } });
  assert((await lock(alice.token, true)).status === 200, 'the owner locks it');
  await refusal('a booking in it', rest('/v1/finance/vouchers', alice.token, { body: { date: `${past}-05-05`, description: 'x y', direction: 'expense', source: 'manual', amount_minor: 100 } }), 409, 'FISCAL_YEAR_LOCKED');
  await refusal('the agent opens it', lock(agentToken, false), 403, 'ACCESS_DENIED');
  const years = (await rest('/v1/finance/fiscal-years', alice.token)).body.data.fiscal_years as Body[];
  assert(years.find((x) => x.label === past)?.locked === true, 'the year is still locked');
  assert((await lock(alice.token, false)).status === 200, 'the owner opens it');
  const late = await rest('/v1/finance/vouchers', alice.token, { body: { date: `${past}-05-05`, description: 'x y', direction: 'expense', source: 'manual', amount_minor: 100 } });
  assert(late.status === 201, `a booking after it was opened: ${late.status}`);
});

await test('7. dollars and euros are two sums in the result and in the VAT report, in chat and over REST', async () => {
  const month = `${Number(YEAR) - 1}-03`;
  for (const [currency, amount] of [['EUR', 5_000], ['USD', 7_000]] as const) {
    const r = await rest('/v1/finance/vouchers', alice.token, { body: { date: `${month}-10`, description: `Myynti ${currency}`, direction: 'income', source: 'manual', amount_minor: amount, currency } });
    assert(r.status === 201, `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  }
  const overRest = (await rest(`/v1/finance/pnl?from=${month}&to=${month}`, alice.token)).body.data.report;
  const inChat = (await callTool(agent, 'aimeat_finance_report', { report: 'pnl', from: month })).data.report;
  for (const [where, r] of [['REST', overRest], ['chat', inChat]] as const) {
    assert(r.currency === 'EUR' && r.totalIncomeMinor === 5_000, `${where}: the sum is the euros: ${r.currency} ${r.totalIncomeMinor}`);
    assert(JSON.stringify(r.byCurrency.map((c: Body) => [c.currency, c.totalIncomeMinor])) === '[["EUR",5000],["USD",7000]]', `${where}: ${JSON.stringify(r.byCurrency)}`);
  }
  const vat = (await callTool(agent, 'aimeat_finance_report', { report: 'vat', from: month })).data.report;
  assert(vat.byCurrency.length === 2, `vat: ${JSON.stringify(vat.byCurrency)}`);
  const csv = (await file(`/v1/finance/export/vouchers.csv?from=${month}-01&to=${month}-31`, alice.token)).bytes.toString('utf8');
  assert(csv.includes('70,00') && csv.split('\r\n')[0].endsWith('summa_valuutassa'), `the CSV has the dollars in their own column: ${csv.slice(0, 300)}`);
});

await test('8. the exports hold this owner\'s invoices as files, and another owner gets none of it', async () => {
  const zip = await file('/v1/finance/export/finvoice.zip', alice.token);
  assert(zip.status === 200 && zip.bytes.readUInt32LE(0) === 0x04034b50, `zip: ${zip.status} ${zip.type}`);
  assert(zip.bytes.includes(Buffer.from('Alice Remontti Oy')), 'the seller of the invoices is in the ZIP');
  const invoices = (await rest('/v1/finance/invoices?per_page=200', alice.token)).body.data.invoices as Body[];
  const csv = (await file('/v1/finance/export/invoices.csv', alice.token)).bytes.toString('utf8').trim().split('\r\n');
  assert(csv.length === invoices.length + 1, `${csv.length - 1} rows for ${invoices.length} invoices`);
  const other = (await file('/v1/finance/export/invoices.csv', bob.token)).bytes.toString('utf8');
  assert(!other.includes('Alice') && !other.includes('Rakennus'), 'bob reads alice\'s invoices');
  const id = invoices[0].id as string;
  await refusal('another owner sends', rest(`/v1/finance/invoices/${id}/send`, bob.token, { body: { delivery_method: 'manual' } }), 404, 'NOT_FOUND');
  const chat = await callTool(bobAgent, 'aimeat_finance_invoice', { action: 'deliver', id, again: true });
  assert(chat.isError && chat.text.startsWith('NOT_FOUND'), `bob's agent: ${chat.text.slice(0, 200)}`);
  const kept = (await invoiceNow(id)).invoice as Body;
  assert(kept.status === invoices[0].status && kept.operatorMessageId === invoices[0].operatorMessageId, 'the refused calls of bob changed alice\'s invoice');
});

finish();

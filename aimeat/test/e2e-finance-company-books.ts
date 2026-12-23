/**
 * @file test/e2e-finance-company-books.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every company of one person keeps its own books, with no organism behind it
 *   (services/finance/company-scope.ts, migration 0176). Alice has two such companies and an own
 *   purchase of no company. A receipt booked to one company is in that company's journal, voucher
 *   numbers, fiscal year, VAT report, profit and loss and export, and in no other.
 *
 *   The parts that went wrong with one shared ledger: a paid invoice of a company landed in the
 *   person's own books, closing one company's year closed the other's, and the exports of a company
 *   with no organism came out empty. A company that gets an organism later keeps what it had, and a
 *   company that had one keeps the entries booked before the company was recorded on them.
 *
 *   Refused: another owner's company, on the booking, the reads and the fiscal year.
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (wish-kuitin-kirjaus-chatista-ja-maventan-oikea-tili).
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=finance-company-books
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpSession } from './helpers/mcp-session.js';

type Body = Record<string, any>;
const stamp = Date.now().toString(36).slice(-6);
const TODAY = new Date().toISOString().slice(0, 10);
const MONTH = TODAY.slice(0, 7);

const rest = (path: string, token: string, body?: unknown, method?: string) => json<Body>(path, {
  method: method ?? (body === undefined ? 'GET' : 'POST'),
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

let alice = { name: '', token: '', ghii: '' };
let bob = { name: '', token: '', ghii: '' };
let ai: McpSession;
let bakery = '', garage = '';
let bakeryVoucher: Body = {};

const receipt = (description: string, grossMinor: number, company_id?: string) => ({
  action: 'book', date: TODAY, description, direction: 'expense', amount_minor: grossMinor,
  vat: [{ vatCodeId: 'fi-std-2550', grossMinor }], ...(company_id ? { company_id } : {}),
});
/** The journal of one set of books, read by alice's AI. */
const journal = async (company_id?: string): Promise<Body[]> => {
  const r = await callTool(ai, 'aimeat_finance_report', { report: 'vouchers', per_page: 200, ...(company_id ? { company_id } : {}) });
  assert(!r.isError, `journal: ${r.text.slice(0, 200)}`);
  return r.data.vouchers;
};
const names = (rows: Body[]) => rows.map(v => v.description).sort().join('|');
const pnl = async (company: string): Promise<Body> => (await rest(`/v1/finance/pnl?from=${MONTH}&company=${company}`, alice.token)).body.data.report;
const csv = async (what: string, company: string): Promise<string> => {
  const res = await fetch(`${BASE}/v1/finance/export/${what}?company=${company}`, { headers: { Authorization: `Bearer ${alice.token}` } });
  assert(res.status === 200, `${what}: ${res.status}`);
  return res.text();
};

console.log('\n=== AIMEAT own books per company E2E ===\n');

await test('Setup: alice with two companies that have no organism, and bob', async () => {
  alice = await registerOwner(BASE, `alice${stamp}`);
  bob = await registerOwner(BASE, `bob${stamp}`);
  ai = await openSession(BASE, (await makeAgent(BASE, alice, ['finance:read', 'finance:write'])).token, 'company-books');
  const made = async (name: string, business_id: string) => {
    const r = await rest('/v1/companies', alice.token, { name: `${name} ${stamp} Oy`, business_id });
    assert(r.status === 201 && !r.body.data.company.organismId, `company ${name}: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    return r.body.data.company.id as string;
  };
  bakery = await made('Leipomo', '1234567-1');
  garage = await made('Korjaamo', '2345678-0');
});

await test('1. a receipt goes into the books of the company named, and each company numbers its own from 1', async () => {
  const flour = await callTool(ai, 'aimeat_finance_voucher', receipt('Jauhot', 1255, bakery));
  assert(!flour.isError && flour.data.books.company?.id === bakery, `whose books: ${flour.text.slice(0, 400)}`);
  bakeryVoucher = flour.data.voucher;
  const oil = await callTool(ai, 'aimeat_finance_voucher', receipt('Moottoriöljy', 2510, garage));
  const own = await callTool(ai, 'aimeat_finance_voucher', receipt('Oma kulu', 3765));
  assert(own.data.books.company === null && own.data.companies_to_choose?.length === 2, `no company named: ${own.text.slice(0, 500)}`);
  assert([flour, oil, own].every(r => r.data.voucher.voucherNumber === 1), `numbers: ${[flour, oil, own].map(r => r.data.voucher.voucherNumber)}`);
  assert(new Set([flour, oil, own].map(r => r.data.voucher.fiscalYearId)).size === 3, 'two books share a fiscal year');

  assert(names(await journal(bakery)) === 'Jauhot', `the bakery's journal: ${names(await journal(bakery))}`);
  assert(names(await journal(garage)) === 'Moottoriöljy', `the garage's journal: ${names(await journal(garage))}`);
  assert(names(await journal('own')) === 'Oma kulu', `alice's own journal: ${names(await journal('own'))}`);
  assert((await journal()).length === 3, 'with no company named every book is read');
});

await test('2. the profit and loss, the VAT report and the voucher export are the company\'s own', async () => {
  const p = await pnl(bakery);
  assert(p.totalExpenseMinor === 1000 && p.vatPayableMinor === -255 && p.voucherCount === 1, `the bakery: ${JSON.stringify(p).slice(0, 400)}`);
  assert((await pnl('own')).totalExpenseMinor === 3000, 'alice\'s own P&L');
  const vat = await rest(`/v1/finance/vat-report?from=${MONTH}&company=${garage}`, alice.token);
  assert(vat.body.data.report.totalPurchasesVatMinor === 510, `the garage's VAT: ${JSON.stringify(vat.body.data.report).slice(0, 300)}`);
  const file = await csv('vouchers.csv', bakery);
  assert(file.includes('Jauhot') && !file.includes('Moottoriöljy') && !file.includes('Oma kulu'), `the bakery's export: ${file.slice(0, 400)}`);
});

await test('3. the same receipt in another company\'s books is named before it is booked', async () => {
  const r = await callTool(ai, 'aimeat_finance_voucher', { ...receipt('Jauhot', 1255, garage), dry_run: true });
  assert(r.data.possible_duplicates?.[0]?.id === bakeryVoucher.id && r.data.possible_duplicates[0].companyId === bakery, `look-alike: ${r.text.slice(0, 500)}`);
  assert((await journal(garage)).length === 1, 'a dry run stored a voucher');
});

await test('4. a paid invoice of the company is income in its books, and its exports hold the invoice', async () => {
  const draft = await rest('/v1/finance/invoices', alice.token, {
    company_id: garage, buyer: { name: 'Asiakas Oy' }, payment_terms_days: 14,
    lines: [{ description: 'Huolto', quantityMilli: 1000, unit: 'kpl', unitPriceMinor: 10000, vatCodeId: 'fi-std-2550' }],
  });
  assert(draft.status === 201, `draft ${draft.status} ${JSON.stringify(draft.body).slice(0, 200)}`);
  const id = draft.body.data.invoice.id as string;
  const sent = await rest(`/v1/finance/invoices/${id}/send`, alice.token, { delivery_method: 'manual' });
  assert(sent.status === 200, `send ${sent.status} ${JSON.stringify(sent.body).slice(0, 200)}`);
  const paid = await rest(`/v1/finance/invoices/${id}/mark-paid`, alice.token, {});
  assert(paid.status === 200, `paid ${paid.status} ${JSON.stringify(paid.body).slice(0, 200)}`);
  const voucher = (await journal(garage)).find(v => v.invoiceId === id);
  assert(voucher?.companyId === garage && voucher?.voucherNumber === 2, `the payment's voucher: ${JSON.stringify(voucher).slice(0, 300)}`);
  assert((await pnl(garage)).totalIncomeMinor === 10000 && (await pnl('own')).totalIncomeMinor === 0, 'the sale is counted in the wrong books');
  assert((await csv('invoices.csv', garage)).includes('Asiakas Oy'), 'the garage\'s invoice export has no invoice');
  assert(!(await csv('invoices.csv', bakery)).includes('Asiakas Oy'), 'the bakery\'s export has the garage\'s invoice');
});

await test('5. closing one company\'s year leaves the other companies open', async () => {
  const years = (await rest(`/v1/finance/fiscal-years?company=${bakery}`, alice.token)).body.data.fiscal_years as Body[];
  assert(years.length === 1 && years[0].companyId === bakery, `the bakery's years: ${JSON.stringify(years).slice(0, 300)}`);
  assert((await rest(`/v1/finance/fiscal-years/${years[0].id}/lock`, alice.token, { locked: true })).status === 200, 'lock');
  for (const dry_run of [true, false]) {
    const closed = await callTool(ai, 'aimeat_finance_voucher', { ...receipt('Myöhässä', 100, bakery), dry_run });
    assert(closed.isError && closed.text.startsWith('FISCAL_YEAR_LOCKED'), `the bakery is closed (dry_run ${dry_run}): ${closed.text.slice(0, 200)}`);
  }
  assert((await journal(bakery)).length === 1, 'a closed year took a voucher');
  const open = await callTool(ai, 'aimeat_finance_voucher', receipt('Suodatin', 1255, garage));
  assert(!open.isError, `the garage is open: ${open.text.slice(0, 200)}`);
  assert((await rest(`/v1/finance/fiscal-years/${years[0].id}/lock`, alice.token, { locked: false })).status === 200, 'unlock');
});

await test('6. a fiscal year is made for one company, and only its own years can overlap it', async () => {
  const make = (company_id: string, token = alice.token) => rest('/v1/finance/fiscal-years', token, { label: '2031/32', start_date: '2031-07-01', end_date: '2032-06-30', company_id });
  const first = await make(bakery);
  assert(first.status === 201 && first.body.data.fiscal_year.companyId === bakery, `the bakery's year: ${first.status} ${JSON.stringify(first.body).slice(0, 200)}`);
  assert((await make(garage)).status === 201, 'the garage is refused the same days');
  expectRefusal(await make(bakery), 409, 'FISCAL_YEAR_OVERLAP');
  expectRefusal(await make(bakery, bob.token), 404, 'NOT_FOUND');
  const booked = await callTool(ai, 'aimeat_finance_voucher', { ...receipt('Tuleva', 100, bakery), date: '2031-08-01', dry_run: false });
  assert(booked.data.voucher.fiscalYearId === first.body.data.fiscal_year.id, `the entry's year: ${booked.text.slice(0, 300)}`);
});

await test('7. another owner reads and books nothing of the company', async () => {
  const before = (await journal(bakery)).length;
  for (const path of [`vouchers?company=${bakery}`, `pnl?from=${MONTH}&company=${bakery}`, `vat-report?from=${MONTH}&company=${bakery}`, `fiscal-years?company=${bakery}`, `export/vouchers.csv?company=${bakery}`, `export/invoices.csv?company=${bakery}`]) {
    expectRefusal(await rest(`/v1/finance/${path}`, bob.token), 404, 'COMPANY_NOT_FOUND');
  }
  expectRefusal(await rest('/v1/finance/vouchers', bob.token, { ...receipt('Bobin', 100, bakery), action: undefined, source: 'receipt' }), 404, 'NOT_FOUND');
  assert((await journal(bakery)).length === before, 'bob booked into alice\'s company');
});

await test('8. a reversal is booked in the books of what it reverses', async () => {
  const undo = await callTool(ai, 'aimeat_finance_voucher', { action: 'reverse', id: bakeryVoucher.id, reason: 'väärä kuitti' });
  assert(!undo.isError && undo.data.voucher.companyId === bakery, `reversal: ${undo.text.slice(0, 300)}`);
  const p = await pnl(bakery);
  assert(p.totalExpenseMinor === 0 && p.vatPayableMinor === 0, `the bakery after the reversal: ${JSON.stringify(p).slice(0, 300)}`);
});

await test('9. a company that gets an organism keeps the books it had', async () => {
  const org = await rest('/v1/organisms', alice.token, { name: `Korjaamo ${stamp}`, description: 'books' });
  const orgId = (org.body.data?.id ?? org.body.data?.organism?.id) as string;
  // An entry of the organism that names no company, as every entry booked before the company was recorded.
  const body = { ...receipt('Vanha kulu', 500), action: undefined };
  const old = await rest('/v1/finance/vouchers', alice.token, { ...body, source: 'manual', organism_id: orgId });
  assert(old.status === 201 && old.body.data.voucher.companyId === null, `an organism's entry: ${old.status} ${JSON.stringify(old.body).slice(0, 200)}`);

  const before = (await journal(garage)).length;
  const put = await rest(`/v1/companies/${garage}`, alice.token, { organism_id: orgId }, 'PUT');
  assert(put.status === 200 && put.body.data.company.organismId === orgId, `organism on the company: ${put.status} ${JSON.stringify(put.body).slice(0, 200)}`);
  assert((await journal(garage)).length === before + 1, `the garage's journal lost or missed entries: ${names(await journal(garage))}`);
  assert((await csv('invoices.csv', garage)).includes('Asiakas Oy'), 'the garage\'s export lost the invoice it sent before it had an organism');
  const next = await callTool(ai, 'aimeat_finance_voucher', receipt('Renkaat', 1255, garage));
  assert(next.data.voucher.voucherNumber === before + 1, `the numbering goes on: ${next.data.voucher.voucherNumber}, wanted ${before + 1}`);
  // Naming the organism names the same books as naming its one company.
  const byOrganism = await rest('/v1/finance/vouchers', alice.token, { ...body, description: 'Organismilla', source: 'manual', organism_id: orgId });
  assert(byOrganism.body.data.voucher.companyId === garage && byOrganism.body.data.voucher.voucherNumber === before + 2, `by organism: ${JSON.stringify(byOrganism.body.data.voucher).slice(0, 300)}`);
  assert(names(await journal('own')) === 'Oma kulu', `alice's own books changed: ${names(await journal('own'))}`);
});

finish();

/**
 * @file test/e2e-finance-net-income.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two readings of the books that a person sees on the Profit & loss and Companies
 *   pages, on the runner's node:
 *
 *   - NET INCOME. A paid invoice books one voucher for the money that moved (the gross amount) with
 *     its VAT split in the breakdown. The profit and loss report counts income and expenses without
 *     VAT; the VAT is the VAT report's, and the result is net income less net expenses. Over REST and
 *     over the MCP tool aimeat_finance_report. The voucher itself keeps the gross amount, because a
 *     bank or Stripe payment matches it.
 *   - A COMPANY'S INVOICES. A company that has no organism of its own still sends invoices as itself
 *     (the seller is the company). `?company=<id>` on the invoice list counts those invoices, which
 *     is what the Companies page shows as "invoices this year"; another company of the same owner
 *     counts none of them, and another owner's company is refused.
 *
 *   Refusals: an agent without finance:write cannot mark an invoice paid, an agent without
 *   finance:read cannot read the report, and another owner reads neither the report nor the count.
 * @version-history
 *   v1.0.0 — 2026-12-06 — Initial (NextGen 2026-12 defects: the P&L counted income with VAT, and the
 *     company strip said 0 invoices for a company with invoices this year).
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-finance-net-income
import { BASE, assert, finish, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpSession } from './helpers/mcp-session.js';

type Body = Record<string, any>;

const rest = async (path: string, token: string, opts: { body?: unknown; method?: string } = {}): Promise<{ status: number; body: Body }> => {
  const res = await fetch(`${BASE}${path}`, {
    method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
  });
  return { status: res.status, body: await res.json() as Body };
};

const stamp = Date.now().toString(36).slice(-6);
const MONTH = new Date().toISOString().slice(0, 7);
const YEAR = new Date().getFullYear();
const BUYER = { name: 'Bob Ostaja Oy', businessId: '7654321-9', email: 'laskut@bob.example' };
// 2 h at 85,00 € + 25,5 % VAT: net 170,00 €, VAT 43,35 €, gross 213,35 €.
const LINES = [{ description: 'Asennustyö', quantityMilli: 2000, unit: 'h', unitPriceMinor: 8500, vatCodeId: 'fi-std-2550' }];

let alice = { name: '', token: '' };
let bob = { name: '', token: '' };
let reader: McpSession;
let readOnlyToken = '';
let noFinanceToken = '';
let companyId = '';
let otherCompanyId = '';
let paidId = '';

console.log('\n=== AIMEAT finance: net income and a company\'s invoices E2E ===\n');

await test('Setup: alice with a company of no organism, a second company, bob, and three agents', async () => {
  alice = await registerOwner(BASE, `alicenet${stamp}`);
  bob = await registerOwner(BASE, `bobnet${stamp}`);
  const made = await rest('/v1/companies', alice.token, { body: { name: `Alice Remontti ${stamp}`, business_id: '1234567-1', iban: 'FI2112345600000785' } });
  assert(made.status === 201, `company ${made.status} ${JSON.stringify(made.body).slice(0, 300)}`);
  companyId = made.body.data.company.id;
  assert(made.body.data.company.organismId === null, `the company must have no organism: ${made.body.data.company.organismId}`);
  const other = await rest('/v1/companies', alice.token, { body: { name: `Alice Design ${stamp}`, business_id: '2345678-0' } });
  assert(other.status === 201, `second company ${other.status}`);
  otherCompanyId = other.body.data.company.id;
  reader = await openSession(BASE, (await makeAgent(BASE, alice, ['finance:read', 'finance:write'])).token, 'net-income-agent');
  readOnlyToken = (await makeAgent(BASE, alice, ['finance:read'])).token;
  noFinanceToken = (await makeAgent(BASE, alice, ['memory:read'])).token;
});

console.log('\nNet income');

await test('1. a paid invoice books the gross money with its VAT split, and the P&L counts the net', async () => {
  const d = await rest('/v1/finance/invoices', alice.token, { body: { company_id: companyId, buyer: BUYER, lines: LINES } });
  assert(d.status === 201, `draft ${d.status} ${JSON.stringify(d.body).slice(0, 300)}`);
  paidId = d.body.data.invoice.id;
  const inv = d.body.data.invoice;
  assert(inv.totalNetMinor === 17000 && inv.totalVatMinor === 4335 && inv.totalGrossMinor === 21335, `totals ${inv.totalNetMinor} ${inv.totalVatMinor} ${inv.totalGrossMinor}`);
  const sent = await rest(`/v1/finance/invoices/${paidId}/send`, alice.token, { body: { delivery_method: 'manual' } });
  assert(sent.status === 200 && sent.body.data.invoice.status === 'sent', `send ${sent.status} ${JSON.stringify(sent.body).slice(0, 300)}`);
  const paid = await rest(`/v1/finance/invoices/${paidId}/mark-paid`, alice.token, { body: {} });
  assert(paid.status === 200 && paid.body.data.invoice.status === 'paid', `pay ${paid.status}`);

  const vouchers = await rest('/v1/finance/vouchers?source=invoice', alice.token);
  const v = (vouchers.body.data.vouchers as Body[]).find((x) => x.invoiceId === paidId);
  assert(v && v.amountMinor === 21335, `the voucher keeps the money that moved: ${JSON.stringify(v)}`);
  assert(v.vatBreakdown.length === 1 && v.vatBreakdown[0].netMinor === 17000 && v.vatBreakdown[0].vatMinor === 4335, `the VAT is split: ${JSON.stringify(v.vatBreakdown)}`);

  const pnl = await rest(`/v1/finance/pnl?from=${MONTH}&to=${MONTH}`, alice.token);
  assert(pnl.status === 200, `pnl ${pnl.status}`);
  const rep = pnl.body.data.report;
  assert(rep.totalIncomeMinor === 17000, `the P&L income must be without VAT (17000), got ${rep.totalIncomeMinor}`);
  const line = (rep.income as Body[]).find((l) => l.source === 'invoice');
  assert(line && line.amountMinor === 17000 && line.count === 1, `the invoice line ${JSON.stringify(line)}`);
  assert(rep.vatPayableMinor === 4335, `the VAT payable is the VAT report's (4335), got ${rep.vatPayableMinor}`);
});

await test('2. an expense with VAT counts without VAT, and the result is net income less net expenses', async () => {
  const r = await rest('/v1/finance/vouchers', alice.token, {
    body: {
      date: new Date().toISOString().slice(0, 10), description: 'Työkalut', direction: 'expense', source: 'receipt', amount_minor: 6262,
      vat_breakdown: [{ vatCodeId: 'fi-std-2550', vatRateBp: 2550, netMinor: 4990, vatMinor: 1272 }], counterparty: 'Kauppa Oy',
    },
  });
  assert(r.status === 201, `voucher ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  const rep = (await rest(`/v1/finance/pnl?from=${MONTH}&to=${MONTH}`, alice.token)).body.data.report;
  assert(rep.totalExpenseMinor === 4990, `the P&L expense must be without VAT (4990), got ${rep.totalExpenseMinor}`);
  assert(rep.resultMinor === 17000 - 4990, `result ${rep.resultMinor}`);
  assert(rep.vatPayableMinor === 4335 - 1272, `VAT payable ${rep.vatPayableMinor}`);
});

await test('3. a voucher with no VAT breakdown counts its whole amount', async () => {
  const r = await rest('/v1/finance/vouchers', alice.token, {
    body: { date: new Date().toISOString().slice(0, 10), description: 'Vakuutuskorvaus', direction: 'income', source: 'manual', amount_minor: 1000, counterparty: 'Vakuutus Oy' },
  });
  assert(r.status === 201, `voucher ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  const rep = (await rest(`/v1/finance/pnl?from=${MONTH}&to=${MONTH}`, alice.token)).body.data.report;
  assert(rep.totalIncomeMinor === 18000, `income ${rep.totalIncomeMinor}`);
});

await test('4. the AI reads the same net figures through aimeat_finance_report', async () => {
  const pnl = await callTool(reader, 'aimeat_finance_report', { report: 'pnl', from: MONTH });
  assert(!pnl.isError && pnl.data.report.totalIncomeMinor === 18000 && pnl.data.report.totalExpenseMinor === 4990, `pnl ${pnl.text.slice(0, 300)}`);
});

await test('5. refusals: no finance:write marks nothing paid, no finance:read reads no report, bob reads nothing', async () => {
  const d = await rest('/v1/finance/invoices', alice.token, { body: { company_id: companyId, buyer: BUYER, lines: LINES } });
  const id = d.body.data.invoice.id as string;
  await rest(`/v1/finance/invoices/${id}/send`, alice.token, { body: { delivery_method: 'manual' } });
  const pay = await rest(`/v1/finance/invoices/${id}/mark-paid`, readOnlyToken, { body: {} });
  assert(pay.status === 403, `a read-only agent marked an invoice paid: ${pay.status}`);
  const still = await rest(`/v1/finance/invoices/${id}`, alice.token);
  assert(still.body.data.invoice.status === 'sent', `the invoice is ${still.body.data.invoice.status}`);
  const noRead = await rest(`/v1/finance/pnl?from=${MONTH}`, noFinanceToken);
  assert(noRead.status === 403, `an agent without finance:read read the P&L: ${noRead.status}`);
  const bobs = (await rest(`/v1/finance/pnl?from=${MONTH}`, bob.token)).body.data.report;
  assert(bobs.totalIncomeMinor === 0 && bobs.voucherCount === 0, `bob sees alice's books: ${JSON.stringify(bobs).slice(0, 200)}`);
  const cross = await rest(`/v1/finance/pnl?from=${MONTH}&owner=${alice.name}`, bob.token);
  assert(cross.status === 403, `bob read alice's P&L by name: ${cross.status}`);
});

console.log('\nA company\'s invoices this year');

await test('6. a company with no organism counts the invoices it sent this year (the Companies page strip)', async () => {
  // Two sent this year (tests 1 and 5) and one draft, which has no invoice date yet.
  await rest('/v1/finance/invoices', alice.token, { body: { company_id: companyId, buyer: BUYER, lines: LINES } });
  const r = await rest(`/v1/finance/invoices?company=${companyId}&from=${YEAR}-01-01&per_page=1`, alice.token);
  assert(r.status === 200, `list ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  assert(r.body.data.total === 2, `the company sent 2 invoices this year, the list says ${r.body.data.total}`);
  const all = await rest(`/v1/finance/invoices?company=${companyId}`, alice.token);
  assert(all.body.data.total === 3 && (all.body.data.invoices as Body[]).every((i) => i.seller.businessId === '1234567-1'), `with the draft: ${all.body.data.total}`);
});

await test('7. another company of the same owner counts none of them, and an invoice of its own', async () => {
  const none = await rest(`/v1/finance/invoices?company=${otherCompanyId}&from=${YEAR}-01-01&per_page=1`, alice.token);
  assert(none.status === 200 && none.body.data.total === 0, `the other company counts ${none.body.data.total}`);
  const d = await rest('/v1/finance/invoices', alice.token, { body: { company_id: otherCompanyId, buyer: BUYER, lines: LINES } });
  await rest(`/v1/finance/invoices/${d.body.data.invoice.id}/send`, alice.token, { body: { delivery_method: 'manual' } });
  const one = await rest(`/v1/finance/invoices?company=${otherCompanyId}&from=${YEAR}-01-01&per_page=1`, alice.token);
  assert(one.body.data.total === 1, `the other company sent 1, the list says ${one.body.data.total}`);
  const first = await rest(`/v1/finance/invoices?company=${companyId}&from=${YEAR}-01-01&per_page=1`, alice.token);
  assert(first.body.data.total === 2, `the first company still counts 2, got ${first.body.data.total}`);
});

await test('8. bob naming alice\'s company is refused as if it did not exist, and an agent without finance:read too', async () => {
  const r = await rest(`/v1/finance/invoices?company=${companyId}`, bob.token);
  assert(r.status === 404 && r.body.error?.code === 'COMPANY_NOT_FOUND', `bob ${r.status} ${JSON.stringify(r.body.error)}`);
  const agent = await rest(`/v1/finance/invoices?company=${companyId}`, noFinanceToken);
  assert(agent.status === 403, `an agent without finance:read listed invoices: ${agent.status}`);
});

finish();

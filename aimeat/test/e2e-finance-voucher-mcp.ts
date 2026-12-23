/**
 * @file test/e2e-finance-voucher-mcp.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A receipt booked from chat, end to end: aimeat_finance_voucher (mcp/finance.ts,
 *   services/finance/voucher-requests.ts) over the node MCP, the CLI handler and REST.
 *
 *   The path a person takes: "book this receipt". The AI stores the picture, shows the entry with a dry
 *   run, books it after the yes, and the VAT report and the profit and loss count it. A wrong entry is
 *   reversed, and the reports then read as if it had not been made.
 *
 *   The refusals, each followed by a read of the journal: an agent that only reads the books, another
 *   owner, VAT amounts that do not add up, a VAT that is not the code's, a code of another year, a
 *   company of another owner, a second reversal, and a locked fiscal year.
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (wish-kuitin-kirjaus-chatista-ja-maventan-oikea-tili).
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=finance-voucher-mcp
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, toolNames, type McpSession } from './helpers/mcp-session.js';
import { sameJson } from './helpers/same-json.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';

type Body = Record<string, any>;
const stamp = Date.now().toString(36).slice(-6);
const TODAY = new Date().toISOString().slice(0, 10);
const MONTH = TODAY.slice(0, 7);
const TOOL = 'aimeat_finance_voucher';

const rest = (path: string, token: string, body?: unknown) => json<Body>(path, {
  method: body === undefined ? 'GET' : 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

let alice = { name: '', token: '', ghii: '' };
let bob = { name: '', token: '', ghii: '' };
let agent = { token: '', gaii: '' };
let full: McpSession, readOnly: McpSession, bobSession: McpSession;
let receiptId = '';

/** The journal as another of alice's agents reads it: every check of what is stored goes through it. */
const journal = async (): Promise<Body[]> => (await callTool(readOnly, 'aimeat_finance_report', { report: 'vouchers', per_page: 200 })).data.vouchers;
const vat = async (): Promise<Body> => (await callTool(readOnly, 'aimeat_finance_report', { report: 'vat', from: MONTH })).data.report;
const pnl = async (): Promise<Body> => (await callTool(readOnly, 'aimeat_finance_report', { report: 'pnl', from: MONTH })).data.report;

/** A shop's receipt with two rates: 20.00 at 25.5 % and 11.35 at the other rate valid today (10 %). */
const RECEIPT = {
  action: 'book', date: TODAY, description: 'Toimistotarvikkeet ja lehti', direction: 'expense', amount_minor: 3135,
  counterparty: 'Kauppa Oy', payment_method: 'card',
  vat: [{ vatCodeId: 'fi-std-2550', grossMinor: 2000, vatMinor: 406 }, { vatCodeId: 'fi-red-1000', grossMinor: 1135 }],
};

console.log('\n=== AIMEAT receipt from chat E2E ===\n');

await test('Setup: alice with an agent that books and one that reads, and bob', async () => {
  alice = await registerOwner(BASE, `alice${stamp}`);
  bob = await registerOwner(BASE, `bob${stamp}`);
  const a = await makeAgent(BASE, alice, ['finance:read', 'finance:write', 'storage:write', 'storage:read']);
  agent = { token: a.token, gaii: (a as Body).gaii ?? '' };
  full = await openSession(BASE, a.token, 'voucher-full');
  readOnly = await openSession(BASE, (await makeAgent(BASE, alice, ['finance:read'])).token, 'voucher-read');
  bobSession = await openSession(BASE, (await makeAgent(BASE, bob, ['finance:read', 'finance:write'])).token, 'voucher-bob');
  assert((await journal()).length === 0, 'the books start empty');
});

await test('1. the tool is offered with finance:write and not without it', async () => {
  assert((await toolNames(full)).includes(TOOL), 'an agent with finance:write is not offered the tool');
  const r = await callTool(readOnly, 'aimeat_finance_voucher', RECEIPT);
  assert(r.isError && r.text.startsWith('SCOPE_DENIED'), `an agent that only reads books: ${r.text.slice(0, 200)}`);
  assert((await journal()).length === 0, 'a refused call booked');
});

await test('2. a dry run shows the entry with its VAT and stores nothing', async () => {
  const r = await callTool(full, 'aimeat_finance_voucher', { ...RECEIPT, dry_run: true, attachments: ['receipts/not-there.jpg'] });
  assert(!r.isError, r.text.slice(0, 300));
  assert(r.data.booked === false && r.data.voucher.id === undefined && r.data.voucher.voucherNumber === undefined, `booked on a dry run: ${r.text.slice(0, 300)}`);
  const rows = r.data.voucher.vatBreakdown as Body[];
  const std = rows.find(x => x.vatCodeId === 'fi-std-2550'), red = rows.find(x => x.vatCodeId === 'fi-red-1000');
  assert(std?.netMinor === 1594 && std.vatMinor === 406 && std.vatRateBp === 2550, `25.5 %: ${JSON.stringify(std)}`);
  assert(red?.netMinor === 1032 && red.vatMinor === 103, `10 %: ${JSON.stringify(red)}`);
  assert(JSON.stringify(r.data.files_not_found) === '["receipts/not-there.jpg"]' && r.data.possible_duplicates === undefined, `notes: ${r.text.slice(0, 400)}`);
  assert((await journal()).length === 0, 'the dry run stored a voucher');
  const years = await rest('/v1/finance/fiscal-years', alice.token);
  assert(years.body.data.fiscal_years.length === 0, 'the dry run made a fiscal year');
});

await test('3. the receipt is booked with its picture, and the owner opens the picture from the voucher', async () => {
  const bytes = Buffer.from(`receipt ${stamp}`);
  const up = await callTool(full, 'aimeat_storage_upload', { key: 'receipts/kuitti.txt', data_base64: bytes.toString('base64'), mime_type: 'text/plain' });
  assert(!up.isError, up.text.slice(0, 200));
  const r = await callTool(full, 'aimeat_finance_voucher', { ...RECEIPT, attachments: ['receipts/kuitti.txt'] });
  assert(!r.isError && r.data.booked === true && r.data.voucher.voucherNumber === 1, r.text.slice(0, 300));
  assert(r.data.books.company === null && r.data.companies_to_choose === undefined, 'an account with no company is asked to choose one');
  assert(r.data.files_not_found === undefined, `the agent's own file reads as missing: ${r.text.slice(0, 300)}`);
  receiptId = r.data.voucher.id;

  const read = await callTool(readOnly, 'aimeat_finance_report', { report: 'vouchers', per_page: 200 });
  const stored = (read.data.vouchers as Body[]).find(v => v.id === receiptId);
  assert(!read.isError && stored?.amountMinor === 3135 && stored.source === 'receipt' && stored.direction === 'expense' && stored.counterparty === 'Kauppa Oy' && stored.paymentMethod === 'card',
    `stored: ${JSON.stringify(stored).slice(0, 400)}`);
  // The file is the agent's own, so the voucher names its holder: the owner opens it with that reference alone.
  const ref = stored!.attachments[0] as string;
  assert(ref.endsWith('/receipts/kuitti.txt') && ref.includes(`#${alice.name}@`), `the reference is ${ref}`);
  const cut = ref.indexOf('/');
  const file = await fetch(`${BASE}/v1/pub/${encodeURIComponent(ref.slice(0, cut))}/${ref.slice(cut + 1)}`, { headers: { Authorization: `Bearer ${alice.token}` } });
  assert(file.status === 200 && await file.text() === bytes.toString(), `the owner opens the receipt: ${file.status}`);
});

await test('4. the VAT report and the profit and loss count the receipt', async () => {
  const v = await vat();
  assert(v.totalPurchasesVatMinor === 509 && v.totalSalesVatMinor === 0 && v.vatPayableMinor === -509, `VAT: ${JSON.stringify(v).slice(0, 400)}`);
  const p = await pnl();
  assert(p.totalExpenseMinor === 2626 && p.totalIncomeMinor === 0, `P&L: ${JSON.stringify(p).slice(0, 400)}`);
});

await test('5. the same receipt again is named as a possible duplicate before it is booked', async () => {
  const r = await callTool(full, 'aimeat_finance_voucher', { ...RECEIPT, dry_run: true });
  assert(r.data.possible_duplicates?.length === 1 && r.data.possible_duplicates[0].id === receiptId && r.data.possible_duplicates[0].voucherNumber === 1, r.text.slice(0, 400));
  const other = await callTool(full, 'aimeat_finance_voucher', { ...RECEIPT, amount_minor: 2000, vat: [{ vatCodeId: 'fi-std-2550', grossMinor: 2000 }], dry_run: true });
  assert(!other.isError && other.data.possible_duplicates === undefined, `another amount is no duplicate: ${other.text.slice(0, 300)}`);
});

await test('6. a receipt read wrong is refused with the reason, and nothing is stored', async () => {
  const cases: Array<[string, Body]> = [
    ['VAT_TOTAL_MISMATCH', { amount_minor: 3136 }],
    ['VAT_AMOUNT_MISMATCH', { vat: [{ vatCodeId: 'fi-std-2550', grossMinor: 3135, vatMinor: 509 }] }],
    ['VAT_CODE_NOT_VALID', { vat: [{ vatCodeId: 'fi-red-1400', grossMinor: 3135 }] }],
    ['VAT_CODE_UNKNOWN', { vat: [{ vatCodeId: 'fi-none', grossMinor: 3135 }] }],
  ];
  for (const [code, change] of cases) {
    const r = await callTool(full, 'aimeat_finance_voucher', { ...RECEIPT, ...change });
    assert(r.isError && r.text.startsWith(code), `${code}: ${r.text.slice(0, 200)}`);
  }
  // A wrong field is named: the MCP tool and the route word the refusal each in their own code.
  const shape = await callTool(full, 'aimeat_finance_voucher', { ...RECEIPT, vat: [{ vatCodeId: 'fi-std-2550', gross: 3135 }] });
  assert(shape.isError && shape.text.includes('grossMinor'), `a wrong field: ${shape.text.slice(0, 200)}`);
  const both = await rest('/v1/finance/vouchers', alice.token, {
    date: TODAY, description: 'both', direction: 'expense', source: 'receipt', amount_minor: 2000,
    vat: [{ vatCodeId: 'fi-std-2550', grossMinor: 2000 }], vat_breakdown: [{ vatCodeId: 'fi-std-2550', vatRateBp: 2550, netMinor: 1594, vatMinor: 406 }],
  });
  expectRefusal(both, 400, 'INVALID_VOUCHER');
  assert((await journal()).length === 1, 'a refused receipt was stored');
});

await test('7. the entry goes into the books of the company named, and never into another owner\'s', async () => {
  const org = await rest('/v1/organisms', alice.token, { name: `Acme ${stamp}`, description: 'books' });
  const orgId = org.body.data?.id ?? org.body.data?.organism?.id;
  const made = await rest('/v1/companies', alice.token, { name: `Acme ${stamp} Oy`, organism_id: orgId, business_id: '1234567-1' });
  assert(!!orgId && made.status === 201, `company ${made.status} ${JSON.stringify(made.body).slice(0, 200)}`);
  const companyId = made.body.data.company.id as string;
  const foreign = await callTool(bobSession, 'aimeat_finance_voucher', { ...RECEIPT, company_id: companyId });
  assert(foreign.isError && foreign.text.startsWith('NOT_FOUND'), `bob names alice's company: ${foreign.text.slice(0, 200)}`);
  expectRefusal(await rest('/v1/finance/vouchers', bob.token, { ...RECEIPT, action: undefined, source: 'receipt', company_id: companyId }), 404, 'NOT_FOUND');
  assert((await callTool(bobSession, 'aimeat_finance_report', { report: 'vouchers' })).data.total === 0, 'a refused booking went into bob\'s books');

  const r = await callTool(full, 'aimeat_finance_voucher', { action: 'book', date: TODAY, description: 'Yhtiön kulu', direction: 'expense', amount_minor: 1255, vat: [{ vatCodeId: 'fi-std-2550', grossMinor: 1255 }], company_id: companyId });
  assert(!r.isError && r.data.voucher.organismId === orgId, r.text.slice(0, 300));
  assert(r.data.books.company?.id === companyId && r.data.books.own_books === true && r.data.companies_to_choose === undefined, `whose books: ${JSON.stringify(r.data.books)}`);
  // No company named: the answer asks which one, and says the entry would go into alice's own books.
  const unnamed = await callTool(full, 'aimeat_finance_voucher', { ...RECEIPT, dry_run: true });
  assert(unnamed.data.books.company === null && unnamed.data.companies_to_choose?.length === 1 && unnamed.data.companies_to_choose[0].id === companyId, `which company: ${unnamed.text.slice(0, 600)}`);
  // A company with no organism keeps no books of its own, and the answer says so.
  const small = await rest('/v1/companies', alice.token, { name: `Pieni ${stamp} Oy`, business_id: '1234567-1' });
  const noBooks = await callTool(full, 'aimeat_finance_voucher', { ...RECEIPT, company_id: small.body.data.company.id, dry_run: true });
  assert(noBooks.data.books.company?.id === small.body.data.company.id && noBooks.data.books.own_books === false, `a company with no books: ${noBooks.text.slice(0, 600)}`);
  const own = await callTool(readOnly, 'aimeat_finance_report', { report: 'vouchers', company_id: companyId });
  assert(own.data.total === 1 && own.data.vouchers[0].id === r.data.voucher.id, `the company's journal: ${own.text.slice(0, 300)}`);
  const report = await callTool(readOnly, 'aimeat_finance_report', { report: 'pnl', from: MONTH, company_id: companyId });
  assert(report.data.report.totalExpenseMinor === 1000 && report.data.report.vatPayableMinor === -255, `one company's P&L counts its own VAT: ${report.text.slice(0, 400)}`);
  const undo = await callTool(full, 'aimeat_finance_voucher', { action: 'reverse', id: r.data.voucher.id, reason: 'test' });
  assert(!undo.isError, undo.text.slice(0, 200));
});

await test('8. a file is attached to a booked voucher, and another owner cannot attach or reverse', async () => {
  const mine = await callTool(full, 'aimeat_finance_voucher', { action: 'attach', id: receiptId, files: ['receipts/late.pdf'] });
  assert(!mine.isError && mine.data.files_not_found?.[0] === 'receipts/late.pdf' && mine.data.voucher.attachments.length === 2, mine.text.slice(0, 300));
  const before = await journal();
  for (const input of [{ action: 'attach', id: receiptId, files: ['x'] }, { action: 'reverse', id: receiptId, reason: 'not mine' }]) {
    const r = await callTool(bobSession, 'aimeat_finance_voucher', input);
    assert(r.isError && r.text.startsWith('NOT_FOUND'), `${input.action} by bob: ${r.text.slice(0, 200)}`);
  }
  const after = await journal();
  assert(sameJson(after, before), 'a refused call changed the journal');
  // A file of another account reads as not found, whether it exists or not.
  const probe = await callTool(bobSession, 'aimeat_finance_voucher', { ...RECEIPT, dry_run: true, attachments: [`${agent.gaii || `x#${alice.ghii}`}/receipts/kuitti.txt`] });
  assert(!probe.isError && probe.data.files_not_found?.length === 1, `bob learns which files alice holds: ${probe.text.slice(0, 300)}`);
});

await test('9. a wrong entry is reversed once, and the reports read as before it', async () => {
  const none = await callTool(full, 'aimeat_finance_voucher', { action: 'reverse', id: receiptId });
  assert(none.isError, 'a reversal without a reason went through');
  // Two requests at one moment: one reversal is stored.
  const both = await Promise.all([1, 2].map(() => callTool(full, 'aimeat_finance_voucher', { action: 'reverse', id: receiptId, reason: 'väärä summa' })));
  const stored = (await journal()).filter(v => v.reversesVoucherId === receiptId);
  assert(stored.length === 1 && both.some(r => !r.isError), `reversals stored: ${stored.length}, ${both.map(r => r.text.slice(0, 80)).join(' | ')}`);
  const again = await callTool(full, 'aimeat_finance_voucher', { action: 'reverse', id: receiptId, reason: 'uudestaan' });
  assert(again.isError && again.text.startsWith('ALREADY_REVERSED'), again.text.slice(0, 200));
  expectRefusal(await rest(`/v1/finance/vouchers/${receiptId}/reverse`, alice.token, { reason: 'uudestaan' }), 409, 'ALREADY_REVERSED');
  assert((await journal()).filter(v => v.reversesVoucherId === receiptId).length === 1, 'a second reversal was stored');

  const v = await vat();
  assert(v.totalPurchasesVatMinor === 0 && v.totalSalesVatMinor === 0, `a reversed purchase is no sale: ${JSON.stringify(v).slice(0, 500)}`);
  const p = await pnl();
  assert(p.totalExpenseMinor === 0 && p.totalIncomeMinor === 0, `P&L after the reversal: ${JSON.stringify(p).slice(0, 400)}`);
  const dry = await callTool(full, 'aimeat_finance_voucher', { ...RECEIPT, dry_run: true });
  assert(dry.data.possible_duplicates === undefined, 'a reversed voucher is still named as a duplicate');
});

await test('10. a paid credit note lowers the sales and is no purchase', async () => {
  const seller = { name: 'Alice Remontti Oy', businessId: '1234567-1', iban: 'FI2112345600000785' };
  const inv = async (input: Body) => {
    const r = await callTool(full, 'aimeat_finance_invoice', input);
    assert(!r.isError, `${input.action}: ${r.text.slice(0, 300)}`);
    return r.data.invoice as Body;
  };
  const draft = await inv({ action: 'draft', seller, buyer: { name: 'Virtanen Oy' }, lines: [{ description: 'Työ', quantityMilli: 1000, unit: 'h', unitPriceMinor: 10000, vatCodeId: 'fi-std-2550' }] });
  await inv({ action: 'send', id: draft.id, delivery_method: 'manual' });
  await inv({ action: 'mark_paid', id: draft.id });
  assert((await vat()).totalSalesVatMinor === 2550, 'the paid invoice is not in the sales');
  // A paid invoice is corrected with a credit note when the node lets it; its payment is what this case is about.
  const credit = await callTool(full, 'aimeat_finance_invoice', { action: 'credit_note', id: draft.id });
  assert(!credit.isError, credit.text.slice(0, 200));
  await inv({ action: 'send', id: credit.data.invoice.id, delivery_method: 'manual' });
  await inv({ action: 'mark_paid', id: credit.data.invoice.id });
  const v = await vat();
  assert(v.totalSalesVatMinor === 0 && v.totalPurchasesVatMinor === 0, `after the credit note: ${JSON.stringify(v).slice(0, 500)}`);
  const p = await pnl();
  assert(p.totalIncomeMinor === 0 && p.totalExpenseMinor === 0, `P&L after the credit note: ${JSON.stringify(p).slice(0, 400)}`);
});

await test('11. the CLI handler books, attaches and reverses on the node', async () => {
  const cli = CONNECT_CLI_TOOLS.find(t => t.name === TOOL);
  assert(!!cli, 'the tool is not on the CLI dispatch');
  const ctx = { client: new AimeatClient(BASE, agent.token), config: {} as never, agentPath: 'e2e' };
  const before = (await journal()).length;
  await cli!.handler(ctx, { ...RECEIPT, description: 'CLI-kuitti', dry_run: true });
  assert((await journal()).length === before, 'the CLI dry run stored a voucher');
  await cli!.handler(ctx, { ...RECEIPT, description: 'CLI-kuitti' });
  const mine = (await journal()).find(v => v.description === 'CLI-kuitti');
  assert(mine?.amountMinor === 3135 && mine.source === 'receipt' && mine.vatBreakdown.length === 2, `CLI voucher: ${JSON.stringify(mine).slice(0, 300)}`);
  await cli!.handler(ctx, { action: 'attach', id: mine!.id, files: ['receipts/kuitti.txt'] });
  assert((await journal()).find(v => v.id === mine!.id)?.attachments[0]?.endsWith('/receipts/kuitti.txt'), 'the CLI attach is not stored');
  await cli!.handler(ctx, { action: 'reverse', id: mine!.id, reason: 'CLI' });
  assert((await journal()).some(v => v.reversesVoucherId === mine!.id), 'the CLI reversal is not stored');
});

await test('12. a locked year refuses the entry, on a dry run too', async () => {
  const years = (await rest('/v1/finance/fiscal-years', alice.token)).body.data.fiscal_years as Body[];
  const year = years.find(y => y.organismId === null && y.startDate <= TODAY && TODAY <= y.endDate);
  const lock = await rest(`/v1/finance/fiscal-years/${year!.id}/lock`, alice.token, { locked: true });
  assert(lock.status === 200, `lock ${lock.status}`);
  const before = (await journal()).length;
  for (const dry_run of [true, false]) {
    const r = await callTool(full, 'aimeat_finance_voucher', { ...RECEIPT, dry_run });
    assert(r.isError && r.text.startsWith('FISCAL_YEAR_LOCKED'), `dry_run ${dry_run}: ${r.text.slice(0, 200)}`);
  }
  assert((await journal()).length === before, 'a locked year took a voucher');
});

finish();

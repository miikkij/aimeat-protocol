/**
 * @file test/e2e-finance-send-approval.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who sends an invoice and from which account, and the payment reminders job, on a
 *   node this suite boots (the e-invoice operator is a node setting read at start):
 *
 *   - A COMPANY'S OWN E-INVOICE ACCOUNT. With Maventa, a company may hold its own account id and
 *     key (stored encrypted, returned by no read). An e-invoice made as that company signs in with
 *     the company's account; without one it goes from the node's account. Against a fake Maventa
 *     that records what arrived.
 *   - PEPPOL FROM CHAT. An agent with finance:write drafts and sends an invoice to a buyer who has
 *     only a Peppol id over the MCP tool, and a personal access token with finance:write does the
 *     same over REST: both send at once, as before the approval setting existed.
 *   - "WAIT FOR MY APPROVAL". The owner may turn it on; then an agent's send answers 202
 *     waiting_for_owner, nothing reaches the operator, the owner is notified, and the owner sends or
 *     declines it. Only the owner in person changes the setting or declines.
 *   - THE PAYMENT REMINDERS JOB (core:payment-reminders). An overdue invoice gets one proposal however
 *     often the job runs; the owner is notified and no mail goes to the buyer. An agent's reminder
 *     send waits for the owner; the owner's send mails the buyer as the company.
 *
 *   Refusals: an agent without company:write, finance:write or outbound:send, the owner setting
 *   asked by an agent, and another owner on every write. The fake is not Maventa and proves nothing
 *   about the real service. An overdue invoice is made by moving its due date in storage, because no
 *   route moves a date into the past.
 * @version-history
 *   v1.3.0 — 2026-12-24 — 13 and 14: an approval covers the way of sending that was approved, on the invoice
 *     routes, the message route and both tools (Jouni, 2026-12-24).
 *   v1.2.0 — 2026-12-23 — 10c and 12: the approval names the text it approves; a reminder that did not go
 *     out is told and shown, and two sends at once mail one (security review portion 43).
 *   v1.1.0 — 2026-12-06 — 10b: the reminder settings are part of the finance settings (one record, PUT
 *     /v1/finance/settings, the old route a deprecated alias), and an earlier choice is kept.
 *   v1.0.1 — 2026-12-06 — The owner's setting is send_waits_for_owner (off by default); a malformed
 *     account id is a 400 of the contract or of the service.
 *   v1.0.0 — 2026-12-06 — Initial (NextGen 2026-12 #5 part two).
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-finance-send-approval
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { BASE, assert, finish, test } from './helpers/harness.js';
import { bootNode } from './helpers/boot-node.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner } from './helpers/owner-login.js';
import { startFakeSmtp } from './helpers/fake-smtp.js';
import { callTool, makeAgent, openSession, type McpSession } from './helpers/mcp-session.js';
import { runPaymentReminderJob } from '../src/services/payment-reminders/job.js';

type Body = Record<string, any>;

const NODE_ACCOUNT = '5f0e2a9c-1b7d-4c3e-9a41-0d2c6b8e7f10';
const NODE_KEY = 'node-user-key-CANARYn0d3';
const VENDOR_KEY = 'vendor-key-CANARYv3nd';
const OWN_ACCOUNT = '8d1c3b2a-4e5f-4a6b-9c7d-1e2f3a4b5c6d';
const OWN_KEY = 'company-user-key-CANARYc0mp';

// ── A fake Maventa: token, submit, status; it records which account signed in ──
const seen = { tokens: [] as Array<Record<string, string>>, invoices: [] as Array<{ fields: Record<string, string[]>; xml: string }> };
const readBody = (req: http.IncomingMessage): Promise<Buffer> => new Promise((r) => { const c: Buffer[] = []; req.on('data', (d) => c.push(d as Buffer)); req.on('end', () => r(Buffer.concat(c))); });
let nextId = 1;
const maventa = http.createServer((req, res) => {
  void (async () => {
    const send = (status: number, body: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    const raw = await readBody(req);
    if (req.method === 'POST' && req.url === '/oauth2/token') {
      const form = Object.fromEntries(new URLSearchParams(raw.toString('utf8')));
      seen.tokens.push(form);
      send(200, { access_token: `tok-${form.client_id}`, token_type: 'bearer', expires_in: 3600, scope: 'invoice:send' });
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/invoices') {
      const form = await new Response(raw, { headers: { 'content-type': String(req.headers['content-type']) } }).formData();
      const fields: Record<string, string[]> = {};
      let xml = '';
      for (const [k, v] of form.entries()) { if (typeof v === 'string') (fields[k] ??= []).push(v); else xml = await v.text(); }
      seen.invoices.push({ fields, xml });
      send(201, { id: `mav-${nextId++}`, status: 'PENDING' });
      return;
    }
    if (req.method === 'GET' && /^\/v1\/invoices\//.test(req.url ?? '')) { send(200, { status: 'PENDING' }); return; }
    send(404, { code: 'not_found', message: 'no such route', details: [] });
  })();
});
await new Promise<void>((r) => maventa.listen(0, '127.0.0.1', () => r()));
const MAVENTA = `http://127.0.0.1:${(maventa.address() as AddressInfo).port}`;

const SMTP_PORT = suitePort(32300, BASE);
const smtp = await startFakeSmtp({ port: SMTP_PORT });

console.log('\n=== AIMEAT finance: send approval, a company\'s account, payment reminders E2E ===\n');

const node = await bootNode({
  port: suitePort(32200, BASE), nodeId: 'aimeat-sendappr-001-e2e',
  configure: (c) => {
    c.finvoiceOperator = 'maventa';
    c.finvoiceOperatorUrl = MAVENTA;
    c.finvoiceOperatorApiKey = NODE_KEY;
    c.finvoiceMaventaCompanyId = NODE_ACCOUNT;
    c.finvoiceMaventaVendorKey = VENDOR_KEY;
    // The company's own mail server in the reminder test is this fake.
    c.companySmtpPrivateHosts = ['127.0.0.1'];
  },
});
const N = node.baseUrl;

const rest = async (path: string, token: string, opts: { body?: unknown; method?: string } = {}): Promise<{ status: number; body: Body }> => {
  const res = await fetch(`${N}${path}`, {
    method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
  });
  const text = await res.text();
  try { return { status: res.status, body: JSON.parse(text) as Body }; } catch { return { status: res.status, body: { _raw: text } }; }
};
const show = (r: { status: number; body: Body }): string => `${r.status} ${JSON.stringify(r.body).slice(0, 300)}`;

const stamp = Date.now().toString(36).slice(-6);
const PEPPOL_BUYER = { name: 'Carol Peppol Oy', peppolId: '0216:003734782098', email: `carol${stamp}@example.test` };
const LINES = [{ description: 'Asennustyö', quantityMilli: 2000, unit: 'h', unitPriceMinor: 8500, vatCodeId: 'fi-std-2550' }];

let alice = { name: '', token: '' };
let bob = { name: '', token: '' };
let full: McpSession;
let fullToken = '';
let readToken = '';
let noMailToken = '';
let patToken = '';
let companyId = '';

/** The owner's "wait for my approval" setting, through the route the page uses. */
const setWait = (on: boolean, token = alice.token) => rest('/v1/finance/settings', token, { method: 'PUT', body: { send_waits_for_owner: on } });
const notifications = async (): Promise<Body[]> => {
  const r = await rest('/v1/notifications', alice.token);
  return (r.body.data?.notifications ?? r.body.data?.items ?? []) as Body[];
};

await test('Setup: alice with a company, three agents and a token; bob', async () => {
  alice = await registerOwner(N, `alicesa${stamp}`);
  bob = await registerOwner(N, `bobsa${stamp}`);
  const made = await rest('/v1/companies', alice.token, {
    body: {
      name: `Alice Remontti ${stamp}`, business_id: '1234567-1', vat_id: 'FI12345671', street_address: 'Testikatu 1',
      postal_code: '02100', city: 'Espoo', iban: 'FI2112345600000785', bic: 'NDEAFIHH', email: `alice${stamp}@example.test`,
    },
  });
  assert(made.status === 201, `company ${show(made)}`);
  companyId = made.body.data.company.id;
  fullToken = (await makeAgent(N, alice, ['finance:read', 'finance:write', 'outbound:send', 'company:read', 'company:write'])).token;
  full = await openSession(N, fullToken, 'send-approval-agent');
  readToken = (await makeAgent(N, alice, ['finance:read', 'company:read'])).token;
  noMailToken = (await makeAgent(N, alice, ['finance:read', 'finance:write'])).token;
  const pat = await rest('/v1/access/tokens', alice.token, { body: { label: `invoicing ${stamp}`, scopes: ['finance:read', 'finance:write'] } });
  assert(pat.status === 201 && typeof pat.body.data.token === 'string', `token ${show(pat)}`);
  patToken = pat.body.data.token;
});

console.log('\nA company\'s own e-invoice account');

await test('1. a company without an account sends from the node\'s account, and says so', async () => {
  const r = await rest(`/v1/companies/${companyId}/einvoice-account`, alice.token);
  const a = r.body.data.account;
  assert(r.status === 200 && a.operator === 'maventa' && a.node_account === true && a.own_account_possible === true, show(r));
  assert(a.sends_from === 'node' && a.key_set === false && a.account_id === null, `account ${JSON.stringify(a)}`);
});

await test('2. the owner sets the company\'s account; no read returns the key; an agent without company:write and bob cannot', async () => {
  const noWrite = await rest(`/v1/companies/${companyId}/einvoice-account`, readToken, { method: 'PUT', body: { account_id: OWN_ACCOUNT, key: OWN_KEY } });
  assert(noWrite.status === 403, `an agent without company:write set the account: ${show(noWrite)}`);
  const cross = await rest(`/v1/companies/${companyId}/einvoice-account`, bob.token, { method: 'PUT', body: { account_id: OWN_ACCOUNT, key: OWN_KEY } });
  assert(cross.status === 404, `bob set alice's account: ${show(cross)}`);
  const bad = await rest(`/v1/companies/${companyId}/einvoice-account`, alice.token, { method: 'PUT', body: { account_id: 'not an id!' , key: OWN_KEY } });
  // Refused by the contract's pattern or by the service's own check: either way a 400, and nothing stored.
  assert(bad.status === 400, `a malformed id: ${show(bad)}`);
  assert((await rest(`/v1/companies/${companyId}/einvoice-account`, alice.token)).body.data.account.account_id === null, 'a refused id was stored');
  const noKey = await rest(`/v1/companies/${companyId}/einvoice-account`, alice.token, { method: 'PUT', body: { account_id: OWN_ACCOUNT } });
  assert(noKey.status === 400, `the first set without a key: ${show(noKey)}`);
  const set = await rest(`/v1/companies/${companyId}/einvoice-account`, alice.token, { method: 'PUT', body: { account_id: OWN_ACCOUNT, key: OWN_KEY } });
  assert(set.status === 200 && set.body.data.account.sends_from === 'company' && set.body.data.account.key_set === true, show(set));
  for (const r of [set, await rest(`/v1/companies/${companyId}/einvoice-account`, alice.token), await rest(`/v1/companies/${companyId}`, alice.token), await rest('/v1/companies', alice.token)]) {
    assert(!JSON.stringify(r.body).includes('CANARY'), `the key came back: ${JSON.stringify(r.body).slice(0, 200)}`);
  }
  assert((await rest(`/v1/companies/${companyId}/einvoice-account`, bob.token)).status === 404, 'bob read alice\'s account');
});

let chatInvoiceId = '';
await test('3. Peppol from chat: the agent drafts and sends at once, signed in with the company\'s own account', async () => {
  const before = seen.invoices.length;
  const d = await callTool(full, 'aimeat_finance_invoice', { action: 'draft', company_id: companyId, buyer: PEPPOL_BUYER, lines: LINES });
  assert(!d.isError && d.data.delivery.finvoice.ready === true, `draft ${d.text.slice(0, 300)}`);
  chatInvoiceId = d.data.invoice.id;
  const s = await callTool(full, 'aimeat_finance_invoice', { action: 'send', id: chatInvoiceId, delivery_method: 'finvoice' });
  assert(!s.isError && !s.data.waiting_for_owner && s.data.invoice.status === 'sent', `an agent with finance:write sends at once: ${s.text.slice(0, 300)}`);
  assert(seen.invoices.length === before + 1, 'the operator got nothing');
  const tok = seen.tokens.at(-1)!;
  assert(tok.client_id === OWN_ACCOUNT && tok.client_secret === OWN_KEY && tok.vendor_api_key === VENDOR_KEY, `signed in as ${tok.client_id}`);
  const call = seen.invoices.at(-1)!;
  assert(call.fields.recipient_eia?.[0] === PEPPOL_BUYER.peppolId && call.fields.recipient_operator?.[0] === 'PEPPOL', `recipient ${JSON.stringify(call.fields)}`);
  assert(!call.xml.includes('CANARY'), 'a key travelled in the document');
});

await test('4. a token with finance:write sends at once over REST too; without the company\'s account it goes from the node\'s', async () => {
  const removed = await rest(`/v1/companies/${companyId}/einvoice-account`, alice.token, { method: 'DELETE' });
  assert(removed.status === 200 && removed.body.data.account.sends_from === 'node' && removed.body.data.account.key_set === false, show(removed));
  const d = await rest('/v1/finance/invoices', patToken, { body: { company_id: companyId, buyer: PEPPOL_BUYER, lines: LINES } });
  assert(d.status === 201, `draft ${show(d)}`);
  const s = await rest(`/v1/finance/invoices/${d.body.data.invoice.id}/send`, patToken, { body: { delivery_method: 'finvoice' } });
  assert(s.status === 200 && s.body.data.invoice.status === 'sent', `a token with finance:write sends at once: ${show(s)}`);
  assert(seen.tokens.at(-1)!.client_id === NODE_ACCOUNT, `signed in as ${seen.tokens.at(-1)!.client_id}`);
});

console.log('\nWait for my approval');

let waitingId = '';
await test('5. only the owner in person turns on "wait for my approval"', async () => {
  const byAgent = await setWait(true, fullToken);
  assert(byAgent.status === 403, `an agent changed the owner's setting: ${show(byAgent)}`);
  const byPat = await setWait(true, patToken);
  assert(byPat.status === 403, `a token changed the owner's setting: ${show(byPat)}`);
  const bad = await rest('/v1/finance/settings', alice.token, { method: 'PUT', body: { send_waits_for_owner: 'yes' } });
  assert(bad.status === 400, `a malformed setting: ${show(bad)}`);
  const before = await rest('/v1/finance/settings', readToken);
  assert(before.status === 200 && before.body.data.settings.send_waits_for_owner === false, `the default reads ${show(before)}`);
  const on = await setWait(true);
  assert(on.status === 200, `owner ${show(on)}`);
  const read = await rest('/v1/finance/settings', readToken);
  assert(read.status === 200 && read.body.data.settings.send_waits_for_owner === true, `the setting reads ${show(read)}`);
});

await test('6. with it on, the agent\'s send waits: 202, still a draft, nothing to the operator, the owner is notified', async () => {
  const before = seen.invoices.length;
  const d = await callTool(full, 'aimeat_finance_invoice', { action: 'draft', company_id: companyId, buyer: PEPPOL_BUYER, lines: LINES });
  waitingId = d.data.invoice.id;
  const s = await rest(`/v1/finance/invoices/${waitingId}/send`, fullToken, { body: { delivery_method: 'finvoice' } });
  assert(s.status === 202 && s.body.data.sent === false && s.body.data.waiting_for_owner, `send ${show(s)}`);
  const viaTool = await callTool(full, 'aimeat_finance_invoice', { action: 'send', id: waitingId, delivery_method: 'finvoice' });
  assert(!viaTool.isError && viaTool.data.waiting_for_owner, `tool ${viaTool.text.slice(0, 200)}`);
  const inv = (await rest(`/v1/finance/invoices/${waitingId}`, alice.token)).body.data;
  assert(inv.invoice.status === 'draft' && inv.invoice.invoiceNumber === null && inv.send_request?.deliveryMethod === 'finvoice'
    && inv.send_request.kind === 'invoice' && inv.send_request.id === waitingId, `invoice ${JSON.stringify(inv).slice(0, 300)}`);
  assert(seen.invoices.length === before, 'a waiting send reached the operator');
  assert((await notifications()).some((n) => n.type === 'finance_send_request'), 'the owner was not notified');
});

await test('7. the agent cannot decline; bob cannot; the owner sends it and the request is gone', async () => {
  assert((await rest(`/v1/finance/invoices/${waitingId}/send-request`, fullToken, { method: 'DELETE' })).status === 403, 'an agent declined');
  assert((await rest(`/v1/finance/invoices/${waitingId}/send`, bob.token, { body: { delivery_method: 'finvoice' } })).status === 404, 'bob sent alice\'s invoice');
  const s = await rest(`/v1/finance/invoices/${waitingId}/send`, alice.token, { body: { delivery_method: 'finvoice' } });
  assert(s.status === 200 && s.body.data.invoice.status === 'sent', `owner ${show(s)}`);
  const list = await rest('/v1/finance/invoices?view=summary', alice.token);
  const row = (list.body.data.invoices as Body[]).find((i) => i.id === waitingId);
  assert(row && !row.sendRequest, `the request stayed: ${JSON.stringify(row)}`);
});

await test('8. the owner declines a waiting send: the draft stays and nothing is sent', async () => {
  const d = await rest('/v1/finance/invoices', fullToken, { body: { company_id: companyId, buyer: PEPPOL_BUYER, lines: LINES } });
  const id = d.body.data.invoice.id as string;
  assert((await rest(`/v1/finance/invoices/${id}/send`, fullToken, { body: { delivery_method: 'finvoice' } })).status === 202, 'the send must wait');
  const dec = await rest(`/v1/finance/invoices/${id}/send-request`, alice.token, { method: 'DELETE' });
  assert(dec.status === 200 && dec.body.data.declined === true, show(dec));
  const inv = (await rest(`/v1/finance/invoices/${id}`, alice.token)).body.data;
  assert(inv.invoice.status === 'draft' && !inv.send_request, `after the decline ${JSON.stringify(inv).slice(0, 200)}`);
  const off = await setWait(false);
  assert(off.status === 200, show(off));
});

console.log('\nPayment reminders');

let overdueId = '';
await test('9. the job proposes one reminder for an overdue invoice however often it runs, tells the owner, and mails no buyer', async () => {
  const smtpSet = await rest(`/v1/companies/${companyId}/smtp`, alice.token, { method: 'PUT', body: { host: '127.0.0.1', port: SMTP_PORT, from_address: `laskut${stamp}@example.test` } });
  assert(smtpSet.status === 200, `smtp ${show(smtpSet)}`);
  const d = await rest('/v1/finance/invoices', alice.token, { body: { company_id: companyId, buyer: { name: 'Bob Myöhässä Oy', email: `late${stamp}@example.test` }, lines: LINES } });
  overdueId = d.body.data.invoice.id;
  const s = await rest(`/v1/finance/invoices/${overdueId}/send`, alice.token, { body: { delivery_method: 'manual' } });
  assert(s.status === 200, `send ${show(s)}`);
  const past = new Date(Date.now() - 20 * 86_400_000).toISOString().slice(0, 10);
  await node.storage.setInvoiceStatus(overdueId, 'sent', { dueDate: past });
  smtp.clear();
  const first = await runPaymentReminderJob(node.storage, node.config);
  const second = await runPaymentReminderJob(node.storage, node.config);
  assert(first.proposed >= 1 && first.sent === 0 && second.proposed === 0, `job runs ${JSON.stringify(first)} ${JSON.stringify(second)}`);
  const r = await rest('/v1/finance/reminders', alice.token);
  const mine = (r.body.data.reminders as Body[]).filter((x) => (x.invoice?.id ?? x.invoiceId) === overdueId);
  assert(mine.length === 1 && (mine[0].reminder?.state ?? mine[0].state) === 'proposed', `reminders ${JSON.stringify(r.body.data).slice(0, 400)}`);
  assert(r.body.data.settings.auto_send === false, 'reminders must not go out on their own by default');
  assert((await notifications()).some((n) => n.type === 'finance_reminder_proposed'), 'the owner was not told');
  assert(smtp.mailTo(`late${stamp}@example.test`).length === 0, 'the job mailed the buyer');
});

await test('10. the agent writes the reminder; its send waits for the owner; an agent cannot let reminders go out on their own', async () => {
  const w = await callTool(full, 'aimeat_finance_invoice', { action: 'remind', id: overdueId, message: 'Hei, lasku on erääntynyt. Maksathan sen pian, kiitos.' });
  assert(!w.isError && w.data.reminder.writtenBy !== 'template', `remind ${w.text.slice(0, 300)}`);
  const s = await rest(`/v1/finance/reminders/${overdueId}/send`, fullToken, { method: 'POST' });
  assert(s.status === 202 && s.body.data.sent === false && s.body.data.waiting_for_owner, `agent send ${show(s)}`);
  const noMail = await rest(`/v1/finance/reminders/${overdueId}/send`, noMailToken, { method: 'POST' });
  assert(noMail.status === 403, `an agent without outbound:send: ${show(noMail)}`);
  const auto = await rest('/v1/finance/reminders/settings', fullToken, { method: 'PUT', body: { auto_send: true } });
  assert(auto.status === 403, `an agent switched on sending without approval: ${show(auto)}`);
  assert(smtp.mailTo(`late${stamp}@example.test`).length === 0, 'a waiting reminder was mailed');
});

await test('10b. the reminder settings are part of the finance settings: one record, one route, the old route an alias', async () => {
  const byAgent = await rest('/v1/finance/settings', fullToken, { method: 'PUT', body: { reminders_auto_send: true } });
  assert(byAgent.status === 403, `an agent let reminders go out on their own: ${show(byAgent)}`);
  const unknown = await rest('/v1/finance/settings', alice.token, { method: 'PUT', body: { reminders_whenever: true } });
  assert(unknown.status === 400, `an unknown setting: ${show(unknown)}`);
  const days = await rest('/v1/finance/settings', alice.token, { method: 'PUT', body: { reminders_after_days: 3 } });
  assert(days.status === 200 && days.body.data.settings.reminders_after_days === 3 && days.body.data.settings.send_waits_for_owner === false, `owner ${show(days)}`);
  const list = await rest('/v1/finance/reminders', alice.token);
  assert(list.body.data.settings.after_days === 3, `the reminders read the same setting: ${JSON.stringify(list.body.data.settings)}`);
  const alias = await rest('/v1/finance/reminders/settings', alice.token, { method: 'PUT', body: { after_days: 5 } });
  assert(alias.status === 200 && alias.body.data.settings.after_days === 5, `the deprecated route ${show(alias)}`);
  const read = await rest('/v1/finance/settings', readToken);
  assert(read.body.data.settings.reminders_after_days === 5 && read.body.data.settings.reminders_auto_send === false, `one record: ${show(read)}`);
  // An owner who chose reminder settings before they joined the finance settings keeps the choice.
  const carol = await registerOwner(N, `carolsa${stamp}`);
  const at = new Date().toISOString();
  await node.storage.setMemory({ key: 'finance.reminders', ownerGaii: carol.ghii, value: { settings: { propose: false, afterDays: 21, autoSend: false }, byInvoice: {} }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
  const before = (await rest('/v1/finance/settings', carol.token)).body.data.settings;
  assert(before.reminders_propose === false && before.reminders_after_days === 21, `the earlier choice is read: ${JSON.stringify(before)}`);
  const changed = (await rest('/v1/finance/settings', carol.token, { method: 'PUT', body: { send_waits_for_owner: true } })).body.data.settings;
  assert(changed.send_waits_for_owner === true && changed.reminders_propose === false && changed.reminders_after_days === 21, `the first write keeps it: ${JSON.stringify(changed)}`);
});

const reminderOf = async (id: string): Promise<Body> => {
  const r = await rest('/v1/finance/reminders', alice.token);
  return (r.body.data.reminders as Body[]).find((x) => x.invoice.id === id)?.reminder as Body;
};

// Security review portion 43, F-43cc347b92: the approval did not name the text that was sent.
await test('10c. the owner approves the text they read: a text the agent wrote since is not mailed', async () => {
  const read = await reminderOf(overdueId);
  assert(/^[0-9a-f]{64}$/.test(read.textHash), `the list names the text: ${JSON.stringify(read)}`);
  const w = await callTool(full, 'aimeat_finance_invoice', { action: 'remind', id: overdueId, message: 'Hei, lasku on erääntynyt. Uusi teksti, kiitos.' });
  assert(!w.isError && w.data.reminder.textHash !== read.textHash, `remind ${w.text.slice(0, 300)}`);
  const old = await rest(`/v1/finance/reminders/${overdueId}/send`, alice.token, { body: { text_hash: read.textHash } });
  assert(old.status === 409 && old.body.error.code === 'REMINDER_CHANGED', `the text of before ${show(old)}`);
  const bad = await rest(`/v1/finance/reminders/${overdueId}/send`, alice.token, { body: { text_hash: 'abc' } });
  assert(bad.status === 400 && bad.body.error.code === 'VALIDATION_ERROR', `a malformed hash ${show(bad)}`);
  assert(smtp.mailTo(`late${stamp}@example.test`).length === 0, 'a text the owner never read was mailed');
  assert((await reminderOf(overdueId)).state === 'proposed', 'the reminder must still wait');
});

await test('11. bob neither reads nor sends alice\'s reminder; the owner sends it as the company', async () => {
  const bobs = await rest('/v1/finance/reminders', bob.token);
  assert(!JSON.stringify(bobs.body).includes(overdueId), 'bob sees alice\'s reminder');
  const bobSend = await rest(`/v1/finance/reminders/${overdueId}/send`, bob.token, { method: 'POST' });
  assert(bobSend.status === 404, `bob ${show(bobSend)}`);
  const s = await rest(`/v1/finance/reminders/${overdueId}/send`, alice.token, { method: 'POST' });
  assert(s.status === 200 && s.body.data.sent === true, `owner ${show(s)}`);
  const mail = await smtp.waitForMail(`late${stamp}@example.test`, /erääntynyt/, 15_000);
  assert(/laskut/.test(mail.headers.from ?? ''), `from ${mail.headers.from}`);
  const again = await runPaymentReminderJob(node.storage, node.config);
  assert(again.proposed === 0, 'a sent reminder was proposed again at once');
});

// F-eb6f0abc04 and F-b5094a8d4d: a mail that did not go out was forgotten, and two presses mailed twice.
await test('12. a reminder of the node\'s own that did not go out is told, shown with its reason, and sent once when it is asked for', async () => {
  const buyer = `failed${stamp}@example.test`;
  const d = await rest('/v1/finance/invoices', alice.token, { body: { company_id: companyId, buyer: { name: 'Dave Hidas Oy', email: buyer }, lines: LINES } });
  const id = d.body.data.invoice.id as string;
  assert((await rest(`/v1/finance/invoices/${id}/send`, alice.token, { body: { delivery_method: 'manual' } })).status === 200, 'the invoice must be sent');
  await node.storage.setInvoiceStatus(id, 'sent', { dueDate: new Date(Date.now() - 20 * 86_400_000).toISOString().slice(0, 10) });
  const server = (port: number) => rest(`/v1/companies/${companyId}/smtp`, alice.token, { method: 'PUT', body: { host: '127.0.0.1', port, from_address: `laskut${stamp}@example.test` } });
  assert((await server(1)).status === 200, 'the company\'s mail server is one that does not answer');
  const on = await rest('/v1/finance/settings', alice.token, { method: 'PUT', body: { reminders_auto_send: true } });
  assert(on.status === 200 && on.body.data.settings.reminders_auto_send === true, `auto ${show(on)}`);
  const run = await runPaymentReminderJob(node.storage, node.config);
  assert(run.sent === 0 && run.proposed === 1, `the job ${JSON.stringify(run)}`);
  const shown = await reminderOf(id);
  assert(shown.state === 'proposed' && shown.failed?.code === 'SEND_FAILED' && shown.failed.message.length > 10, `the reason is shown: ${JSON.stringify(shown)}`);
  const number = d.body.data.invoice.invoiceNumber ?? (await rest(`/v1/finance/invoices/${id}`, alice.token)).body.data.invoice.invoiceNumber;
  const notice = (await notifications()).filter((n) => n.type === 'finance_reminder_failed');
  assert(notice.length === 1 && notice[0].title.includes(number), `told once: ${JSON.stringify(notice)}`);

  assert((await server(SMTP_PORT)).status === 200, 'the mail server answers again');
  const sends = await Promise.all([
    callTool(full, 'aimeat_finance_invoice', { action: 'send_reminder', id, text_hash: shown.textHash }).then((r) => (r.isError ? r.text : 'sent')),
    rest(`/v1/finance/reminders/${id}/send`, alice.token, { body: { text_hash: shown.textHash } }).then((r) => (r.status === 200 ? 'sent' : String(r.body.error?.code))),
  ]);
  assert(sends.filter((s) => s === 'sent').length === 1, `one of the two sends: ${JSON.stringify(sends)}`);
  assert(sends.some((s) => /REMINDER_BEING_SENT|NO_REMINDER/.test(s)), `the other is refused by name: ${JSON.stringify(sends)}`);
  await smtp.waitForMail(buyer, /eräpäivä/, 15_000);
  assert((await reminderOf(id)).state === 'sent', 'the round is sent');
  assert(smtp.mailTo(buyer).length === 1, `the customer got ${smtp.mailTo(buyer).length} mails`);
  const off = await rest('/v1/finance/settings', alice.token, { method: 'PUT', body: { reminders_auto_send: false } });
  assert(off.status === 200, show(off));
  const settings = await rest('/v1/finance/settings', alice.token);
  assert(settings.body.data.settings.reminders_auto_send === false, `the setting is off again ${show(settings)}`);
});

console.log('\nAn approval covers the way that was approved');

/** An invoice the owner sent the given way, with the setting on. */
const sentBy = async (way: 'finvoice' | 'email', buyerEmail: string): Promise<string> => {
  const d = await rest('/v1/finance/invoices', alice.token, { body: { company_id: companyId, buyer: { ...PEPPOL_BUYER, email: buyerEmail }, lines: LINES } });
  const id = d.body.data.invoice.id as string;
  const s = await rest(`/v1/finance/invoices/${id}/send`, alice.token, { body: { delivery_method: way } });
  assert(s.status === 200, `the owner's send ${show(s)}`);
  return id;
};
const rowOf = async (id: string): Promise<Body> =>
  ((await rest('/v1/finance/invoices?view=summary&per_page=100', alice.token)).body.data.invoices as Body[]).find((i) => i.id === id)!;

await test('13. approved by email: the agent mails it again without waiting, and its e-invoice waits for the owner', async () => {
  assert((await setWait(true)).status === 200, 'the setting must go on');
  const buyer = `ways${stamp}@example.test`;
  const id = await sentBy('email', buyer);
  assert((await rest(`/v1/finance/invoices/${id}/mail`, alice.token, { body: {} })).status === 200, 'the owner mails it');
  const again = await rest(`/v1/finance/invoices/${id}/mail`, fullToken, { body: {} });
  assert(again.status === 200 && !again.body.data.waiting_for_owner, `the same way must not wait: ${show(again)}`);
  await smtp.waitForMail(buyer, /./, 15_000);

  const before = seen.invoices.length;
  const told = (await notifications()).filter((n) => n.type === 'finance_send_request').length;
  const overRest = await rest(`/v1/finance/invoices/${id}/deliver-finvoice`, fullToken, { body: {} });
  assert(overRest.status === 202 && overRest.body.data.sent === false && overRest.body.data.waiting_for_owner.request.deliveryMethod === 'finvoice', `the other way ${show(overRest)}`);
  const viaTool = await callTool(full, 'aimeat_finance_invoice', { action: 'deliver', id });
  assert(!viaTool.isError && viaTool.data.sent === false && viaTool.data.waiting_for_owner, `the tool ${viaTool.text.slice(0, 300)}`);
  assert(seen.invoices.length === before, 'an e-invoice nobody approved reached the operator');
  assert((await rowOf(id)).sendRequest?.deliveryMethod === 'finvoice', 'the page must see what waits');
  assert((await notifications()).filter((n) => n.type === 'finance_send_request').length > told, 'the owner was not told');

  assert((await rest(`/v1/finance/invoices/${id}/deliver-finvoice`, bob.token, { body: {} })).status === 404, 'bob sent alice\'s invoice');
  assert((await rest(`/v1/finance/invoices/${id}/send-request`, fullToken, { method: 'DELETE' })).status === 403, 'an agent declined');
  const yes = await rest(`/v1/finance/invoices/${id}/deliver-finvoice`, alice.token, { body: {} });
  assert(yes.status === 200 && seen.invoices.length === before + 1, `the owner approves by sending ${show(yes)}`);
  assert(!(await rowOf(id)).sendRequest, 'the request stayed');
  const retry = await rest(`/v1/finance/invoices/${id}/deliver-finvoice`, fullToken, { body: { again: true } });
  assert(retry.status === 200 && seen.invoices.length === before + 2, `an approved way must not wait again: ${show(retry)}`);
});

await test('14. approved as an e-invoice: every mail of it by an agent waits, and the owner\'s yes or no settles it', async () => {
  const buyer = `mailway${stamp}@example.test`;
  const id = await sentBy('finvoice', buyer);
  const mail = await rest(`/v1/finance/invoices/${id}/mail`, fullToken, { body: {} });
  assert(mail.status === 202 && mail.body.data.sent === false && mail.body.data.waiting_for_owner.request.deliveryMethod === 'email', `mail ${show(mail)}`);
  const no = await rest(`/v1/finance/invoices/${id}/send-request`, alice.token, { method: 'DELETE' });
  assert(no.status === 200 && no.body.data.declined === true && (await rowOf(id)).status === 'sent', `the owner says no ${show(no)}`);

  // The general message route and tool attach the same invoice, so the same approval counts there.
  const contact = await rest('/v1/contacts', alice.token, { body: { name: 'Carol Peppol Oy', email: buyer } });
  assert(contact.status === 201, `contact ${show(contact)}`);
  const contactId = contact.body.data.contact_id as string;
  const message = { contact_id: contactId, kind: 'transactional', invoice_id: id };
  const direct = await rest('/v1/outbound/send', fullToken, { body: message });
  assert(direct.status === 403 && direct.body.error.code === 'INVOICE_APPROVAL_REQUIRED', `a message with the invoice ${show(direct)}`);
  const mailer = await openSession(N, (await makeAgent(N, alice, ['finance:read', 'outbound:send', 'connections:use'])).token, 'send-way-agent');
  const viaTool = await callTool(mailer, 'aimeat_mail_send', message);
  assert(viaTool.isError && /INVOICE_APPROVAL_REQUIRED/.test(viaTool.text), `the mail tool ${viaTool.text.slice(0, 300)}`);
  assert(smtp.mailTo(buyer).length === 0, 'a mail nobody approved left');
  assert((await rowOf(id)).sendRequest?.deliveryMethod === 'email', 'the mail must wait for the owner');

  const yes = await rest(`/v1/finance/invoices/${id}/mail`, alice.token, { body: {} });
  assert(yes.status === 200, `the owner mails it ${show(yes)}`);
  await smtp.waitForMail(buyer, /./, 15_000);
  const after = await rest(`/v1/finance/invoices/${id}/mail`, fullToken, { body: {} });
  assert(after.status === 200 && !after.body.data.waiting_for_owner, `the approved mail must not wait again: ${show(after)}`);
  const mails = smtp.mailTo(buyer).length;
  const asMessage = await rest('/v1/outbound/send', fullToken, { body: { ...message, company_id: companyId } });
  assert(asMessage.status === 200 && asMessage.body.data.status === 'sent', `the approval counts for a message too: ${show(asMessage)}`);
  assert(smtp.mailTo(buyer).length === mails + 1, 'the approved message did not reach the buyer');
  assert((await setWait(false)).status === 200, 'the setting must go off again');
});

await new Promise<void>((r) => node.server.close(() => r()));
await new Promise<void>((r) => maventa.close(() => r()));
await smtp.close();
finish();

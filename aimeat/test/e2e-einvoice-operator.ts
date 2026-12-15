/**
 * @file test/e2e-einvoice-operator.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The e-invoice operator code path (services/finance/finvoice-operator.ts) on a node this
 *   suite boots, because the operator is a node setting read at start and the shared test node runs
 *   the mock:
 *
 *   - NO OPERATOR, the shipped default. A draft says an e-invoice cannot be sent and what to do
 *     instead; the send is refused with 503 FINVOICE_OPERATOR_NOT_CONFIGURED while the invoice is
 *     still a draft, over REST and over the MCP tool; email and manual delivery still work.
 *   - MAVENTA against a fake server that speaks the three documented calls (POST /oauth2/token,
 *     POST /v1/invoices, GET /v1/invoices/{id}). The suite checks what the node sent: the token
 *     request's fields, the bearer token, the multipart fields and the Finvoice document, a Peppol
 *     recipient, and that paper and email delivery are switched off. Then the status mapping, a
 *     refusal whose body carries the account key (the key reaches neither the answer nor the invoice),
 *     the retry, and a refused sign-in.
 *   - MAVENTA with an incomplete account answers as no operator.
 *
 *   The fake is not Maventa: it holds this adapter to Maventa's public documentation, read on
 *   2026-12-05, and proves nothing about the real service.
 * @version-history
 *   2026-12-15 — Rule 2b: the retried delivery is read back with action delivery_status.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #5, wish-peppol-verkkolasku-chatista).
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-einvoice-operator
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { BASE, assert, finish, test } from './helpers/harness.js';
import { bootNode } from './helpers/boot-node.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpSession } from './helpers/mcp-session.js';

type Body = Record<string, any>;

const COMPANY_ID = '5f0e2a9c-1b7d-4c3e-9a41-0d2c6b8e7f10';
const USER_KEY = 'maventa-user-key-CANARYk3yQ9wZ7';
const VENDOR_KEY = 'maventa-vendor-key-CANARYv8Lm2Xp4';
const TOKEN = 'fake-access-token-1';

// ── A fake Maventa: the three documented calls, and a record of what arrived ──
interface TokenCall { contentType: string; form: Record<string, string> }
interface InvoiceCall { authorization: string; fields: Record<string, string[]>; fileName: string; fileType: string; xml: string }
const seen = { tokens: [] as TokenCall[], invoices: [] as InvoiceCall[], statusReads: [] as string[] };
const fake = { tokenStatus: 200, invoiceStatus: 201, invoiceRefusal: '', deliveryStatus: 'PENDING', nextId: 1 };

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve) => { const chunks: Buffer[] = []; req.on('data', (c) => chunks.push(c as Buffer)); req.on('end', () => resolve(Buffer.concat(chunks))); });
}

const maventa = http.createServer((req, res) => {
  void (async () => {
    const send = (status: number, body: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    const raw = await readBody(req);
    if (req.method === 'POST' && req.url === '/oauth2/token') {
      seen.tokens.push({ contentType: String(req.headers['content-type']), form: Object.fromEntries(new URLSearchParams(raw.toString('utf8'))) });
      if (fake.tokenStatus !== 200) { send(fake.tokenStatus, { code: 'invalid_client', message: `bad secret ${USER_KEY}`, details: [] }); return; }
      send(200, { access_token: TOKEN, token_type: 'bearer', expires_in: 3600, scope: 'invoice:send' });
      return;
    }
    if (req.headers.authorization !== `Bearer ${TOKEN}`) { send(401, { code: 'unauthorized', message: 'no token', details: [] }); return; }
    if (req.method === 'POST' && req.url === '/v1/invoices') {
      const form = await new Response(raw, { headers: { 'content-type': String(req.headers['content-type']) } }).formData();
      const fields: Record<string, string[]> = {};
      let fileName = '', fileType = '', xml = '';
      for (const [key, value] of form.entries()) {
        if (typeof value === 'string') { (fields[key] ??= []).push(value); continue; }
        fileName = value.name; fileType = value.type; xml = await value.text();
      }
      seen.invoices.push({ authorization: String(req.headers.authorization), fields, fileName, fileType, xml });
      if (fake.invoiceStatus !== 201) { send(fake.invoiceStatus, { code: 'invalid', message: fake.invoiceRefusal, details: [] }); return; }
      send(201, { id: `mav-${fake.nextId++}`, status: 'PENDING', number: 'n', destination: fields.recipient_operator?.[0] ?? 'EINVOICE' });
      return;
    }
    const one = /^\/v1\/invoices\/([^/?]+)$/.exec(req.url ?? '');
    if (req.method === 'GET' && one) {
      seen.statusReads.push(decodeURIComponent(one[1]!));
      send(200, { id: one[1], status: fake.deliveryStatus });
      return;
    }
    send(404, { code: 'not_found', message: 'no such route', details: [] });
  })();
});
await new Promise<void>((r) => maventa.listen(0, '127.0.0.1', () => r()));
const MAVENTA = `http://127.0.0.1:${(maventa.address() as AddressInfo).port}`;

console.log('\n=== AIMEAT e-invoice operator E2E ===\n');

// The node: no operator at start, the shipped default. The operator is switched on this running
// node's configuration between the phases, which is what a restart with the setting does.
const node = await bootNode({
  port: suitePort(32600, BASE), nodeId: 'aimeat-einvoice-001-e2e',
  configure: (c) => {
    c.finvoiceOperator = '';
    c.finvoiceOperatorUrl = MAVENTA;
    c.finvoiceOperatorApiKey = null;
    c.finvoiceMaventaCompanyId = null;
    c.finvoiceMaventaVendorKey = null;
  },
});
const N = node.baseUrl;

const rest = async (path: string, token: string, opts: { body?: unknown; method?: string } = {}): Promise<{ status: number; body: Body }> => {
  const res = await fetch(`${N}${path}`, {
    method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
  });
  return { status: res.status, body: await res.json() as Body };
};

const SELLER = {
  name: 'Alice Remontti Oy', businessId: '1234567-1', vatId: 'FI12345671',
  streetAddress: 'Testikatu 1', postalCode: '02100', city: 'Espoo', iban: 'FI2112345600000785', bic: 'NDEAFIHH',
};
const BUYER = { name: 'Bob Ostaja Oy', businessId: '7654321-9', email: 'laskut@bob.example', einvoiceAddress: '003776543219', einvoiceOperator: '003721291126' };
const LINES = [{ description: 'Asennustyö', quantityMilli: 2000, unit: 'h', unitPriceMinor: 8500, vatCodeId: 'fi-std-2550' }];

let alice = { name: '', token: '' };
let agent: McpSession;
const draft = async (buyer: Body = BUYER): Promise<Body> => {
  const r = await rest('/v1/finance/invoices', alice.token, { body: { seller: SELLER, buyer, lines: LINES } });
  assert(r.status === 201, `draft ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  return r.body.data;
};
const sendFinvoice = (id: string) => rest(`/v1/finance/invoices/${id}/send`, alice.token, { body: { delivery_method: 'finvoice' } });
const read = async (id: string): Promise<Body> => (await rest(`/v1/finance/invoices/${id}`, alice.token)).body.data.invoice;

await test('Setup: alice and her agent on a node with no e-invoice operator', async () => {
  alice = await registerOwner(N, `alice${Date.now().toString(36).slice(-6)}`);
  agent = await openSession(N, (await makeAgent(N, alice, ['finance:read', 'finance:write'])).token, 'einvoice-agent');
  assert(node.config.finvoiceOperator === '' && typeof agent.sessionId === 'string', 'the node must start with no operator and the agent with a session');
});

console.log('\nNo operator: the shipped default');

await test('1. a draft says an e-invoice cannot be sent, and what to do instead', async () => {
  const d = await draft();
  const f = d.delivery.finvoice;
  assert(f.ready === false && f.code === 'FINVOICE_OPERATOR_NOT_CONFIGURED', `delivery ${JSON.stringify(d.delivery)}`);
  assert(/no e-invoice operator/.test(f.reason) && /commerce\.finvoice_operator/.test(f.reason) && /by email/.test(f.reason), `reason: ${f.reason}`);
  assert(d.delivery.email.ready === true && d.delivery.manual.ready === true, 'email and manual must stay available');
});

await test('2. the send is refused with 503 while the invoice is still a draft, over REST and the tool', async () => {
  const d = await draft();
  const r = await sendFinvoice(d.invoice.id);
  assert(r.status === 503 && r.body.error?.code === 'FINVOICE_OPERATOR_NOT_CONFIGURED', `REST ${r.status} ${JSON.stringify(r.body.error)}`);
  assert(/by email/.test(r.body.error.message), `message: ${r.body.error.message}`);
  const t = await callTool(agent, 'aimeat_finance_invoice', { action: 'send', id: d.invoice.id, delivery_method: 'finvoice' });
  assert(t.isError && t.text.startsWith('FINVOICE_OPERATOR_NOT_CONFIGURED') && /by email/.test(t.text), `tool: ${t.text.slice(0, 300)}`);
  const inv = await read(d.invoice.id);
  assert(inv.status === 'draft' && inv.invoiceNumber === null, `the refused invoice is ${inv.status} ${inv.invoiceNumber}`);
  assert(seen.tokens.length === 0 && seen.invoices.length === 0, 'nothing may reach the operator address without an operator');

  // The same invoice then goes out by email, as the refusal said.
  const mail = await rest(`/v1/finance/invoices/${d.invoice.id}/send`, alice.token, { body: { delivery_method: 'email' } });
  assert(mail.status === 200 && mail.body.data.invoice.status === 'sent' && typeof mail.body.data.next === 'string', `email send ${mail.status} ${JSON.stringify(mail.body).slice(0, 300)}`);
});

await test('3. maventa selected with an incomplete account answers as no operator', async () => {
  node.config.finvoiceOperator = 'maventa';
  node.config.finvoiceMaventaCompanyId = COMPANY_ID;
  node.config.finvoiceOperatorApiKey = USER_KEY;
  const d = await draft();
  assert(d.delivery.finvoice.code === 'FINVOICE_OPERATOR_NOT_CONFIGURED', `without the vendor key: ${JSON.stringify(d.delivery.finvoice)}`);
  const r = await sendFinvoice(d.invoice.id);
  assert(r.status === 503 && (await read(d.invoice.id)).status === 'draft', `send ${r.status}`);
  assert(seen.tokens.length === 0, 'an incomplete account must not sign in');
});

console.log('\nMaventa, against a fake server');

let sentId = '';
await test('4. the send signs in and submits the Finvoice document as the documentation says', async () => {
  node.config.finvoiceMaventaVendorKey = VENDOR_KEY;
  const d = await draft();
  assert(d.delivery.finvoice.ready === true, `delivery ${JSON.stringify(d.delivery.finvoice)}`);
  const r = await sendFinvoice(d.invoice.id);
  assert(r.status === 200, `send ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  const inv = r.body.data.invoice;
  assert(inv.status === 'sent' && inv.operatorMessageId === 'mav-1' && inv.deliveryStatus === 'pending', `invoice ${inv.status} ${inv.operatorMessageId} ${inv.deliveryStatus}`);
  sentId = inv.id;

  const tok = seen.tokens.at(-1)!;
  assert(tok.contentType.startsWith('application/x-www-form-urlencoded'), `token content type ${tok.contentType}`);
  assert(tok.form.grant_type === 'client_credentials' && tok.form.client_id === COMPANY_ID && tok.form.client_secret === USER_KEY
    && tok.form.vendor_api_key === VENDOR_KEY && tok.form.scope === 'invoice:send', `token form ${JSON.stringify(Object.keys(tok.form))}`);

  const call = seen.invoices.at(-1)!;
  assert(call.authorization === `Bearer ${TOKEN}`, 'the invoice call must carry the token');
  assert(call.fields.format?.[0] === 'FINVOICE30', `format ${call.fields.format}`);
  assert(call.fields.recipient_eia?.[0] === BUYER.einvoiceAddress && call.fields.recipient_operator?.[0] === BUYER.einvoiceOperator, `recipient ${JSON.stringify(call.fields)}`);
  assert(JSON.stringify(call.fields['disabled_routes[]']) === '["print","email"]', `disabled routes ${JSON.stringify(call.fields['disabled_routes[]'])}`);
  assert(call.fileName === `finvoice-${inv.invoiceNumber}.xml` && call.fileType.startsWith('text/xml'), `file ${call.fileName} ${call.fileType}`);
  assert(call.xml.includes('<Finvoice Version="3.0">') && call.xml.includes(`<InvoiceNumber>${inv.invoiceNumber}</InvoiceNumber>`) && call.xml.includes('Bob Ostaja Oy'), 'the file must be this invoice as Finvoice 3.0');
  assert(!JSON.stringify(call.fields).includes(USER_KEY) && !call.xml.includes(USER_KEY), 'the account key must not travel in the invoice call');
});

await test('5. the delivery status follows PENDING, DELIVERED and FAILED', async () => {
  const refresh = async (): Promise<string> => {
    const r = await rest(`/v1/finance/invoices/${sentId}/refresh-delivery`, alice.token, { method: 'POST' });
    assert(r.status === 200, `refresh ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    return r.body.data.invoice.deliveryStatus as string;
  };
  fake.deliveryStatus = 'PENDING';
  assert(await refresh() === 'pending', 'PENDING must read pending');
  fake.deliveryStatus = 'DELIVERED';
  assert(await refresh() === 'delivered', 'DELIVERED must read delivered');
  assert(seen.statusReads.at(-1) === 'mav-1', `the status read named ${seen.statusReads.at(-1)}`);
  fake.deliveryStatus = 'FAILED';
  const viaTool = await callTool(agent, 'aimeat_finance_invoice', { action: 'delivery_status', id: sentId });
  assert(!viaTool.isError && viaTool.data.invoice.deliveryStatus === 'rejected', `FAILED must read rejected: ${viaTool.text.slice(0, 200)}`);
  fake.deliveryStatus = 'PENDING';
});

await test('6. a buyer with only a Peppol id goes over the Peppol network', async () => {
  const d = await draft({ name: 'Carol Peppol Oy', peppolId: '0216:003734782098' });
  const r = await sendFinvoice(d.invoice.id);
  assert(r.status === 200, `send ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  const call = seen.invoices.at(-1)!;
  assert(call.fields.recipient_eia?.[0] === '0216:003734782098' && call.fields.recipient_operator?.[0] === 'PEPPOL', `recipient ${JSON.stringify(call.fields)}`);
});

await test('7. a refusal that carries the account key reaches neither the sender nor the invoice, and the retry delivers', async () => {
  const d = await draft();
  fake.invoiceStatus = 422;
  fake.invoiceRefusal = `recipient not found; you sent client_secret=${USER_KEY}`;
  const r = await sendFinvoice(d.invoice.id);
  assert(r.status === 422 && r.body.error?.code === 'OPERATOR_REJECTED', `send ${r.status} ${JSON.stringify(r.body.error)}`);
  assert(!JSON.stringify(r.body).includes('CANARY') && !JSON.stringify(r.body).includes('recipient not found'), `the operator's words reached the sender: ${JSON.stringify(r.body)}`);
  const inv = await read(d.invoice.id);
  assert(inv.status === 'sent' && inv.operatorMessageId === null, `after a refused submission: ${inv.status}, ${inv.operatorMessageId}`);
  assert(r.body.error.message.includes(inv.invoiceNumber) && /deliver it again/.test(r.body.error.message), `message: ${r.body.error.message}`);

  fake.invoiceStatus = 201;
  const retry = await callTool(agent, 'aimeat_finance_invoice', { action: 'deliver', id: d.invoice.id });
  assert(!retry.isError && /^mav-\d+$/.test(retry.data.invoice.operatorMessageId), `retry: ${retry.text.slice(0, 300)}`);
  const status = await callTool(agent, 'aimeat_finance_invoice', { action: 'delivery_status', id: d.invoice.id });
  assert(!status.isError && status.text.includes(retry.data.invoice.operatorMessageId), `the stored delivery names the operator message: ${status.text.slice(0, 300)}`);
});

await test('8. a refused sign-in says so, without the account key', async () => {
  const d = await draft();
  fake.tokenStatus = 401;
  const r = await sendFinvoice(d.invoice.id);
  fake.tokenStatus = 200;
  assert(r.status === 422 && r.body.error?.code === 'OPERATOR_AUTH_FAILED', `send ${r.status} ${JSON.stringify(r.body.error)}`);
  assert(!JSON.stringify(r.body).includes('CANARY'), `the key reached the sender: ${JSON.stringify(r.body)}`);
});

await test('9. the invoice list does not hand out the account key', async () => {
  const list = await rest('/v1/finance/invoices', alice.token);
  assert(!JSON.stringify(list.body).includes('CANARY'), 'the key is in the invoice list');
});

await new Promise<void>((r) => node.server.close(() => r()));
await new Promise<void>((r) => maventa.close(() => r()));
finish();

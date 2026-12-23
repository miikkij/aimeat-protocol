/**
 * @file test/e2e-quote-to-payment.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description From a quote to a paid invoice, on a node this suite boots with its mail going to a
 *   fake SMTP server (the customer's acceptance link arrives by mail and is read from it):
 *
 *   - The owner drafts a quote titled with a letter outside Latin-1 and an emoji ("Šauna … 🛁");
 *     its PDF downloads under a name that says what it is, in the RFC 5987 form, and nothing answers
 *     500 for the title: not the owner's download, not the mailed attachment, not the PDF the
 *     customer opens through the link.
 *   - The owner sends it: it gets its number, the customer gets a mail with the PDF and a one-time
 *     link. Through the link the customer reads the offer, opens the PDF and accepts; the quote is
 *     accepted, an invoice draft is made, the owner is told. The invoice is sent and paid, and no
 *     payment reminder is proposed for it.
 *   - The link works once; a wrong token, a body with anything but the token, a link replaced by a
 *     new mail and an expired quote answer the same 404 LINK_NOT_VALID; after ten wrong tokens the
 *     request answers 429 TOO_MANY_TRIES, to its right token too (the wrong-code limit). The limit
 *     test is last, because the window
 *     also counts per client address and every request here comes from one address.
 *
 *   Refusals: an agent without outbound:send cannot send or mail a quote, an agent with only
 *   finance:read cannot draft, an agent's send waits while the owner wants to approve sends, and
 *   another owner reads and changes nothing. A quote expires by moving its valid-until date in
 *   storage, because no route moves a date into the past.
 * @version-history
 *   2026-12-23 — 10b: a quote of a company outside the VAT register, from the draft to the customer's acceptance.
 *   v1.1.0 — 2026-12-06 — 3: a quote's waiting send is in the one store of waiting sends (kind "quote"),
 *     and the owner declines it; an agent cannot.
 *   v1.0.1 — 2026-12-06 — The owner's setting is send_waits_for_owner.
 *   v1.0.0 — 2026-12-06 — Initial (NextGen 2026-12 #10).
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-quote-to-payment
import { BASE, assert, finish, test } from './helpers/harness.js';
import { bootNode } from './helpers/boot-node.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner } from './helpers/owner-login.js';
import { startFakeSmtp, type ParsedMail } from './helpers/fake-smtp.js';
import { callTool, makeAgent, openSession, type McpSession } from './helpers/mcp-session.js';

type Body = Record<string, any>;

const SMTP_PORT = suitePort(32300, BASE);
const smtp = await startFakeSmtp({ port: SMTP_PORT });

console.log('\n=== AIMEAT quote to payment E2E ===\n');

const node = await bootNode({
  port: suitePort(32200, BASE), nodeId: 'aimeat-quotepay-001-e2e',
  configure: (c) => { c.companySmtpPrivateHosts = ['127.0.0.1']; },
});
const N = node.baseUrl;

const call = async (path: string, token: string | null, opts: { body?: unknown; method?: string } = {}): Promise<{ status: number; body: Body; headers: Headers; bytes: Buffer }> => {
  const res = await fetch(`${N}${path}`, {
    method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
  });
  const bytes = Buffer.from(await res.arrayBuffer());
  let body: Body = {};
  if ((res.headers.get('content-type') ?? '').includes('json')) { try { body = JSON.parse(bytes.toString('utf8')) as Body; } catch { /* not json */ } }
  return { status: res.status, body, headers: res.headers, bytes };
};
const show = (r: { status: number; body: Body }): string => `${r.status} ${JSON.stringify(r.body).slice(0, 300)}`;

const stamp = Date.now().toString(36).slice(-6);
const TITLE = 'Šaunan remontti 🛁';
const BUYER = (n: string) => ({ name: `Bob Asiakas ${n}`, email: `bob${n}${stamp}@example.test` });
const LINES = [{ description: 'Paneelityö', quantityMilli: 8000, unit: 'h', unitPriceMinor: 6500, vatCodeId: 'fi-std-2550' }];

let alice = { name: '', token: '' };
let bob = { name: '', token: '' };
let agent: McpSession;
let fullToken = '';
let noMailToken = '';
let readToken = '';
let companyId = '';

/** The acceptance link a mail carries: the request id and the token after #t=. */
function linkOf(mail: ParsedMail): { id: string; token: string } {
  const m = /\/v1\/sign-link\?request=([^#\s]+)#t=([A-Za-z0-9_-]+)/.exec(mail.text);
  assert(m, `no link in the mail: ${mail.text.slice(0, 400)}`);
  return { id: decodeURIComponent(m[1]!), token: m[2]! };
}
const link = (l: { id: string }, what: 'card' | 'document' | 'sign', body: unknown) => call(`/v1/docsign/link/${encodeURIComponent(l.id)}/${what}`, null, { body });
const draftQuote = async (n: string, title = TITLE): Promise<Body> => {
  const r = await call('/v1/finance/quotes', alice.token, { body: { company_id: companyId, buyer: BUYER(n), title, lines: LINES, valid_days: 14 } });
  assert(r.status === 201, `draft ${show(r)}`);
  return r.body.data.quote;
};
const sendAndRead = async (q: Body, n: string): Promise<{ id: string; token: string }> => {
  const s = await call(`/v1/finance/quotes/${q.id}/send`, alice.token, { body: {} });
  assert(s.status === 200 && s.body.data.quote.status === 'sent' && s.body.data.mail?.sent === true, `send ${show(s)}`);
  return linkOf(await smtp.waitForMail(BUYER(n).email, /sign-link/, 15_000));
};

await test('Setup: alice with a company that mails from its own server, three agents; bob', async () => {
  alice = await registerOwner(N, `aliceqp${stamp}`);
  bob = await registerOwner(N, `bobqp${stamp}`);
  const made = await call('/v1/companies', alice.token, {
    body: { name: 'Alice Remontti Oy', business_id: '1234567-1', street_address: 'Testikatu 1', postal_code: '02100', city: 'Espoo', iban: 'FI2112345600000785', email: `alice${stamp}@example.test` },
  });
  assert(made.status === 201, `company ${show(made)}`);
  companyId = made.body.data.company.id;
  const smtpSet = await call(`/v1/companies/${companyId}/smtp`, alice.token, { method: 'PUT', body: { host: '127.0.0.1', port: SMTP_PORT, from_address: `tarjoukset${stamp}@example.test`, from_name: 'Alice Remontti Oy' } });
  assert(smtpSet.status === 200, `smtp ${show(smtpSet)}`);
  fullToken = (await makeAgent(N, alice, ['finance:read', 'finance:write', 'outbound:send'])).token;
  agent = await openSession(N, fullToken, 'quote-agent');
  noMailToken = (await makeAgent(N, alice, ['finance:read', 'finance:write'])).token;
  readToken = (await makeAgent(N, alice, ['finance:read'])).token;
});

let quote: Body = {};
await test('1. a draft titled "Šaunan remontti 🛁" downloads as a PDF named for what it is', async () => {
  quote = await draftQuote('a');
  assert(quote.status === 'draft' && quote.quoteNumber === null && quote.totalGrossMinor === 65260, `quote ${JSON.stringify(quote).slice(0, 200)}`);
  const pdf = await call(`/v1/finance/quotes/${quote.id}/pdf`, alice.token);
  assert(pdf.status === 200 && pdf.headers.get('content-type') === 'application/pdf' && pdf.bytes.subarray(0, 5).toString() === '%PDF-', `pdf ${pdf.status} ${pdf.headers.get('content-type')}`);
  const cd = pdf.headers.get('content-disposition') ?? '';
  assert(cd.startsWith('attachment;') && /filename\*=UTF-8''Tarjousluonnos%20%C5%A0aunan%20remontti/.test(cd), `content-disposition ${cd}`);
});

await test('2. refusals: no finance:write drafts nothing, no outbound:send sends nothing, bob sees nothing', async () => {
  const noDraft = await call('/v1/finance/quotes', readToken, { body: { company_id: companyId, buyer: BUYER('x'), title: 'Ei näin', lines: LINES } });
  assert(noDraft.status === 403, `a read-only agent drafted: ${show(noDraft)}`);
  const noSend = await call(`/v1/finance/quotes/${quote.id}/send`, noMailToken, { body: {} });
  assert(noSend.status === 403, `an agent without outbound:send sent: ${show(noSend)}`);
  const viaTool = await callTool(await openSession(N, noMailToken, 'quote-nomail'), 'aimeat_finance_invoice', { action: 'send', kind: 'quote', id: quote.id });
  assert(viaTool.isError && /SCOPE_DENIED/.test(viaTool.text), `tool ${viaTool.text.slice(0, 200)}`);
  for (const [path, method] of [[`/v1/finance/quotes/${quote.id}`, 'GET'], [`/v1/finance/quotes/${quote.id}/pdf`, 'GET'], [`/v1/finance/quotes/${quote.id}/send`, 'POST'], [`/v1/finance/quotes/${quote.id}`, 'DELETE']] as const) {
    const r = await call(path, bob.token, method === 'POST' ? { body: {} } : { method });
    assert(r.status === 404, `bob ${method} ${path}: ${r.status}`);
  }
  assert((await call(`/v1/finance/quotes/${quote.id}`, alice.token)).body.data.quote.status === 'draft', 'a refused send changed the quote');
});

await test('3. while the owner approves sends, the agent\'s send waits; the agent drafts over MCP', async () => {
  const on = await call('/v1/finance/settings', alice.token, { method: 'PUT', body: { send_waits_for_owner: true } });
  assert(on.status === 200, show(on));
  const d = await callTool(agent, 'aimeat_finance_invoice', { action: 'draft', kind: 'quote', company_id: companyId, buyer: BUYER('m'), title: 'Terassi', lines: LINES });
  assert(!d.isError && d.data.quote.status === 'draft', `draft ${d.text.slice(0, 300)}`);
  const s = await callTool(agent, 'aimeat_finance_invoice', { action: 'send', kind: 'quote', id: d.data.quote.id });
  assert(!s.isError && s.data.waiting_for_owner && s.data.quote.status === 'draft', `send ${s.text.slice(0, 300)}`);
  assert(smtp.mailTo(BUYER('m').email).length === 0, 'a waiting quote was mailed');
  // The waiting send is kept with the invoices' (one store), and the quote list says who asked.
  const row = ((await call('/v1/finance/quotes', alice.token)).body.data.quotes as Body[]).find((q) => q.id === d.data.quote.id);
  assert(row?.sendRequest?.kind === 'quote' && row.sendRequest.id === d.data.quote.id && typeof row.sendRequest.requestedBy === 'string', `the list row ${JSON.stringify(row)}`);
  assert((await call(`/v1/finance/quotes/${d.data.quote.id}/send-request`, fullToken, { method: 'DELETE' })).status === 403, 'an agent declined');
  const dec = await call(`/v1/finance/quotes/${d.data.quote.id}/send-request`, alice.token, { method: 'DELETE' });
  assert(dec.status === 200 && dec.body.data.declined === true, `decline ${show(dec)}`);
  const after = ((await call('/v1/finance/quotes', alice.token)).body.data.quotes as Body[]).find((q) => q.id === d.data.quote.id);
  assert(after && after.status === 'draft' && after.sendRequest === null, `after the decline ${JSON.stringify(after)}`);
});

let acceptLink = { id: '', token: '' };
await test('4. the owner sends: a number, a mail with the PDF and a link; the customer reads the offer and the PDF', async () => {
  acceptLink = await sendAndRead(quote, 'a');
  const mail = smtp.mailTo(BUYER('a').email).at(-1)!;
  const att = mail.attachments.find((a) => a.contentType.startsWith('application/pdf'));
  assert(att && att.content.subarray(0, 5).toString() === '%PDF-' && /Tarjous/.test(att.filename), `attachment ${att?.filename} ${att?.contentType}`);
  assert(/tarjoukset/.test(mail.headers.from ?? ''), `from ${mail.headers.from}`);
  const sent = (await call(`/v1/finance/quotes/${quote.id}`, alice.token)).body.data.quote;
  assert(sent.status === 'sent' && /^T-\d{4}$/.test(sent.quoteNumber) && sent.mailed === true, `quote ${JSON.stringify(sent).slice(0, 200)}`);
  const pdf = await call(`/v1/finance/quotes/${quote.id}/pdf`, alice.token);
  assert(pdf.status === 200 && new RegExp(`filename\\*=UTF-8''Tarjous%20${sent.quoteNumber}%20%C5%A0aunan`).test(pdf.headers.get('content-disposition') ?? ''), `sent pdf ${pdf.headers.get('content-disposition')}`);

  const card = await link(acceptLink, 'card', { token: acceptLink.token });
  assert(card.status === 200 && card.body.data.quote.title === TITLE && card.body.data.quote.totalGrossMinor === 65260, `card ${show(card)}`);
  assert(!JSON.stringify(card.body).includes(alice.name), 'the offer view names the owner\'s account');
  const doc = await link(acceptLink, 'document', { token: acceptLink.token });
  assert(doc.status === 200 && doc.bytes.subarray(0, 5).toString() === '%PDF-', `the customer's PDF of a quote titled with Š and an emoji: ${doc.status}`);
  assert(/filename\*=UTF-8''Tarjous/.test(doc.headers.get('content-disposition') ?? ''), `customer pdf ${doc.headers.get('content-disposition')}`);
});

await test('5. a wrong token and a body with anything but the token open nothing, the same way', async () => {
  const wrong = await link(acceptLink, 'card', { token: 'x'.repeat(43) });
  assert(wrong.status === 404 && wrong.body.error?.code === 'LINK_NOT_VALID', `wrong ${show(wrong)}`);
  const extra = await link(acceptLink, 'sign', { token: acceptLink.token, email: 'mallory@example.test' });
  assert(extra.status === 404 && extra.body.error?.code === 'LINK_NOT_VALID', `extra field ${show(extra)}`);
  assert((await call(`/v1/finance/quotes/${quote.id}`, alice.token)).body.data.quote.status === 'sent', 'a refused link changed the quote');
});

let invoiceId = '';
await test('6. the customer accepts: the quote is accepted, an invoice draft is made, the owner is told', async () => {
  const s = await link(acceptLink, 'sign', { token: acceptLink.token });
  assert(s.status === 200 && s.body.data.accepted.method === 'link' && s.body.data.accepted.email === BUYER('a').email && s.body.data.quote.status === 'accepted', `sign ${show(s)}`);
  const read = (await call(`/v1/finance/quotes/${quote.id}`, alice.token)).body.data;
  const q = read.quote;
  assert(q.status === 'accepted' && q.acceptance?.email === BUYER('a').email && q.acceptance?.method === 'link', `quote ${JSON.stringify(q).slice(0, 300)}`);
  assert(read.invoice?.status === 'draft' && read.invoice.id === q.invoiceId, `invoice ref ${JSON.stringify(read.invoice)}`);
  invoiceId = q.invoiceId;
  const inv = (await call(`/v1/finance/invoices/${invoiceId}`, alice.token)).body.data.invoice;
  assert(inv.totalGrossMinor === 65260 && inv.buyer.email === BUYER('a').email, `invoice ${JSON.stringify(inv).slice(0, 200)}`);
  const again = await callTool(agent, 'aimeat_finance_invoice', { action: 'to_invoice', id: quote.id });
  assert(!again.isError && again.data.created === false && again.data.invoice.id === invoiceId, `a second invoice: ${again.text.slice(0, 200)}`);
  const notes = (await call('/v1/notifications', alice.token)).body;
  assert(JSON.stringify(notes).includes('finance_quote_accepted'), 'the owner was not told');
});

await test('7. the used link opens nothing any more', async () => {
  for (const what of ['sign', 'card'] as const) {
    const r = await link(acceptLink, what, { token: acceptLink.token });
    assert(r.status === 404 && r.body.error?.code === 'LINK_NOT_VALID', `used link ${what}: ${show(r)}`);
  }
});

await test('8. the invoice is sent and paid, and no payment reminder is proposed for it', async () => {
  const s = await call(`/v1/finance/invoices/${invoiceId}/send`, alice.token, { body: { delivery_method: 'manual' } });
  assert(s.status === 200 && s.body.data.invoice.status === 'sent', `send ${show(s)}`);
  const p = await call(`/v1/finance/invoices/${invoiceId}/mark-paid`, alice.token, { body: {} });
  assert(p.status === 200 && p.body.data.invoice.status === 'paid', `pay ${show(p)}`);
  const r = await call('/v1/finance/reminders', alice.token);
  assert(r.status === 200 && !JSON.stringify(r.body.data.reminders).includes(invoiceId), `reminders ${show(r)}`);
});

await test('9. an expired quote cannot be accepted, and nothing is sealed', async () => {
  const q = await draftQuote('e', 'Katto');
  const l = await sendAndRead(q, 'e');
  const row = (await node.storage.getQuote(q.id))!;
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  assert(await node.storage.updateQuote({ ...row, validUntil: yesterday }, row.version), 'the quote could not be moved back');
  const s = await link(l, 'sign', { token: l.token });
  assert(s.status === 404 && s.body.error?.code === 'LINK_NOT_VALID', `expired ${show(s)}`);
  const read = (await call(`/v1/finance/quotes/${q.id}`, alice.token)).body.data;
  assert(read.quote.status === 'expired' && read.quote.acceptance === null && read.quote.invoiceId === null && !read.invoice, `quote ${JSON.stringify(read).slice(0, 300)}`);
});

await test('10. mailing the quote again replaces its link: the old one opens nothing, the new one opens the offer', async () => {
  const q = await draftQuote('r', 'Ikkunat');
  const first = await sendAndRead(q, 'r');
  smtp.clear();
  const noMail = await call(`/v1/finance/quotes/${q.id}/mail`, noMailToken, { body: {} });
  assert(noMail.status === 403, `an agent without outbound:send mailed: ${show(noMail)}`);
  const m = await call(`/v1/finance/quotes/${q.id}/mail`, alice.token, { body: {} });
  assert(m.status === 200 && m.body.data.mail?.sent === true, `mail ${show(m)}`);
  const second = linkOf(await smtp.waitForMail(BUYER('r').email, /sign-link/, 15_000));
  assert(second.token !== first.token, 'the new mail carries the old token');
  assert((await link(first, 'card', { token: first.token })).status === 404, 'the replaced link still opens');
  assert((await link(second, 'card', { token: second.token })).status === 200, 'the new link does not open');
});

await test('10b. a company outside the VAT register: the mail and the page show one price and no VAT, and the invoice follows', async () => {
  const made = await call('/v1/companies', alice.token, { body: { name: 'Alice Pihatyöt', business_id: '2345678-0', iban: 'FI2112345600000785', vat_status: 'not_registered' } });
  assert(made.status === 201 && made.body.data.company.vatStatus === 'not_registered', `company ${show(made)}`);
  const id = made.body.data.company.id as string;
  const smtpSet = await call(`/v1/companies/${id}/smtp`, alice.token, { method: 'PUT', body: { host: '127.0.0.1', port: SMTP_PORT, from_address: `piha${stamp}@example.test`, from_name: 'Alice Pihatyöt' } });
  assert(smtpSet.status === 200, `smtp ${show(smtpSet)}`);
  const body = { company_id: id, buyer: BUYER('piha'), title: 'Pihan kevättyöt', lines: LINES };
  const taxed = await call('/v1/finance/quotes', alice.token, { body });
  assert(taxed.status === 422 && taxed.body.error?.code === 'SELLER_NOT_VAT_REGISTERED', `a rate ${show(taxed)}`);
  const draft = await call('/v1/finance/quotes', alice.token, { body: { ...body, lines: LINES.map((l) => ({ ...l, vatCodeId: 'fi-exempt' })) } });
  assert(draft.status === 201 && draft.body.data.quote.totalGrossMinor === 52000, `draft ${show(draft)}`);
  const l = await sendAndRead(draft.body.data.quote, 'piha');
  const mail = smtp.mailTo(BUYER('piha').email).at(-1)!;
  assert(/520,00/.test(mail.text) && !/ALV/.test(mail.text), `mail ${mail.text.slice(0, 300)}`);
  const card = await link(l, 'card', { token: l.token });
  assert(card.status === 200 && card.body.data.quote.seller.vatStatus === 'not_registered', `card ${show(card)}`);
  const accepted = await link(l, 'sign', { token: l.token });
  assert(accepted.status === 200, `sign ${show(accepted)}`);
  const read = (await call(`/v1/finance/quotes/${draft.body.data.quote.id}`, alice.token)).body.data;
  const sent = await call(`/v1/finance/invoices/${read.invoice.id}/send`, alice.token, { body: { delivery_method: 'manual' } });
  assert(sent.status === 200 && sent.body.data.invoice.totalVatMinor === 0 && sent.body.data.invoice.totalGrossMinor === 52000, `invoice ${show(sent)}`);
});

await test('11. ten wrong tokens stop the request: then its right token is refused too', async () => {
  const q = await draftQuote('w', 'Lattia');
  const l = await sendAndRead(q, 'w');
  // Ten wrong tokens in fifteen minutes, counted per request and per address (the earlier tests'
  // wrong tokens count for this address too): each answers 404 until the limit, then 429.
  let stoppedAt = -1;
  for (let i = 0; i < 10; i++) {
    const r = await link(l, 'card', { token: `wrong${i}`.padEnd(43, 'x') });
    if (r.status === 429) { assert(r.body.error?.code === 'TOO_MANY_TRIES', show(r)); stoppedAt = i; break; }
    assert(r.status === 404 && r.body.error?.code === 'LINK_NOT_VALID', `wrong ${i}: ${show(r)}`);
  }
  if (stoppedAt === -1) {
    const r = await link(l, 'card', { token: 'wrong-eleventh'.padEnd(43, 'x') });
    assert(r.status === 429, `the eleventh wrong token was not stopped: ${show(r)}`);
  }
  const right = await link(l, 'sign', { token: l.token });
  assert(right.status === 429 && right.body.error?.code === 'TOO_MANY_TRIES', `the right token after ten wrong ones: ${show(right)}`);
  assert((await call(`/v1/finance/quotes/${q.id}`, alice.token)).body.data.quote.status === 'sent', 'the stopped link accepted the quote');
});

await new Promise<void>((r) => node.server.close(() => r()));
await smtp.close();
finish();

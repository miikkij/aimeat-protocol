/**
 * @file test/e2e-customer-mail-rules.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rules a mail to a customer keeps, on a node of its own with email on (a real SMTP
 *   sink), because the mail that arrives is what is checked (security review portion 37). Each rule
 *   stands beside the use it must not break:
 *     - an unsubscribe outlives the contact card: removed and saved again, a newsletter is refused, the
 *       sender cannot lift it, and an invoice or a receipt still arrives;
 *     - an invoice is attached by an agent that may read the books, and refused to one that may only
 *       send, on REST and MCP, while the same agent's plain message goes out;
 *     - an agent is not told by a refusal that the address has an account here; the owner is;
 *     - a company is offered to an organism only while its owner is a member there;
 *     - what two people have in common shows no agent its owner keeps out of the lists;
 *     - a company's own mail server carries the reply address the caller asked for;
 *     - the tracking image of a mail counts its recipient, and a recipient or a visitor who asked not to
 *       be followed counts in the total only.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=customer-mail-rules
 * @version-history
 *   2026-12-24 — 1b and 1c: the recipient takes the unsubscribe back (security review, item 37.1).
 *   2026-12-22 — Initial (security review portion 37: F-f3b36c806e, F-7c897d908f, F-b866d463c9,
 *     F-1b9b1f6d47, F-075cf80d90, F-5d93690f72, F-3c00f8cf64, F-80ac8a1145, C7, C9).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { startFakeSmtp, type FakeSmtp } from './helpers/fake-smtp.js';
import { registerOwner } from './helpers/owner-login.js';
import { ownNodeDb, type OwnNodeDb } from './helpers/own-node-db.js';
import { markEmailVerified } from './helpers/verified-email.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';
import { sameJson } from './helpers/same-json.js';
import { test, assert, finish } from './helpers/harness.js';

const PORT = Number(process.env.E2E_CUSTOMER_MAIL_PORT ?? 28643);
const SMTP_PORT = PORT + 1;
const BASE = `http://127.0.0.1:${PORT}`;
const BROWSER = 'Mozilla/5.0 (Windows NT 10.0) Chrome/128.0 Safari/537.36';
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

interface Answer { status: number; body: any; headers: Headers }
async function json(path: string, opts: RequestInit = {}): Promise<Answer> {
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    return { status: res.status, body: ct.includes('json') ? await res.json() : { _raw: await res.text() }, headers: res.headers };
}
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const get = (path: string, token: string) => json(path, { headers: auth(token) });
const post = (path: string, token: string | null, body: unknown = {}, method = 'POST') =>
    json(path, { method, headers: token ? auth(token) : {}, body: JSON.stringify(body) });
const said = (r: Answer) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body).slice(0, 400)}`;

let node: ChildProcess | null = null;
let nodeLog = '';
let smtp: FakeSmtp | null = null;
const dbDir = mkdtempSync(join(tmpdir(), 'aimeat-customermail-'));
let db: OwnNodeDb;
let nodeId = '';

async function startNode(): Promise<void> {
    db = await ownNodeDb(String(PORT), { sqlitePath: join(dbDir, 'mail.db') });
    node = spawn('node', [...nodeEntryArgs(), 'start', ...db.args, '--port', String(PORT)], {
        cwd: process.cwd(),
        env: {
            ...process.env, ...db.env,
            AIMEAT_PORT: String(PORT), AIMEAT_BASE_URL: BASE,
            AIMEAT_SMTP_HOST: '127.0.0.1', AIMEAT_SMTP_PORT: String(SMTP_PORT), AIMEAT_SMTP_SECURE: 'false',
            AIMEAT_SMTP_REJECT_UNAUTHORIZED: 'false', AIMEAT_SMTP_FROM: 'AIMEAT Test <noreply@aimeat.test>',
            // The runner sets 8 for e2e-outbound; no test here is about the number.
            AIMEAT_OUTBOUND_DAILY_LIMIT: '200',
            AIMEAT_RL_GLOBAL: '10000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_WORK: '1000', AIMEAT_RL_MEMORY: '1000',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    node.stdout?.on('data', c => { nodeLog += c.toString(); });
    node.stderr?.on('data', c => { nodeLog += c.toString(); });
    await waitForServer(node, BASE, { label: 'the customer-mail node' });
}

async function stopAll(): Promise<void> {
    if (node) { node.kill(); node = null; }
    if (smtp) { await smtp.close(); smtp = null; }
    await sleep(300);
    try { rmSync(dbDir, { recursive: true, force: true }); } catch { /* the OS will get it */ }
}

console.log('\n=== The rules a mail to a customer keeps ===\n');

const stamp = Date.now().toString(36);
interface Person { name: string; ghii: string; token: string; email: string }
async function person(label: string): Promise<Person> {
    const name = `cm${label}${stamp}`;
    const { token } = await registerOwner(BASE, name, { displayName: label });
    return { name, ghii: `${name}@${nodeId}`, token, email: `${name}@aimeat.test` };
}
async function known(label: string): Promise<Person> {
    const p = await person(label);
    await markEmailVerified(p.name, p.email, { sqlitePath: db.dbUrl || db.sqlitePath, nodeId });
    return p;
}
async function contact(by: string, name: string, email: string): Promise<string> {
    const r = await post('/v1/outbound/contacts', by, { name, email });
    assert(r.status === 201, `contact ${said(r)}`);
    return r.body.data.contact.id;
}
const send = (token: string, body: Record<string, unknown>) => post('/v1/outbound/send', token, body);
const logOf = async (token: string): Promise<any[]> => {
    const r = await get('/v1/outbound/log', token);
    assert(r.status === 200, `log ${said(r)}`);
    return r.body.data.messages;
};
async function company(by: string, name: string, organismId?: string): Promise<string> {
    const r = await post('/v1/companies', by, { name, ...(organismId ? { organism_id: organismId } : {}) });
    assert(r.status === 201, `company ${said(r)}`);
    return r.body.data.company.id;
}
async function organism(token: string, name: string): Promise<string> {
    const o = await post('/v1/organisms', token, { name, description: 'x', type: 'project', join_policy: 'open', visibility: 'public' });
    assert(o.status === 201, `organism ${said(o)}`);
    return o.body.data.organism.id;
}
const join_ = async (token: string, org: string) => {
    const r = await post(`/v1/organisms/${org}/join`, token);
    assert(r.status === 201, `join ${said(r)}`);
};

async function run(): Promise<void> {
    smtp = await startFakeSmtp({ port: SMTP_PORT });
    await startNode();
    const alice = await person('alice');
    nodeId = String((await get('/v1/ghii/me', alice.token)).body?.data?.ghii).split('@')[1];
    alice.ghii = `${alice.name}@${nodeId}`;

    await test('1. An unsubscribe outlives the contact: a newsletter is refused after remove and save, a receipt is not', async () => {
        const email = `reader1${stamp}@aimeat.test`;
        const first = await contact(alice.token, 'Bob', email);
        const letter = await send(alice.token, { contact_id: first, kind: 'marketing', subject: 'Spring letter', body: 'News.' });
        assert(letter.status === 200, `the first letter ${said(letter)}`);
        const mail = await smtp!.waitForMail(email, /News/);
        const link = /https?:\/\/[^\s>]*unsubscribe\?token=[^\s>"]+/.exec(mail.headers['list-unsubscribe'] ?? mail.text)?.[0];
        assert(!!link, `an unsubscribe link in the mail: ${mail.headers['list-unsubscribe']}`);
        const pressed = await fetch(link, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click' });
        assert(pressed.status === 200, `unsubscribe ${pressed.status}`);

        const removed = await json(`/v1/outbound/contacts/${first}`, { method: 'DELETE', headers: auth(alice.token) });
        assert(removed.status === 200, `remove ${said(removed)}`);
        const list = await get('/v1/outbound/contacts', alice.token);
        assert(!(list.body.data.contacts as any[]).some(c => c.email === email), 'the removed contact is still listed');
        const again = await contact(alice.token, 'Bob', email);
        smtp!.clear();
        const refused = await send(alice.token, { contact_id: again, kind: 'marketing', subject: 'Summer letter', body: 'More news.' });
        assert(refused.status === 422 && refused.body.error.code === 'OPTED_OUT', `the letter after a new save: ${said(refused)}`);
        const lift = await post(`/v1/outbound/contacts/${again}/opt-out`, alice.token, { opted_out: false });
        assert(lift.status === 409 && lift.body.error.code === 'OPTED_OUT_BY_RECIPIENT', `the sender lifts it: ${said(lift)}`);
        const still = await send(alice.token, { contact_id: again, kind: 'marketing', subject: 'Summer letter', body: 'More news.' });
        assert(still.status === 422, `after the refused lift: ${said(still)}`);
        const receipt = await send(alice.token, { contact_id: again, kind: 'transactional', subject: 'Receipt', body: 'Thank you for the order.' });
        assert(receipt.status === 200, `the receipt ${said(receipt)}`);
        await smtp!.waitForMail(email, /Thank you/);
        assert(smtp!.mailTo(email).length === 1, `${smtp!.mailTo(email).length} mails, the receipt alone was expected`);
    });

    await test('1b. The page of the unsubscribe link has a button that takes the unsubscribe back, and the sender sees both acts', async () => {
        const email = `again1${stamp}@aimeat.test`;
        const id = await contact(alice.token, 'Erin', email);
        const row = async () => ((await get('/v1/outbound/contacts', alice.token)).body.data.contacts as any[]).find(c => c.id === id);
        const letter = (body: string) => send(alice.token, { contact_id: id, kind: 'marketing', subject: 'Letter', body });
        assert((await letter('First news.')).status === 200, 'the first letter goes out');
        const mail = await smtp!.waitForMail(email, /First news/);
        const link = /https?:\/\/[^\s>]*unsubscribe\?token=[^\s>"]+/.exec(mail.headers['list-unsubscribe'] ?? mail.text)?.[0] ?? '';
        const press = (init: RequestInit = {}) => fetch(link, { headers: { Accept: 'text/html,application/xhtml+xml' }, ...init });
        const form = (body: string) => press({ method: 'POST', headers: { Accept: 'text/html', 'Content-Type': 'application/x-www-form-urlencoded' }, body });

        const page = await (await press()).text();
        const button = /<form method="post" action="">.*name="subscribe_again" value="1".*Tilaa uudelleen.*Subscribe again.*Volver a suscribirme/.test(page);
        assert(button, `the page has the button in three languages: ${page.slice(0, 900)}`);
        const refused = await letter('Second news.');
        assert(refused.status === 422 && refused.body.error.code === 'OPTED_OUT', `after the link: ${said(refused)}`);

        // The button posts the form to the address of the page.
        const back = await form('subscribe_again=1');
        assert(back.status === 200 && /Subscribed again/.test(await back.text()), `subscribe again ${back.status}`);
        const on = await row();
        assert(on.optedOut === false && !!on.unsubscribedAt && !!on.resubscribedAt, `both acts on the record: ${JSON.stringify(on)}`);
        assert((await letter('Third news.')).status === 200, 'a letter goes out again');
        await smtp!.waitForMail(email, /Third news/);

        // A mail program's one-click request unsubscribes, also when it holds the other word.
        const oneClick = await form('List-Unsubscribe=One-Click&subscribe_again=1');
        assert(oneClick.status === 200, `one click ${oneClick.status}`);
        const off = await row();
        assert(off.optedOut === true && off.optOutBy === 'recipient', `after one click: ${JSON.stringify(off)}`);
        // An agent of the reader does the same with JSON.
        const byAgent = await fetch(link, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"subscribe_again":true}' });
        const said2 = await byAgent.json() as any;
        assert(byAgent.status === 200 && said2.data.subscribed_again === true, `JSON: ${byAgent.status} ${JSON.stringify(said2)}`);
        assert((await row()).optedOut === false, 'on again');
    });

    await test('1c. Subscribing again does not lift a stop after bounces, and a link nobody was sent changes nothing', async () => {
        const email = `again2${stamp}@aimeat.test`;
        const id = await contact(alice.token, 'Frank', email);
        assert((await send(alice.token, { contact_id: id, kind: 'marketing', subject: 'Letter', body: 'Fourth news.' })).status === 200, 'sent');
        const mail = await smtp!.waitForMail(email, /Fourth news/);
        const link = /https?:\/\/[^\s>]*unsubscribe\?token=[^\s>"]+/.exec(mail.headers['list-unsubscribe'] ?? mail.text)?.[0] ?? '';
        const again = (url: string) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"subscribe_again":true}' });
        const row = async () => ((await get('/v1/outbound/contacts', alice.token)).body.data.contacts as any[]).find(c => c.id === id);
        assert((await fetch(link)).status === 200, 'unsubscribed');
        const unknown = await again(link.replace(/token=.*/, 'token=not-a-token-of-any-mail'));
        assert(unknown.status === 200, `an unknown link answers the same: ${unknown.status}`);
        assert((await row()).optedOut === true, 'the unknown link changed nothing');
        for (let i = 0; i < 3; i++) {
            const b = await post(`/v1/outbound/contacts/${id}/bounce`, alice.token);
            assert(b.status === 200, `bounce ${said(b)}`);
        }
        assert((await again(link)).status === 200, 'subscribe again');
        const now = await row();
        assert(now.optedOut === false && !!now.suppressedAt, `the bounce stop stays: ${JSON.stringify(now)}`);
        const letter = await send(alice.token, { contact_id: id, kind: 'marketing', subject: 'Letter', body: 'Fifth news.' });
        assert(letter.status === 422 && letter.body.error.code === 'SUPPRESSED', `a letter to a stopped address: ${said(letter)}`);
    });

    await test('2. The sender sets and lifts their own mark', async () => {
        const email = `reader2${stamp}@aimeat.test`;
        const id = await contact(alice.token, 'Carol', email);
        for (const [opted_out, status] of [[true, 422], [false, 200]] as const) {
            const r = await post(`/v1/outbound/contacts/${id}/opt-out`, alice.token, { opted_out });
            assert(r.status === 200 && r.body.data.contact.optedOut === opted_out, `opt-out ${opted_out}: ${said(r)}`);
            const letter = await send(alice.token, { contact_id: id, kind: 'marketing', subject: 'Letter', body: 'News.' });
            assert(letter.status === status, `a letter while ${opted_out}: ${said(letter)}`);
        }
        await smtp!.waitForMail(email, /News/);
    });

    await test('3. An invoice is attached by an agent that may read the books, and not by one that may only send (REST and MCP)', async () => {
        const email = `buyer3${stamp}@aimeat.test`;
        const id = await contact(alice.token, 'Dave', email);
        const draft = await post('/v1/finance/invoices', alice.token, {
            seller: { name: 'Bakery', businessId: '1234567-8', iban: 'FI2112345600000785', bic: 'NDEAFIHH', streetAddress: 'Street 1', postalCode: '00100', city: 'Helsinki' },
            buyer: { name: 'Dave', email }, lines: [{ description: 'Bread', quantityMilli: 1000, unit: 'kpl', unitPriceMinor: 5000, vatCodeId: 'fi-std-2550' }],
        });
        assert(draft.status === 201, `draft ${said(draft)}`);
        const invoiceId = draft.body.data.invoice.id as string;
        const issued = await post(`/v1/finance/invoices/${invoiceId}/send`, alice.token, { delivery_method: 'email' });
        assert(issued.status === 200, `issue ${said(issued)}`);
        const invoice = { contact_id: id, kind: 'transactional', invoice_id: invoiceId };

        // connections:use is the tool's own second permission; REST asks outbound:send alone.
        const mailer = await makeAgent(BASE, alice, ['outbound:send', 'connections:use']);
        const bookkeeper = await makeAgent(BASE, alice, ['outbound:send', 'connections:use', 'finance:read']);
        smtp!.clear();
        const refused = await send(mailer.token, invoice);
        assert(refused.status === 403 && refused.body.error.code === 'SCOPE_DENIED', `the mailer attaches an invoice: ${said(refused)}`);
        assert(/finance:read/.test(JSON.stringify(refused.body.error)), `the refusal names the permission: ${said(refused)}`);
        const overMcp = await callTool(await openSession(BASE, mailer.token), 'aimeat_mail_send', invoice);
        assert(overMcp.isError && /finance:read/.test(overMcp.text), `the mailer over MCP: ${overMcp.text.slice(0, 300)}`);
        assert(!(await logOf(alice.token)).some(m => m.invoiceId === invoiceId), 'a refused attempt sent or logged the invoice');
        assert(smtp!.mailTo(email).length === 0, 'a refused attempt sent a mail');

        const plain = await send(mailer.token, { contact_id: id, kind: 'transactional', subject: 'Hello', body: 'A plain message.' });
        assert(plain.status === 200, `the mailer's plain message ${said(plain)}`);
        await smtp!.waitForMail(email, /plain message/);
        const invoiceArrived = async (via: string) => {
            const mail = await smtp!.waitForMail(email, /Lasku/);
            assert(mail.attachments.some(a => a.contentType === 'application/pdf'), `${via}: attachments ${mail.attachments.map(a => a.filename).join(', ')}`);
            smtp!.clear();
        };
        smtp!.clear();
        const overRest = await send(bookkeeper.token, invoice);
        assert(overRest.status === 200, `the bookkeeper ${said(overRest)}`);
        await invoiceArrived('REST');
        const byTool = await callTool(await openSession(BASE, bookkeeper.token), 'aimeat_mail_send', invoice);
        assert(!byTool.isError, `the bookkeeper over MCP: ${byTool.text.slice(0, 300)}`);
        await invoiceArrived('MCP');
        const read = await get(`/v1/finance/invoices/${invoiceId}`, alice.token);
        assert(read.body.data.invoice.deliveryStatus === 'delivered' && read.body.data.invoice.status === 'sent', `the invoice after the mail: ${said(read)}`);
    });

    await test('4. A refusal by the inbox reads as an undelivered message to an agent, and as what it is to the owner', async () => {
        const bob = await known('bob4');
        const id = await contact(alice.token, 'Bob', bob.email);
        const block = await post(`/v1/messages/contacts/${encodeURIComponent(alice.ghii)}/block`, bob.token);
        assert(block.status === 200, `block ${said(block)}`);
        const mailer = await makeAgent(BASE, alice, ['outbound:send', 'connections:use']);
        const body ={ contact_id: id, kind: 'transactional', subject: 'Hello', body: 'Hi.' };
        const asAgent = await send(mailer.token, body);
        assert(asAgent.status === 502 && asAgent.body.error.details?.reason === 'SMTP_SEND_FAILED', `the agent reads ${said(asAgent)}`);
        const overMcp = await callTool(await openSession(BASE, mailer.token), 'aimeat_mail_send', body);
        assert(overMcp.isError && /SMTP_SEND_FAILED/.test(overMcp.text) && !/BLOCKED|inbox/i.test(overMcp.text), `the agent over MCP reads ${overMcp.text.slice(0, 300)}`);
        const agentLog = JSON.stringify(await logOf(mailer.token));
        assert(!/BLOCKED|"inbox"/.test(agentLog), `the agent's log tells: ${agentLog.slice(0, 400)}`);
        const asOwner = await send(alice.token, body);
        assert(asOwner.status === 502 && asOwner.body.error.details?.reason === 'BLOCKED', `the owner reads ${said(asOwner)}`);
        assert((await logOf(alice.token)).some(m => m.error === 'BLOCKED' && m.channel === 'inbox'), 'the owner\'s log says who refused');
    });

    await test('5. A company is offered to an organism only while its owner is a member there', async () => {
        const [bob, mallory] = [await person('bob5'), await person('mallory5')];
        const guild = await organism(alice.token, 'Guild');
        await join_(bob.token, guild);
        const hers = await company(alice.token, 'Bakery', guild);
        const planted = await company(mallory.token, 'Bakery support', guild);
        const offered = async () => ((await get('/v1/companies/sendable', bob.token)).body.data.companies as any[]).map(c => c.id).sort();
        assert(sameJson(await offered(), [hers]), `offered to bob: ${JSON.stringify(await offered())}`);
        const id = await contact(alice.token, 'Erin', `erin5${stamp}@aimeat.test`);
        const asPlanted = await send(bob.token, { contact_id: id, company_id: planted, kind: 'transactional', subject: 'Hello', body: 'Hi.' });
        assert(asPlanted.status === 404, `bob sends as a company of somebody outside: ${said(asPlanted)}`);
        const asHers = await send(bob.token, { contact_id: id, company_id: hers, kind: 'transactional', subject: 'Hello', body: 'From the bakery.' });
        assert(asHers.status === 200, `bob sends as the guild's company: ${said(asHers)}`);
        await smtp!.waitForMail(`erin5${stamp}@aimeat.test`, /From the bakery/);
        await join_(mallory.token, guild);
        assert(sameJson(await offered(), [hers, planted].sort()), 'a company of a member is offered');
    });

    await test('6. What two people have in common shows no agent its owner keeps out of the lists', async () => {
        const bob = await person('bob6');
        const open = await makeAgent(BASE, bob, ['messages:send', 'messages:read']);
        const hidden = await makeAgent(BASE, bob, ['messages:send', 'messages:read']);
        const tag = await post(`/v1/agents/${hidden.name}/tags`, bob.token, { tags: ['unlisted'] }, 'PATCH');
        assert(tag.status === 200, `tag ${said(tag)}`);
        const together = async () => {
            const r = await get(`/v1/contacts/${encodeURIComponent(bob.ghii)}/together`, alice.token);
            assert(r.status === 200, `together ${said(r)}`);
            return (r.body.data.agents as any[]).map(a => a.gaii);
        };
        const seen = await together();
        assert(seen.includes(open.gaii) && !seen.includes(hidden.gaii), `before a conversation: ${seen.join(', ')}`);
        const dm = await post('/v1/messages', alice.token, { to: hidden.gaii, body: 'Hello there.' });
        assert(dm.status === 201, `message ${said(dm)}`);
        assert((await together()).includes(hidden.gaii), 'an agent alice has written with is shown');
    });

    await test('7. A company\'s own mail server carries the reply address the caller asked for', async () => {
        const id = await company(alice.token, 'Cafe');
        const own = await post(`/v1/companies/${id}/smtp`, alice.token, { host: '127.0.0.1', port: SMTP_PORT, secure: false, from_address: `cafe${stamp}@aimeat.test`, reply_to: 'office@aimeat.test' }, 'PUT');
        assert(own.status === 200, `smtp ${said(own)}`);
        const email = `guest7${stamp}@aimeat.test`;
        const to = await contact(alice.token, 'Guest', email);
        const base = { contact_id: to, company_id: id, kind: 'transactional', subject: 'Hello' };
        const asked = await send(alice.token, { ...base, body: 'Asked address.', reply_to: 'alice@aimeat.test' });
        assert(asked.status === 200, `send ${said(asked)}`);
        const first = await smtp!.waitForMail(email, /Asked address/);
        assert(/alice@aimeat\.test/.test(first.headers['reply-to'] ?? ''), `Reply-To: ${first.headers['reply-to']}`);
        assert((first.headers.from ?? '').includes(`cafe${stamp}@aimeat.test`), `From: ${first.headers.from}`);
        const plain = await send(alice.token, { ...base, body: 'No address asked.' });
        assert(plain.status === 200, `send ${said(plain)}`);
        const second = await smtp!.waitForMail(email, /No address asked/);
        assert(/office@aimeat\.test/.test(second.headers['reply-to'] ?? ''), `Reply-To without one: ${second.headers['reply-to']}`);
    });

    await test('8. A mail\'s tracking image counts its recipient, and one who asked not to be followed counts in the total only', async () => {
        const stream = `letter-${stamp}`;
        const made = await post('/v1/signals/streams', alice.token, { stream_id: stream, channel: 'email', geo: 'country' });
        assert(made.status === 200, `stream ${said(made)}`);
        const email = `reader8${stamp}@aimeat.test`;
        const to = await contact(alice.token, 'Reader', email);
        smtp!.clear();
        const letter = await send(alice.token, { contact_id: to, kind: 'marketing', subject: 'Letter', body: 'Numbers.', signal_stream_id: stream, signal_subject: 'r-1' });
        assert(letter.status === 200, `letter ${said(letter)}`);
        const mail = await smtp!.waitForMail(email, /Numbers/);
        const decoded = mail.text.replaceAll('&amp;', '&');
        const image = /https?:\/\/[^\s"'<>]+px\.svg\?[^\s"'<>]+/.exec(decoded)?.[0];
        assert(!!image && /[?&]k=[\w-]{22}/.test(image), `the image address carries a code: ${image ?? decoded.slice(0, 300)}`);
        // The recipient asked not to be followed: the open and the click count, and say nothing of them.
        const opened = await fetch(image, { headers: { 'User-Agent': BROWSER, 'Sec-GPC': '1' } });
        assert(opened.status === 200, `image ${opened.status}`);
        await opened.arrayBuffer();
        const hit = await json(`/v1/signals/${alice.name}/${stream}/hit`, { method: 'POST', headers: { 'User-Agent': BROWSER, 'Sec-GPC': '1' }, body: '{"event":"view"}' });
        assert(hit.status === 200 && hit.body.data.counted === true, `hit ${said(hit)}`);
        const click = await json(`/v1/signals/${alice.name}/${stream}/hit`, { method: 'POST', headers: { 'User-Agent': BROWSER, DNT: '1' }, body: '{"event":"click","subject":"r-1","ref":"link-1"}' });
        assert(click.status === 200 && click.body.data.counted === true, `click ${said(click)}`);
        const report = await get(`/v1/signals/streams/${stream}/report?subjects=true`, alice.token);
        const { totals, subjects } = report.body.data;
        assert(totals.hits === 3 && Object.keys(totals.events).length === 0 && Object.keys(totals.classes).length === 0, `totals ${JSON.stringify(totals)}`);
        assert(Object.keys(subjects).length === 0, `nothing about the recipient: ${JSON.stringify(subjects)}`);
        const seen = await fetch(image, { headers: { 'User-Agent': BROWSER } });
        assert(seen.status === 200, `image ${seen.status}`);
        await seen.arrayBuffer();
        const plain = await json(`/v1/signals/${alice.name}/${stream}/hit`, { method: 'POST', headers: { 'User-Agent': BROWSER }, body: '{"event":"view"}' });
        assert(plain.status === 200 && plain.body.data.counted === true, `hit ${said(plain)}`);
        const after = (await get(`/v1/signals/streams/${stream}/report?subjects=true`, alice.token)).body.data;
        assert(after.totals.hits === 5 && after.totals.events.open === 1 && after.totals.events.view === 1 && after.totals.classes.human === 2,
            `after readers who asked nothing: ${JSON.stringify(after.totals)}`);
        assert(Object.keys(after.subjects).join() === 'r-1', `the recipient who asked nothing is counted: ${Object.keys(after.subjects).join()}`);
    });
}

try {
    await run();
} catch (err) {
    await test('the run reached its end', () => { throw new Error(`${(err as Error).message}\n${nodeLog.slice(-3000)}`); });
} finally {
    await stopAll();
}
finish();

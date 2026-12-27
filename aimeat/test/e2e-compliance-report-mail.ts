/**
 * @file e2e-compliance-report-mail.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for the compliance report by email (services/compliance-report/report-mail.ts,
 *   routes/admin/compliance-mail.ts). The suite runs its own node with mail on, pointed at a fake SMTP
 *   server in this process.
 *
 *   Designed use: the operator adds an address and a test report arrives there, in the address's
 *   language, with the workbook when it was asked for; the operator's agent does the same through the
 *   MCP tool; the reader stops the mails with the token from the mail, in the body and as a mail
 *   program's one-click request, and the operator is told.
 *   Refusals: an owner who does not run the node, no session, the operator's agent with the read word
 *   only (it lists and changes nothing) and with every permission but these two words, an address that
 *   is not on the list, a second test within a minute, and a stop with no token, a wrong one or a used one.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=compliance-report-mail
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { startFakeSmtp, type FakeSmtp, type ParsedMail } from './helpers/fake-smtp.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { assert, expectRefusal, finish, test } from './helpers/harness.js';

const PORT = Number(process.env.E2E_COMPLIANCE_MAIL_PORT ?? 28911);
const SMTP_PORT = PORT + 1;
/** The suite's own node, not the runner's. */
const BASE = `http://127.0.0.1:${PORT}`;
const stamp = Date.now() % 1_000_000;
const LIST = '/v1/admin/compliance/report-mail';
const STOP = '/v1/public/compliance-report-mail/stop';

// Runtime assertions below check the HTTP contract at this untyped JSON boundary.
type Body = Record<string, any>;
interface Answer { status: number; body: Body; text: string }
async function call(path: string, opts: { token?: string; body?: unknown; method?: string } = {}): Promise<Answer> {
    const method = opts.method ?? (opts.body === undefined ? 'GET' : 'POST');
    const res = await fetch(BASE + path, {
        method,
        headers: { 'Content-Type': 'application/json', ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) },
        ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
        signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    let body: Body = { _raw: text };
    try { body = JSON.parse(text) as Body; } catch { /* a non-JSON body stays raw */ }
    return { status: res.status, body, text };
}
const show = (r: Answer) => `${r.status} ${r.text.slice(0, 500)}`;

let node: ChildProcess | null = null;
let smtp: FakeSmtp | null = null;
let OP = { name: '', token: '' }, B = { name: '', token: '' };
const addr = (who: string) => `${who}${stamp}@example.test`;
const addresses = async (): Promise<string[]> => ((await call(LIST, { token: OP.token })).body.data.recipients as Body[]).map(r => r.email as string);
const tokenIn = (m: ParsedMail): string => {
    const hit = /report-mail-stop\?token=([\w-]+)/.exec(m.text);
    assert(hit, `the mail has a stop link: ${m.text.slice(0, 400)}`);
    return hit[1]!;
};

async function startNode(): Promise<void> {
    smtp = await startFakeSmtp({ port: SMTP_PORT });
    const db = await ownNodeDb(String(PORT));
    node = spawn('node', [...nodeEntryArgs(), 'start', ...db.args, '--port', String(PORT)], {
        cwd: process.cwd(),
        env: {
            ...process.env, ...db.env,
            AIMEAT_PORT: String(PORT), AIMEAT_BASE_URL: BASE, AIMEAT_ADMIN_PASSWORD: 'compliance-mail-admin-pw',
            AIMEAT_ANONYMOUS: 'false',
            AIMEAT_SMTP_HOST: '127.0.0.1', AIMEAT_SMTP_PORT: String(SMTP_PORT), AIMEAT_SMTP_SECURE: 'false',
            AIMEAT_SMTP_REJECT_UNAUTHORIZED: 'false', AIMEAT_SMTP_FROM: 'AIMEAT Test <noreply@aimeat.test>',
            AIMEAT_RL_GLOBAL: '100000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_GHII: '10000', AIMEAT_RL_OWNERS: '10000',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    await waitForServer(node, BASE, { label: 'the compliance mail node' });
}
async function stopAll(): Promise<void> {
    if (node && node.exitCode === null) { const gone = once(node, 'exit'); node.kill(); await gone; }
    await smtp?.close();
}

async function run(): Promise<void> {
    await startNode();
    console.log('\n=== AIMEAT compliance report by email E2E ===\n');

    await test('Setup: an operator, and an owner who does not run the node', async () => {
        const op = await registerOwner(BASE, `cmop${stamp}`); OP = { name: op.name, token: op.token };
        assert(op.roles?.includes('operator'), `the first owner is the operator: ${JSON.stringify(op.roles)}`);
        const b = await registerOwner(BASE, `cmb${stamp}`); B = { name: b.name, token: b.token };
    });

    console.log('\nThe operator');

    await test('The operator adds an address, and a test report arrives there in its language with the whole report attached', async () => {
        const empty = await call(LIST, { token: OP.token });
        assert(empty.status === 200 && empty.body.data.recipients.length === 0 && empty.body.data.mail_on === true, `the empty list: ${show(empty)}`);
        const put = await call(`${LIST}/recipients`, { token: OP.token, method: 'PUT', body: { email: addr('dpo'), every: 'week', full: true, lang: 'fi' } });
        assert(put.status === 200, `add: ${show(put)}`);
        const row = put.body.data.recipients[0] as Body;
        assert(row.email === addr('dpo') && row.every === 'week' && row.full === true && row.last_sent_at === null, `the row: ${show(put)}`);
        assert(new Date(row.next_at).getUTCDay() === 1 && Date.parse(row.next_at) > Date.now(), `the first report leaves on a Monday: ${row.next_at}`);
        const sent = await call(`${LIST}/test`, { token: OP.token, body: { who: row.id } });
        assert(sent.status === 200 && sent.body.data.sent === true, `test: ${show(sent)}`);
        const mail = await smtp!.waitForMail(addr('dpo'), /avoin|avointa/);
        assert(mail.subject.startsWith('Testi: Vaatimustenmukaisuusraportti'), `the subject: ${mail.subject}`);
        assert(mail.attachments.length === 1 && /^compliance-\d{4}-\d\d-\d\d\.xlsx$/.test(mail.attachments[0]!.filename ?? ''), `the workbook: ${JSON.stringify(mail.attachments.map(a => a.filename))}`);
        const report = await call('/v1/admin/compliance/report?since_days=30', { token: OP.token });
        const open = report.body.data.open_items.total as number;
        assert(mail.subject.includes(`${open} av`), `the mail says the page's number ${open}: ${mail.subject}`);
        const after = (await call(LIST, { token: OP.token })).body.data.recipients[0] as Body;
        assert(after.last_sent_at === null && after.next_at === row.next_at, `a test moves no schedule: ${JSON.stringify(after)}`);
        assert(!JSON.stringify(after).includes(tokenIn(mail)), 'the list answers the stop token');
    });

    await test('A second test within a minute, an address that is not on the list, and a text that is no address are refused', async () => {
        expectRefusal(await call(`${LIST}/test`, { token: OP.token, body: { who: addr('dpo') } }), 429, 'TOO_SOON');
        expectRefusal(await call(`${LIST}/test`, { token: OP.token, body: { who: addr('nobody') } }), 404, 'NOT_FOUND');
        expectRefusal(await call(`${LIST}/recipients`, { token: OP.token, method: 'PUT', body: { email: 'nobody' } }), 400, 'INVALID_INPUT');
        assert(smtp!.mailTo(addr('nobody')).length === 0, 'a refused test sent a mail');
        assert((await addresses()).length === 1, 'a refused write changed the list');
    });

    await test('An owner who does not run the node, and a caller with no session, neither read nor change the list', async () => {
        for (const token of [B.token, undefined]) {
            const want = token ? 403 : 401;
            const tries = [
                await call(LIST, { token }),
                await call(`${LIST}/recipients`, { token, method: 'PUT', body: { email: addr('mallory') } }),
                await call(`${LIST}/recipients/${encodeURIComponent(addr('dpo'))}`, { token, method: 'DELETE' }),
                await call(`${LIST}/test`, { token, body: { who: addr('dpo') } }),
            ];
            for (const r of tries) assert(r.status === want && !r.text.includes(addr('dpo')), `refused with ${want}: ${show(r)}`);
        }
        const list = await addresses();
        assert(list.length === 1 && list[0] === addr('dpo'), `the list is as it was: ${list.join(', ')}`);
    });

    console.log('\nThe operator\'s agent');

    await test('An agent with both compliance words keeps the list through the MCP tool, and its test report arrives', async () => {
        const agent = await makeAgent(BASE, OP, ['compliance:read', 'compliance:write']);
        const mcp = await openSession(BASE, agent.token, 'compliance-mail');
        const set = await callTool(mcp, 'aimeat_compliance_snapshot', { action: 'mail_set', email: addr('ai'), every: 'month' });
        assert(!set.isError && JSON.stringify(set).includes(addr('ai')), `mail_set: ${JSON.stringify(set).slice(0, 400)}`);
        const sent = await callTool(mcp, 'aimeat_compliance_snapshot', { action: 'mail_test', email: addr('ai') });
        assert(!sent.isError, `mail_test: ${JSON.stringify(sent).slice(0, 400)}`);
        const mail = await smtp!.waitForMail(addr('ai'), /open item/);
        assert(mail.subject.startsWith('Test: Compliance report') && mail.attachments.length === 0, `the summary alone: ${mail.subject} ${mail.attachments.length}`);
        const list = await callTool(mcp, 'aimeat_compliance_snapshot', { action: 'mail_list' });
        assert(JSON.stringify(list).includes(addr('dpo')) && JSON.stringify(list).includes(addr('ai')), `mail_list: ${JSON.stringify(list).slice(0, 400)}`);
        const gone = await callTool(mcp, 'aimeat_compliance_snapshot', { action: 'mail_remove', email: addr('ai') });
        assert(!gone.isError && !(await addresses()).includes(addr('ai')), `mail_remove: ${JSON.stringify(gone).slice(0, 400)}`);
        const none = await callTool(mcp, 'aimeat_compliance_snapshot', { action: 'mail_remove', email: addr('ai') });
        assert(none.isError && JSON.stringify(none).includes('NOT_FOUND'), `removing it twice: ${JSON.stringify(none).slice(0, 400)}`);
    });

    await test('The read word alone lists and changes nothing, and every permission without these words does neither', async () => {
        const reader = await makeAgent(BASE, OP, ['compliance:read']);
        const listed = await call(LIST, { token: reader.token });
        assert(listed.status === 200 && listed.text.includes(addr('dpo')), `the read word reads: ${show(listed)}`);
        const wide = await makeAgent(BASE, OP, ['*']);
        // The paths stand in full here: check:denial-coverage ties a refusal to a route by its written path.
        const read = await call('/v1/admin/compliance/report-mail', { token: wide.token });
        expectRefusal(read, 403);
        for (const token of [reader.token, wide.token]) {
            expectRefusal(await call('/v1/admin/compliance/report-mail/recipients', { token, method: 'PUT', body: { email: addr('mallory') } }), 403);
            expectRefusal(await call(`/v1/admin/compliance/report-mail/recipients/${encodeURIComponent(addr('dpo'))}`, { token, method: 'DELETE' }), 403);
            expectRefusal(await call('/v1/admin/compliance/report-mail/test', { token, method: 'POST', body: { who: addr('dpo') } }), 403);
        }
        const list = await addresses();
        assert(list.length === 1 && list[0] === addr('dpo'), `the list is as it was: ${list.join(', ')}`);
    });

    console.log('\nThe reader');

    await test('A stop with no token or a wrong one stops nothing', async () => {
        expectRefusal(await call(STOP, { body: {} }), 404, 'LINK_NOT_VALID');
        expectRefusal(await call(STOP, { body: { token: 'a'.repeat(43) } }), 404, 'LINK_NOT_VALID');
        assert((await addresses()).length === 1, 'a wrong token changed the list');
    });

    await test('The token from the mail stops the mails with no sign-in, once, and the operator is told', async () => {
        const token = tokenIn(smtp!.mailTo(addr('dpo'))[0]!);
        const page = await fetch(`${BASE}/v1/report-mail-stop?token=${token}`, { headers: { Accept: 'text/html' } });
        assert(page.status === 200 && (page.headers.get('content-type') ?? '').includes('html'), `the page the link opens: ${page.status}`);
        assert((await addresses()).length === 1, 'opening the page stopped the mails');
        const stop = await call(STOP, { body: { token } });
        assert(stop.status === 200 && stop.body.data.stopped === true, `stop: ${show(stop)}`);
        assert((await addresses()).length === 0, 'the address is still on the list');
        expectRefusal(await call(STOP, { body: { token } }), 404, 'LINK_NOT_VALID');
        const bell = await call('/v1/notifications', { token: OP.token });
        assert(bell.text.includes('compliance_report_mail_stopped') && bell.text.includes(addr('dpo')), `the operator's notification: ${bell.text.slice(0, 400)}`);
    });

    await test('A mail program\'s one-click request stops the mails with the address from the List-Unsubscribe header', async () => {
        await call(`${LIST}/recipients`, { token: OP.token, method: 'PUT', body: { email: addr('click'), every: 'week' } });
        await call(`${LIST}/test`, { token: OP.token, body: { who: addr('click') } });
        const mail = await smtp!.waitForMail(addr('click'), /open item/);
        assert(mail.headers['list-unsubscribe-post'] === 'List-Unsubscribe=One-Click', `the header: ${mail.headers['list-unsubscribe-post']}`);
        const url = /<(.+)>/.exec(mail.headers['list-unsubscribe'] ?? '')?.[1] ?? '';
        assert(url.startsWith(BASE + STOP), `the address: ${url}`);
        const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click' });
        assert(res.status === 200, `one click: ${res.status} ${(await res.text()).slice(0, 300)}`);
        assert(!(await addresses()).includes(addr('click')), 'the address is still on the list');
    });
}

// A throw outside a test (the node did not start) is a failed test of its own, so the run is red.
try { await run(); } catch (err) { await test('the suite ran to its end', () => { throw err; }); } finally { await stopAll(); }
finish();

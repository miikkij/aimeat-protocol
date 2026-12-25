/**
 * @file test/e2e-email-graph.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's own mail through Microsoft Graph (email.transport = graph), driven over HTTP
 *   against a fake Entra ID and a fake Graph (test/helpers/fake-entra-graph.ts), with the assertions
 *   made on what arrived there.
 *
 *   WHAT IT PROVES. A node with no SMTP server at all sends its mail through the mail gate as one
 *   mailbox: the verification code of the first registration and the operator's test mail arrive at
 *   Graph's sendMail in MIME form, from the mailbox, with a token the node fetched by client
 *   credentials and kept. A token Graph stops accepting is fetched again and the mail still goes. The
 *   two failures an operator must tell apart are told apart, on the test mail's answer and on the
 *   Email page's status: a mailbox the app may not send from (403, GRAPH_MAILBOX_FORBIDDEN) and a
 *   credential Entra refuses (ENTRA_CREDENTIAL_REJECTED). The status names the transport and the
 *   Graph settings and never carries the secret.
 *
 *   IT RUNS ITS OWN NODE, as test/e2e-email-delivery.ts does: the mail transport is process-wide
 *   configuration. The node reaches the fake through AIMEAT_EMAIL_ENTRA_AUTHORITY and
 *   AIMEAT_EMAIL_GRAPH_URL, the settings a national cloud uses. `E2E_EMAIL_GRAPH_PORT` moves it
 *   (default 28303); the fake listens on a port of its own choosing.
 * @usage
 *   cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=email-graph
 * @version-history
 *   v1.1.1 — 2026-12-26 — A registration's mail is waited for, with a token that is slow on purpose.
 *     The suite read it at the answer, which comes after 500 ms also when the mail has not left.
 *   v1.1.0 — 2026-12-22 — The group mail skips a deactivated account and counts it (security review
 *     portion 37, F-8826c79972).
 *   v1.0.0 — 2026-12-09 — Initial, with the Microsoft Graph mail transport.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { ownNodeDb, type OwnNodeDb } from './helpers/own-node-db.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { ownerSignIn, OWNER_PASSWORD } from './helpers/owner-login.js';
import { seedPassword } from './helpers/seed-password.js';
import { parseMail } from './helpers/fake-smtp.js';
import { startFakeEntraGraph, type FakeEntraGraph } from './helpers/fake-entra-graph.js';
import { test, assert, json as request, finish } from './helpers/harness.js';
import { EVEN_ANSWER_MS } from '../src/utils/even-answer.js';

const PORT = Number(process.env.E2E_EMAIL_GRAPH_PORT ?? 28303);
const BASE = `http://127.0.0.1:${PORT}`;
const STAMP = Date.now().toString(36).slice(-6);
const TENANT = '11111111-2222-3333-4444-555555555555';
const CLIENT = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const SECRET = `graph-secret-${STAMP}`;
const MAILBOX = 'notifications@aimeat.test';

let nodeLog = '';
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));
const short = (v: unknown): string => JSON.stringify(v).slice(0, 400);
/** A request to this suite's own node (the harness's json() with the node's address). */
const json = (path: string, opts: RequestInit = {}) => request(`${BASE}${path}`, opts);
const bearer = (t: string): Record<string, string> => ({ Authorization: `Bearer ${t}` });

let node: ChildProcess | null = null;
let fake: FakeEntraGraph | null = null;
const dbDir = mkdtempSync(join(tmpdir(), 'aimeat-email-graph-'));
let db: OwnNodeDb | null = null;

async function startNode(): Promise<void> {
    db = await ownNodeDb(String(PORT), { sqlitePath: join(dbDir, 'graph.db') });
    // Nothing of SMTP reaches this node: whatever the parent environment holds is removed.
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const name of Object.keys(env)) if (name.startsWith('AIMEAT_SMTP_')) delete env[name];
    node = spawn('node', [...nodeEntryArgs(), 'start', ...db.args, '--port', String(PORT)], {
        cwd: process.cwd(),
        env: {
            ...env,
            ...db.env,
            AIMEAT_PORT: String(PORT),
            AIMEAT_BASE_URL: BASE,
            AIMEAT_EMAIL_TRANSPORT: 'graph',
            AIMEAT_EMAIL_ENTRA_TENANT_ID: TENANT,
            AIMEAT_EMAIL_ENTRA_CLIENT_ID: CLIENT,
            AIMEAT_EMAIL_ENTRA_CLIENT_SECRET: SECRET,
            AIMEAT_EMAIL_GRAPH_MAILBOX: MAILBOX,
            AIMEAT_EMAIL_ENTRA_AUTHORITY: fake!.url,
            AIMEAT_EMAIL_GRAPH_URL: fake!.url,
            AIMEAT_TRUST_PROXY: 'loopback',
            AIMEAT_LOGIN_TARPIT_ENABLED: 'false',
            AIMEAT_LOGIN_RATE_LIMIT_MAX: '1000',
            AIMEAT_RL_GLOBAL: '10000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_WORK: '1000', AIMEAT_RL_MEMORY: '1000',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    node.stdout?.on('data', c => { nodeLog += c.toString(); });
    node.stderr?.on('data', c => { nodeLog += c.toString(); });
    await waitForServer(node, BASE, { label: 'the Graph mail node' });
}

async function stopAll(): Promise<void> {
    if (node) {
        const dying = node;
        node = null;
        dying.kill();
        await Promise.race([once(dying, 'exit'), sleep(15_000)]);
    }
    if (fake) { await fake.close(); fake = null; }
    // Windows can hold the database file a moment after the node exits.
    try { rmSync(dbDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (err) {
        console.warn(`  (the temporary database folder stays for the OS to clear: ${(err as Error).message})`);
    }
}

/** The newest message Graph received for an address, parsed. */
function lastSendTo(address: string) {
    const sends = fake!.sends.filter(s => new RegExp(`^To: .*${address.replace(/[.]/g, '\\.')}`, 'mi').test(s.mime));
    const s = sends.at(-1);
    return s ? { send: s, mail: parseMail(s.mime, [address]) } : null;
}

/** The same message once Graph has it: a registration can answer before its mail has left. */
async function waitForSendTo(address: string, timeoutMs = 15_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const got = lastSendTo(address);
        if (got) return got;
        await sleep(100);
    }
    throw new Error(`no message for ${address} reached Graph in ${timeoutMs} ms; sends: ${fake!.sends.length}; log: ${nodeLog.slice(-800)}`);
}

async function testMail(token: string, to: string) {
    return json('/v1/admin/email/test', { method: 'POST', headers: bearer(token), body: JSON.stringify({ to }) });
}

console.log('\n=== Email through Microsoft Graph: the node\'s own mail as one mailbox ===\n');

async function run(): Promise<void> {
    fake = await startFakeEntraGraph({ clientSecret: SECRET });
    await startNode();

    const opName = `egop${STAMP}`;
    const opEmail = `${opName}@aimeat.test`;
    let opToken = '';

    console.log('Phase 1 — mail goes through Graph, with a token the node fetched and kept');

    await test('the first registration\'s verification code arrives through Graph, from the mailbox', async () => {
        // The registration answers after EVEN_ANSWER_MS (src/utils/even-answer.ts) whether the mail has
        // left or not. A token that takes longer than that makes every run read a mail sent later.
        fake!.tokenDelayMs = 2 * EVEN_ANSWER_MS;
        const reg = await json('/v1/ghii/register-web', { method: 'POST', body: JSON.stringify({ username: opName, display_name: 'Graph Operator', email: opEmail }) });
        assert(reg.status === 201, `register-web: ${reg.status} ${short(reg.body)}`);
        const got = await waitForSendTo(opEmail);
        fake!.tokenDelayMs = 0;
        assert(got.send.mailbox === MAILBOX, `sent as ${got.send.mailbox}`);
        assert(got.send.contentType === 'text/plain', `Content-Type ${got.send.contentType}`);
        assert(/\b\d{6}\b/.test(got.mail.text), `no six-digit code in the message: ${got.mail.text.slice(0, 300)}`);
        assert(/AIMEAT <notifications@aimeat\.test>/.test(got.mail.headers.from ?? ''), `From: ${got.mail.headers.from}`);
        const form = fake!.tokenRequests[0]?.form;
        assert(form?.get('grant_type') === 'client_credentials' && form.get('client_id') === CLIENT, 'client credentials for the app');
        assert(form.get('scope') === `${fake!.url}/.default`, `scope ${form.get('scope')}`);
        await seedPassword(opName, OWNER_PASSWORD, { sqlitePath: db!.dbUrl || db!.sqlitePath });
        const r = await ownerSignIn(BASE, opName);
        assert(r.status === 200 && r.body?.data?.token, `sign-in ${r.status} ${short(r.body)}`);
        opToken = r.body.data.token as string;
    });

    await test('the Email page\'s status names the transport and the Graph settings, and never the secret', async () => {
        const s = await json('/v1/admin/email/status', { headers: bearer(opToken) });
        assert(s.status === 200, `status ${s.status} ${short(s.body)}`);
        const d = s.body.data;
        assert(d.enabled === true && d.transport === 'graph', `enabled ${d.enabled}, transport ${d.transport}`);
        assert(d.graph?.mailbox === MAILBOX && d.graph?.tenant_id === TENANT && d.graph?.client_id === CLIENT, `graph ${short(d.graph)}`);
        assert(d.graph.credential === 'secret' && Array.isArray(d.graph.missing) && d.graph.missing.length === 0, `credential ${short(d.graph)}`);
        assert(d.from === `AIMEAT <${MAILBOX}>`, `from ${d.from}`);
        assert(!JSON.stringify(s.body).includes(SECRET), 'the client secret must never be in the status');
        assert(d.last_sent_at, 'the verification mail counts as the last mail sent');
    });

    await test('the operator\'s test mail goes through Graph on the same token', async () => {
        const before = fake!.tokenRequests.length;
        const r = await testMail(opToken, `egtest${STAMP}@aimeat.test`);
        assert(r.status === 200 && r.body.data.sent === true && r.body.data.transport === 'graph', `test mail ${r.status} ${short(r.body)}`);
        const got = lastSendTo(`egtest${STAMP}@aimeat.test`);
        assert(got && got.mail.subject === 'AIMEAT Test Email', `subject ${got?.mail.subject}`);
        assert(fake!.tokenRequests.length === before, 'a kept token is reused, not fetched again');
    });

    await test('a token Graph stops accepting is fetched again, and the mail still goes', async () => {
        fake!.revoked.add(fake!.issued.at(-1)!);
        const before = fake!.tokenRequests.length;
        const r = await testMail(opToken, `egrenew${STAMP}@aimeat.test`);
        assert(r.status === 200 && r.body.data.sent === true, `test mail ${r.status} ${short(r.body)}`);
        assert(fake!.tokenRequests.length === before + 1, `one new token request, got ${fake!.tokenRequests.length - before}`);
    });

    console.log('Phase 2 — the failures an operator must tell apart');

    await test('a mailbox the app may not send from: sent false, GRAPH_MAILBOX_FORBIDDEN on the answer and the status', async () => {
        const denied = { status: 403, body: { error: { code: 'ErrorAccessDenied', message: 'Access is denied. Check credentials and try again.' } } };
        // The first attempt and its three retries.
        fake!.graphAnswers.push(denied, denied, denied, denied);
        const r = await testMail(opToken, `egdeny${STAMP}@aimeat.test`);
        assert(r.status === 200 && r.body.data.sent === false, `test mail ${r.status} ${short(r.body)}`);
        assert(r.body.data.error?.code === 'GRAPH_MAILBOX_FORBIDDEN' && r.body.data.error.status === 403, `error ${short(r.body.data.error)}`);
        assert(/Mail\.Send/.test(r.body.data.error.message), `the reason names the permission: ${r.body.data.error.message}`);
        const s = await json('/v1/admin/email/status', { headers: bearer(opToken) });
        assert(s.body.data.last_failure?.code === 'GRAPH_MAILBOX_FORBIDDEN', `last_failure ${short(s.body.data.last_failure)}`);
    });

    await test('a credential Entra refuses: sent false, ENTRA_CREDENTIAL_REJECTED, and nothing reaches Graph', async () => {
        fake!.revoked.add(fake!.issued.at(-1)!);
        fake!.graphAnswers.length = 0;
        fake!.tokenRefusal = { status: 401, body: { error: 'invalid_client', error_description: 'AADSTS7000215: Invalid client secret provided.', error_codes: [7000215] } };
        const sendsBefore = fake!.sends.length;
        try {
            const r = await testMail(opToken, `egcred${STAMP}@aimeat.test`);
            assert(r.status === 200 && r.body.data.sent === false, `test mail ${r.status} ${short(r.body)}`);
            assert(r.body.data.error?.code === 'ENTRA_CREDENTIAL_REJECTED', `error ${short(r.body.data.error)}`);
            // The kept token was revoked, so one send reached Graph and got 401; every later attempt stopped at Entra.
            assert(fake!.sends.length - sendsBefore <= 1, `sends after the refusal: ${fake!.sends.length - sendsBefore}`);
        } finally {
            fake!.tokenRefusal = null;
        }
    });

    await test('with the credential right again, mail goes', async () => {
        const r = await testMail(opToken, `egback${STAMP}@aimeat.test`);
        assert(r.status === 200 && r.body.data.sent === true, `test mail ${r.status} ${short(r.body)}`);
    });

    console.log('Phase 3 — who the operator\'s mail to a group reaches');

    /** An account whose address is confirmed with the code that was mailed to it. */
    async function confirmed(name: string): Promise<string> {
        const address = `${name}@aimeat.test`;
        const reg = await json('/v1/ghii', {
            method: 'POST', body: JSON.stringify({ username: name, display_name: name, password: OWNER_PASSWORD, email: address }),
        });
        assert(reg.status === 201, `register ${reg.status}: ${short(reg.body)}`);
        const code = /\b\d{6}\b/.exec((await waitForSendTo(address)).mail.text)?.[0];
        const ok = await json('/v1/ghii/verify-email', { method: 'POST', body: JSON.stringify({ verification_id: reg.body.data.verification_id, code }) });
        assert(ok.status === 200, `verify ${ok.status}: ${short(ok.body)}`);
        return address;
    }

    // F-8826c79972 (security review portion 37): a deactivated account gets no group mail, is counted
    // in the status and in the send's answer, and is a recipient again after the reactivation.
    await test('a group send skips a deactivated account, counts it, and reaches it again when it is active', async () => {
        const off = `egoff${STAMP}`;
        const offAddress = await confirmed(off);
        const onAddress = await confirmed(`egon${STAMP}`);
        const reach = async () => (await json('/v1/admin/email/status', { headers: bearer(opToken) })).body.data.recipients;
        const send = (subject: string) => json('/v1/admin/email/send-group', {
            method: 'POST', headers: bearer(opToken), body: JSON.stringify({ group: 'all', subject, body: 'To active accounts.' }),
        });
        const arrived = async (address: string, subject: string): Promise<boolean> => {
            for (let i = 0; i < 100; i++) {
                if (lastSendTo(address)?.mail.subject === subject) return true;
                await sleep(100);
            }
            return false;
        };
        const before = await reach();
        const disabled = await json(`/v1/admin/owners/${off}/disable`, { method: 'POST', headers: bearer(opToken) });
        assert(disabled.status === 200, `disable ${disabled.status}: ${short(disabled.body)}`);
        const during = await reach();
        assert(during.deactivated === before.deactivated + 1 && during.with_address === before.with_address - 1,
            `the status must count it as deactivated: ${short(during)} after ${short(before)}`);
        const first = `Active only ${STAMP}`;
        const skipped = await send(first);
        assert(skipped.status === 200 && skipped.body.data.skipped_deactivated === during.deactivated && skipped.body.data.total === during.with_address,
            `the send must skip what the status counted: ${short(skipped.body.data)}`);
        assert(await arrived(onAddress, first), 'the active account gets the group mail');
        await sleep(500);
        assert(lastSendTo(offAddress)?.mail.subject !== first, 'a deactivated account must get no group mail');
        const enabled = await json(`/v1/admin/owners/${off}/enable`, { method: 'POST', headers: bearer(opToken) });
        assert(enabled.status === 200, `enable ${enabled.status}: ${short(enabled.body)}`);
        const second = `Active again ${STAMP}`;
        const again = await send(second);
        assert(again.status === 200, `second send ${again.status}: ${short(again.body)}`);
        assert(await arrived(offAddress, second), 'an account that is active again gets the group mail');
    });
}

try {
    await run();
} catch (err) {
    // A crash outside a test counts as a failed test, with the node's last log lines.
    await test('the run completes', () => assert(false, `${(err as Error).message}\n${nodeLog.slice(-3000)}`));
} finally {
    await stopAll();
}
finish();

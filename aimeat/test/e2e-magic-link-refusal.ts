/**
 * @file test/e2e-magic-link-refusal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The email sign-in paths, driven end to end for the first time — and the refusal that
 *   used to arrive after the damage.
 *
 *   WHY THIS SUITE EXISTS. `GET /v1/ghii/magic-link/verify` replaced the owner's pinned public key
 *   and the app agent's, and THEN asked whether the account was deactivated. So clicking a sign-in
 *   link for a switched-off account destroyed the person's signing key on a request the node went on
 *   to refuse, and asking for another link is free, so it could be done again. Review item 2.5,
 *   2026-09-06. `POST /v1/ghii/verify-email` had the milder version of the same ordering.
 *
 *   AND WHY IT NEEDED AN SMTP SERVER. Both paths turn on a secret delivered by mail: a six-digit
 *   code, or a link carrying a token. Neither is exposed by any route, and the node's email service
 *   has two states — off, or a real nodemailer transport — so until now the whole family was
 *   untestable and every suite that touched it said so in its header. This starts a REAL SMTP server
 *   in the test process and points a REAL node at it: the node's own email service, the real
 *   transport, the real routes. Nothing here is a stub of our code; the sink is a mailbox, and the
 *   secret comes out of the message the node actually sent.
 *
 *   It runs its own node on its own port because SMTP is process-wide configuration, and the shared
 *   E2E server has email off. That node follows the run's backend (test/helpers/own-node-db.ts).
 *   `E2E_MAGIC_LINK_PORT` moves it (default 28289, with the SMTP sink one port above).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=magic-link-refusal
 * @version-history
 *   2026-12-01 — The press that spends a link (POST /v1/ghii/magic-link/open) refuses a deactivated account too.
 *   2026-10-16 — The node(s) this suite starts follow the run's backend (test/helpers/own-node-db.ts); they were SQLite on both runs (QA audit P1-02).
 *   v1.2.0 — 2026-10-09 — The program endpoint answers no owner key and leaves the registered one in
 *     force (secrets audit 2026-10-09, S2).
 *   v1.1.0 — 2026-09-29 — The emailed link is GET /v1/ghii/magic-link/open, the browser endpoint; it
 *     is refused for a deactivated account before it spends the token, and the API endpoint's
 *     refusal is still asked with the same token.
 *   v1.0.0 — 2026-09-06 — Written with the fix for review item 2.5.
 */
import { createServer, type Server, type Socket } from 'node:net';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { waitForServer } from './helpers/wait-for-server.js';
import { ownerSignIn, OWNER_PASSWORD } from './helpers/owner-login.js';
import { seedPassword } from './helpers/seed-password.js';
import { pressSignInLink } from './helpers/open-sign-in-link.js';
import { ownNodeDb, type OwnNodeDb } from './helpers/own-node-db.js';

const PORT = Number(process.env.E2E_MAGIC_LINK_PORT ?? 28289);
const SMTP_PORT = PORT + 1;
const BASE = `http://127.0.0.1:${PORT}`;
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err) { failed++; console.error(`  ❌ ${name}: ${(err as Error).message}`); if (process.env.E2E_ML_DEBUG) console.error(nodeLog.slice(-4000)); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }
function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }

async function json(path: string, opts: RequestInit = {}): Promise<{ status: number; body: any }> {
    let res: Response | null = null;
    for (let attempt = 0; attempt < 5; attempt++) {
        try {
            res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
            break;
        } catch (err) {
            // The node is still standing extensions up for a few seconds after /v1/spec answers, and
            // a connection made in that window is reset. Retrying beats widening the readiness probe
            // into something that lies about what is ready.
            if (attempt === 4) throw err;
            await sleep(500);
        }
    }
    if (!res) throw new Error('unreachable');
    const ct = res.headers.get('content-type') ?? '';
    const body = res.status === 204 ? null : ct.includes('json') ? await res.json() : { _raw: await res.text() };
    return { status: res.status, body };
}
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

/**
 * A session for an account the web door made. It has no password, and the owner-key sign-in that
 * used to open it is removed in 4.0.0, so the account gets a password in this node's database and
 * signs in with it (helpers/seed-password.ts). Whether the account KEY survived is read separately:
 * the public key the node holds against the one registration returned (storedPublicKey).
 */
async function ownerToken(owner: string): Promise<{ status: number; token: string }> {
    await seedPassword(owner, OWNER_PASSWORD, { sqlitePath: db!.dbUrl || db!.sqlitePath });
    const r = await ownerSignIn(BASE, owner);
    return { status: r.status, token: (r.body?.data?.token ?? '') as string };
}

/** The account public key the node holds, read with the account's own session. */
async function storedPublicKey(token: string): Promise<string> {
    const profile = await json('/v1/ghii/me', { headers: { Authorization: `Bearer ${token}` } });
    assert(profile.status === 200, `GET /v1/ghii/me ${profile.status}`);
    return String(profile.body?.data?.public_key ?? '');
}

// ─── A mailbox, not a mock ────────────────────────────────────────────────────
//
// Enough SMTP for nodemailer to deliver: a greeting, EHLO, MAIL/RCPT, DATA terminated by <CRLF>.<CRLF>,
// QUIT. No TLS is advertised, so the transport stays in the clear against loopback, which is what
// `secure: false` with no auth already means.

const inbox: string[] = [];

function startSmtpSink(): Promise<Server> {
    const CRLF = '\r\n';
    const END_OF_DATA = `${CRLF}.${CRLF}`;
    const server = createServer((socket: Socket) => {
        let buffer = '';
        let inData = false;
        let message = '';
        socket.setEncoding('utf-8');
        socket.write(`220 aimeat-test ESMTP${CRLF}`);
        socket.on('data', chunk => {
            buffer += chunk;
            for (;;) {
                if (inData) {
                    // THE TERMINATOR CAN ARRIVE SPLIT. A <CRLF>.<CRLF> straddling two TCP chunks is
                    // ordinary, so the buffer is never cleared blindly: only what is provably before
                    // the marker is consumed, and the last four characters stay behind.
                    const end = buffer.indexOf(END_OF_DATA);
                    if (end === -1) {
                        if (buffer.length > 4) { message += buffer.slice(0, -4); buffer = buffer.slice(-4); }
                        return;
                    }
                    message += buffer.slice(0, end);
                    buffer = buffer.slice(end + END_OF_DATA.length);
                    inbox.push(message);
                    message = '';
                    inData = false;
                    socket.write(`250 2.0.0 Ok: queued${CRLF}`);
                    continue;
                }
                const nl = buffer.indexOf(CRLF);
                if (nl === -1) return;
                const line = buffer.slice(0, nl);
                buffer = buffer.slice(nl + CRLF.length);
                const verb = line.slice(0, 4).toUpperCase();
                if (verb === 'EHLO') socket.write(`250-aimeat-test${CRLF}250 8BITMIME${CRLF}`);
                else if (verb === 'HELO') socket.write(`250 aimeat-test${CRLF}`);
                else if (verb === 'DATA') { inData = true; socket.write(`354 End data with <CR><LF>.<CR><LF>${CRLF}`); }
                else if (verb === 'QUIT') { socket.write(`221 Bye${CRLF}`); socket.end(); return; }
                else socket.write(`250 2.0.0 Ok${CRLF}`);
            }
        });
        socket.on('error', () => { /* a client hanging up mid-session is not this test's business */ });
    });
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(SMTP_PORT, '127.0.0.1', () => resolve(server));
    });
}

/**
 * Wait for a message to ONE address whose decoded body matches, then return that body.
 *
 * The recipient is not optional politeness: this suite registers two accounts, so a bare
 * "any message with six digits" hands the second account the first one's code.
 */
async function waitForMail(to: string, match: RegExp, timeoutMs = 15_000): Promise<string> {
    const start = Date.now();
    for (;;) {
        for (const raw of inbox) {
            const body = decodeMail(raw);
            if (body.includes(to) && match.test(body)) return body;
        }
        if (Date.now() - start > timeoutMs) {
            throw new Error(`no mail to ${to} matching ${match} after ${timeoutMs}ms (${inbox.length} message(s) received)`);
        }
        await sleep(150);
    }
}

/**
 * Undo the two encodings nodemailer applies to a body, so a six-digit code split by a soft line
 * break is still one number. Quoted-printable first (`=\r\n` joins, `=XX` bytes), then base64 when
 * the whole part is encoded that way.
 */
function decodeMail(raw: string): string {
    let text = raw;
    if (/Content-Transfer-Encoding:\s*base64/i.test(raw)) {
        text = raw.replace(/(?:\r?\n){2}([A-Za-z0-9+/=\r\n]+)$/m, (_m, b64: string) => {
            try { return `\n${Buffer.from(b64.replace(/\s+/g, ''), 'base64').toString('utf-8')}`; } catch { return _m; }
        });
    }
    return text
        .replace(/=\r?\n/g, '')
        .replace(/=([0-9A-F]{2})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

// ─── The node ─────────────────────────────────────────────────────────────────

let node: ChildProcess | null = null;
let nodeLog = '';
let sink: Server | null = null;
const dbDir = mkdtempSync(join(tmpdir(), 'aimeat-magiclink-'));
let db: OwnNodeDb | null = null;

async function startNode(): Promise<void> {
    db = await ownNodeDb(String(PORT), { sqlitePath: join(dbDir, 'magic.db') });
    node = spawn('node', [...nodeEntryArgs(), 'start', ...db.args, '--port', String(PORT)], {
        cwd: process.cwd(),
        env: {
            ...process.env,
            ...db.env,
            AIMEAT_PORT: String(PORT),
            AIMEAT_BASE_URL: BASE,
            AIMEAT_DEFAULT_AGENT_SCOPES: '*',
            // The whole point: a node with email ON, pointed at the sink above.
            AIMEAT_SMTP_HOST: '127.0.0.1',
            AIMEAT_SMTP_PORT: String(SMTP_PORT),
            AIMEAT_SMTP_SECURE: 'false',
            AIMEAT_SMTP_REJECT_UNAUTHORIZED: 'false',
            AIMEAT_SMTP_FROM: 'AIMEAT Test <noreply@aimeat.test>',
            AIMEAT_RL_GLOBAL: '10000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_WORK: '1000', AIMEAT_RL_MEMORY: '1000',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    node.stdout?.on('data', c => { nodeLog += c.toString(); });
    node.stderr?.on('data', c => { nodeLog += c.toString(); });
    await waitForServer(node, BASE, { label: 'the magic-link node' });
}

async function stopAll(): Promise<void> {
    if (node) { node.kill(); node = null; }
    if (sink) { await new Promise<void>(r => sink!.close(() => r())); sink = null; }
    await sleep(300);
    try { rmSync(dbDir, { recursive: true, force: true }); } catch { /* the OS will get it */ }
}

// ─── The run ──────────────────────────────────────────────────────────────────

console.log('\n=== Magic-link and verify-email refuse a deactivated account BEFORE they write ===\n');

async function run() {
    sink = await startSmtpSink();
    await startNode();

    const stamp = Date.now().toString(36);
    const victimName = `mluser${stamp}`;
    const victimEmail = `${victimName}@aimeat.test`;
    let victimPrivKey = '';
    let victimPublicKey = '';
    let opToken = '';

    await test('setup: an operator exists (the first owner of a clean database self-heals into one)', async () => {
        const opName = `mlop${stamp}`;
        const reg = await json('/v1/ghii/register-web', {
            method: 'POST',
            body: JSON.stringify({ username: opName, display_name: 'Magic Link Operator', email: `${opName}@aimeat.test` }),
        });
        assert(reg.status === 201, `operator register ${reg.status}: ${JSON.stringify(reg.body).slice(0, 300)}`);
        // register-web sets no password; ownerToken gives the account one and signs in with it.
        const tok = await ownerToken(opName);
        assert(tok.status === 200 && tok.token.length > 0, `operator token ${tok.status}`);
        opToken = tok.token;
    });

    let verificationId = '';
    await test('setup: the victim registers, and the node really sends the code', async () => {
        const reg = await json('/v1/ghii/register-web', {
            method: 'POST',
            body: JSON.stringify({ username: victimName, display_name: 'Magic Link Victim', email: victimEmail }),
        });
        assert(reg.status === 201, `register ${reg.status}: ${JSON.stringify(reg.body).slice(0, 300)}`);
        victimPrivKey = reg.body.data.private_key;
        victimPublicKey = reg.body.data.public_key;
        verificationId = reg.body.data.verification_id;
        assert(typeof victimPrivKey === 'string' && victimPrivKey.length > 0, 'owner private key returned once');
        assert(typeof verificationId === 'string' && verificationId.length > 0, `verification_id: ${JSON.stringify(reg.body.data).slice(0, 300)}`);
    });

    await test('the six-digit code arrives by mail, and verifying it lights up magic-link sign-in', async () => {
        const mail = await waitForMail(victimEmail, /\b\d{6}\b/);
        const code = /\b(\d{6})\b/.exec(mail)![1];
        const verify = await json('/v1/ghii/verify-email', {
            method: 'POST', body: JSON.stringify({ verification_id: verificationId, code }),
        });
        assert(verify.status === 200, `verify-email ${verify.status}: ${JSON.stringify(verify.body).slice(0, 300)}`);
        assert(verify.body.data.verification_level === 1, `expected level 1, got ${verify.body.data.verification_level}`);
    });

    await test("the owner's key is the one the node holds, which is what the rest of this suite is about", async () => {
        const r = await ownerToken(victimName);
        assert(r.status === 200 && r.token.length > 0, `owner sign-in: ${r.status}`);
        assert(await storedPublicKey(r.token) === victimPublicKey, 'the node must hold the public key registration returned');
        const me = await json(`/v1/ghii/${encodeURIComponent(`${victimName}@${NODE_ID}`)}`);
        assert(me.status === 200, `public profile ${me.status}`);
    });

    let magicToken = '';
    await test('a magic link is sent, and its token is in the message', async () => {
        inbox.length = 0;
        const r = await json('/v1/ghii/magic-link', { method: 'POST', body: JSON.stringify({ email: victimEmail }) });
        assert(r.status === 200, `magic-link ${r.status}`);
        const mail = await waitForMail(victimEmail, /magic-link\/open\?token=/);
        magicToken = /magic-link\/open\?token=([a-f0-9]+)/.exec(mail)![1];
        assert(magicToken.length === 64, `token looks wrong: ${magicToken}`);
    });

    await test('setup: the operator deactivates the account', async () => {
        const r = await json(`/v1/admin/owners/${victimName}/disable`, { method: 'POST', headers: bearer(opToken) });
        assert(r.status === 200, `disable ${r.status}: ${JSON.stringify(r.body).slice(0, 300)}`);
    });

    await test('the emailed link, opened in a browser, is refused for a deactivated account and opens no session', async () => {
        const r = await fetch(`${BASE}/v1/ghii/magic-link/open?token=${magicToken}`, { redirect: 'manual' });
        assert(r.status === 302 && r.headers.get('location') === `${BASE}/?auth_error=ACCOUNT_DISABLED`,
            `expected a redirect naming ACCOUNT_DISABLED, got ${r.status} ${r.headers.get('location')}`);
        assert(!r.headers.getSetCookie().some(c => c.startsWith('aimeat_rt=') && !/aimeat_rt=;/.test(c)), 'no session cookie may be set');
        // The press that spends a link refuses it the same way.
        const pressed = await pressSignInLink(BASE, magicToken);
        assert(pressed.status === 302 && pressed.headers.get('location') === `${BASE}/?auth_error=ACCOUNT_DISABLED`
            && !pressed.headers.getSetCookie().some(c => c.startsWith('aimeat_rt=') && !/aimeat_rt=;/.test(c)),
            `the press must be refused too: ${pressed.status} ${pressed.headers.get('location')}`);
        // The token is not spent by a refusal: the API endpoint below still answers ACCOUNT_DISABLED,
        // not INVALID_TOKEN.
    });

    // ── The finding ──
    await test('the magic link is refused for a deactivated account', async () => {
        const r = await json(`/v1/ghii/magic-link/verify?token=${magicToken}`);
        assert(r.status === 403, `expected 403, got ${r.status}: ${JSON.stringify(r.body).slice(0, 300)}`);
        assert(r.body.error?.code === 'ACCOUNT_DISABLED', `code: ${JSON.stringify(r.body.error)}`);
    });

    await test("…and the refusal did not destroy the owner's signing key on its way out", async () => {
        // THE DEFECT, MEASURED. The re-key ran six lines above the refusal, so the owner's pinned
        // public key was replaced and the replacement was handed to nobody: the person's own private
        // key stopped working on a request the node had refused. Re-enable, then ask the key.
        const en = await json(`/v1/admin/owners/${victimName}/enable`, { method: 'POST', headers: bearer(opToken) });
        assert(en.status === 200, `enable ${en.status}: ${JSON.stringify(en.body).slice(0, 300)}`);

        const r = await ownerToken(victimName);
        assert(r.status === 200 && r.token.length > 0, `owner sign-in after re-enable: ${r.status}`);

        // This is the whole finding: the re-key ran before the refusal, so a request that was denied
        // still replaced the key and handed the replacement to nobody. The key the person holds is
        // theirs only while the node still holds its public half.
        const profile = await json('/v1/ghii/me', { headers: bearer(r.token) });
        assert(profile.status === 200 && profile.body.data.public_key === victimPublicKey,
            `the stored public key must be the one registration returned: ${profile.body?.data?.public_key?.slice(0, 20)} vs ${victimPublicKey.slice(0, 20)}`);
    });

    await test('a deactivated account is not sent a sign-in link at all', async () => {
        const dis = await json(`/v1/admin/owners/${victimName}/disable`, { method: 'POST', headers: bearer(opToken) });
        assert(dis.status === 200, `disable ${dis.status}`);
        inbox.length = 0;
        const r = await json('/v1/ghii/magic-link', { method: 'POST', body: JSON.stringify({ email: victimEmail }) });
        assert(r.status === 200, `the answer must not disclose the account's state, got ${r.status}`);
        await sleep(1500);
        assert(inbox.length === 0, `no link may be sent for a switched-off account, got ${inbox.length} message(s)`);
    });

    await test('…and a live account still gets one, so the fix costs the real path nothing', async () => {
        const en = await json(`/v1/admin/owners/${victimName}/enable`, { method: 'POST', headers: bearer(opToken) });
        assert(en.status === 200, `enable ${en.status}`);
        inbox.length = 0;
        const r = await json('/v1/ghii/magic-link', { method: 'POST', body: JSON.stringify({ email: victimEmail }) });
        assert(r.status === 200, `magic-link ${r.status}`);
        const mail = await waitForMail(victimEmail, /magic-link\/open\?token=/);
        assert(/token=[a-f0-9]{64}/.test(mail), 'the link must carry a token');
    });

    // Secaudit 2026-10, AUTH-3: the spend was a read and a write, so two clicks at once both signed in,
    // and a link stayed good after the person moved their account to another address.
    // The JSON endpoint no longer re-keys the owner or answers an owner key (secrets audit 2026-10-09,
    // S2): the key the account registered with stays the account's key.
    await test('a link is spent once when it is opened four times at the same moment', async () => {
        inbox.length = 0;
        const r = await json('/v1/ghii/magic-link', { method: 'POST', body: JSON.stringify({ email: victimEmail }) });
        assert(r.status === 200, `magic-link ${r.status}`);
        const token = /magic-link\/open\?token=([a-f0-9]+)/.exec(await waitForMail(victimEmail, /magic-link\/open\?token=/))![1];
        const all = await Promise.all([1, 2, 3, 4].map(() => json(`/v1/ghii/magic-link/verify?token=${token}`)));
        const won = all.filter(b => b.status === 200);
        assert(won.length === 1, `exactly one open may sign in, got ${won.length}: ${all.map(b => b.status).join(', ')}`);
        // HOLE (secrets audit 2026-10-09, S2): the answer carried a fresh owner private key, which
        // signs in as the owner and operator past two-step sign-in. A link proves a mailbox only.
        assert(won[0]!.body.data.owner_private_key === undefined, 'the program endpoint must not hand out an owner key');
        assert(!JSON.stringify(won[0]!.body).includes(victimPrivKey), 'nor the registered one');
        const still = await ownerToken(victimName);
        assert(still.status === 200, `owner sign-in after the link: ${still.status}`);
        assert(await storedPublicKey(still.token) === victimPublicKey, 'the registered owner key is still the account key after the link');
    });

    await test('a link mailed before the person changed their address no longer signs in', async () => {
        inbox.length = 0;
        const r = await json('/v1/ghii/magic-link', { method: 'POST', body: JSON.stringify({ email: victimEmail }) });
        assert(r.status === 200, `magic-link ${r.status}`);
        const stale = /magic-link\/open\?token=([a-f0-9]+)/.exec(await waitForMail(victimEmail, /magic-link\/open\?token=/))![1];
        const tok = await ownerToken(victimName);
        assert(tok.status === 200, `owner token ${tok.status}`);
        const moved = await json('/v1/ghii', { method: 'PUT', headers: bearer(tok.token), body: JSON.stringify({ notification_email: `moved.${victimEmail}` }) });
        assert(moved.status === 200, `address change ${moved.status}: ${JSON.stringify(moved.body).slice(0, 300)}`);
        const open = await fetch(`${BASE}/v1/ghii/magic-link/open?token=${stale}`, { redirect: 'manual' });
        assert(open.status === 302 && open.headers.get('location') === `${BASE}/?auth_error=INVALID_TOKEN`,
            `expected the link refused, got ${open.status} ${open.headers.get('location')}`);
    });

    await stopAll();
    console.log(`\nMagic-link refusal E2E: ${passed} passed, ${failed} failed (${passed + failed} total)\n`);
    process.exit(failed > 0 ? 1 : 0);
}

run().catch(async err => { console.error('Suite crashed:', err); await stopAll(); process.exit(1); });

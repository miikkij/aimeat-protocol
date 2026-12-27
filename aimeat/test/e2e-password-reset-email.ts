/**
 * @file test/e2e-password-reset-email.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The password reset takes what the sign-in takes: a username, the account's full
 *   identity on this node, or an email address (services/owner/recovery-address.ts resetAccountName).
 *
 *   WHY. The sign-in field accepted an email, the reset field read one as a username, matched no
 *   account, and still answered that a code was sent, so a person who typed their address waited
 *   for a mail that never came.
 *
 *   WHAT IT PROVES. The code the mail carries is the code the reset accepts with the same address, and
 *   the new password signs the account in. An address no account verified, including one an account
 *   wrote at registration and never confirmed, selects nothing: no mail goes out, and the reset with
 *   it is refused as an unknown code. Mail is read from a real SMTP sink, so "no mail" is measured.
 *
 *   IT RUNS ITS OWN NODE. The shared E2E server has mail off; this one has it on, pointed at the sink
 *   in this process. `E2E_RESET_EMAIL_PORT` moves it (default 28614, the sink one port above).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=password-reset-email
 * @version-history
 *   v1.0.0 — 2026-12-02 — Initial. The case asked with an email fails on the code before
 *     resetAccountName: no mail reached the address.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { startFakeSmtp, type FakeSmtp, type ParsedMail } from './helpers/fake-smtp.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { ownerSignIn } from './helpers/owner-login.js';
import { assert, expectRefusal, finish, json, test } from './helpers/harness.js';

const PORT = Number(process.env.E2E_RESET_EMAIL_PORT ?? 28614);
const SMTP_PORT = PORT + 1;
const BASE = `http://127.0.0.1:${PORT}`;
const STAMP = Date.now().toString(36).slice(-6);

const alice = `prealice${STAMP}`;
const aliceEmail = `${alice}@aimeat.test`;
const bob = `prebob${STAMP}`;
const bobEmail = `${bob}@aimeat.test`;
const nobodyEmail = `prenobody${STAMP}@aimeat.test`;
const PASSWORD = 'ResetByMail-9x';

let node: ChildProcess | null = null;
let smtp: FakeSmtp | null = null;
let nodeLog = '';

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));
const short = (v: unknown): string => JSON.stringify(v).slice(0, 300);
/** A client address of its own: the reset routes allow three requests per address in ten minutes. */
let clientSeq = 0;
const client = (): Record<string, string> => ({ 'X-Forwarded-For': `203.0.113.${++clientSeq}` });
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    json(`${BASE}${path}`, { method: 'POST', headers, body: JSON.stringify(body), retry429: false });
const sixDigits = (mail: ParsedMail): string => {
    const m = /\b(\d{6})\b/.exec(mail.text);
    assert(m, `no six-digit code in the mail: ${mail.text.slice(0, 300)}`);
    return m[1];
};

async function startNode(): Promise<void> {
    smtp = await startFakeSmtp({ port: SMTP_PORT });
    const db = await ownNodeDb(String(PORT));
    node = spawn('node', [...nodeEntryArgs(), 'start', ...db.args, '--port', String(PORT)], {
        cwd: process.cwd(),
        env: {
            ...process.env, ...db.env,
            AIMEAT_PORT: String(PORT), AIMEAT_BASE_URL: BASE,
            AIMEAT_SMTP_HOST: '127.0.0.1', AIMEAT_SMTP_PORT: String(SMTP_PORT), AIMEAT_SMTP_SECURE: 'false',
            AIMEAT_SMTP_REJECT_UNAUTHORIZED: 'false', AIMEAT_SMTP_FROM: 'AIMEAT Test <noreply@aimeat.test>',
            // The per-address limits read X-Forwarded-For from this process only (client()).
            AIMEAT_TRUST_PROXY: 'loopback',
            AIMEAT_LOGIN_TARPIT_ENABLED: 'false',
            AIMEAT_LOGIN_RATE_LIMIT_MAX: '1000',
            AIMEAT_RL_GLOBAL: '10000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_WORK: '1000', AIMEAT_RL_MEMORY: '1000',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    node.stdout?.on('data', c => { nodeLog += c.toString(); });
    node.stderr?.on('data', c => { nodeLog += c.toString(); });
    await waitForServer(node, BASE, { label: 'the reset node' });
}

async function stopAll(): Promise<void> {
    if (node) {
        const dying = node;
        node = null;
        dying.kill();
        await Promise.race([once(dying, 'exit'), sleep(15_000)]);
    }
    if (smtp) { await smtp.close(); smtp = null; }
}

async function run(): Promise<void> {
    await startNode();
    console.log('\n=== Password reset by email address ===\n');

    await test('setup: alice has a verified address, bob registered one he never confirmed', async () => {
        const reg = await post('/v1/ghii', { username: alice, display_name: 'Alice', password: PASSWORD });
        assert(reg.status === 201, `register ${alice}: ${reg.status} ${short(reg.body)}`);
        const signIn = await ownerSignIn(BASE, alice, PASSWORD);
        assert(signIn.status === 200 && signIn.body?.data?.token, `sign-in ${alice}: ${signIn.status} ${short(signIn.body)}`);
        const auth = { Authorization: `Bearer ${signIn.body.data.token}` };
        const ask = await post('/v1/ghii/email/verify', { email: aliceEmail }, auth);
        assert(ask.status === 200, `email/verify ${ask.status}: ${short(ask.body)}`);
        const code = sixDigits(await smtp!.waitForMail(aliceEmail, /\b\d{6}\b/));
        const confirm = await post('/v1/ghii/email/confirm', { verification_id: ask.body.data.verification_id, code }, auth);
        assert(confirm.status === 200 && confirm.body.data.verified === true, `email/confirm ${confirm.status}: ${short(confirm.body)}`);

        const bobReg = await post('/v1/ghii', { username: bob, display_name: 'Bob', password: PASSWORD, email: bobEmail }, client());
        assert(bobReg.status === 201, `register ${bob}: ${bobReg.status} ${short(bobReg.body)}`);
        await sleep(500);
    });

    await test('a reset asked with the verified email mails the code there, and the reset takes the same address', async () => {
        smtp!.clear();
        const ip = client();
        const ask = await post('/v1/ghii/password/reset-request', { username: aliceEmail.toUpperCase() }, ip);
        assert(ask.status === 200, `reset-request ${ask.status}: ${short(ask.body)}`);
        const mail = await smtp!.waitForMail(aliceEmail, /\b\d{6}\b/);
        assert(mail.subject === 'Your AIMEAT password reset code', `the reset mail must say it is a reset code: ${mail.subject}`);
        const newPassword = 'ByEmailReset-9x';
        const reset = await post('/v1/ghii/password/reset', { username: aliceEmail, code: sixDigits(mail), newPassword }, ip);
        assert(reset.status === 200, `password/reset by email ${reset.status}: ${short(reset.body)}`);
        const login = await ownerSignIn(BASE, alice, newPassword);
        assert(login.status === 200, `the new password must sign in the account the email selected: ${login.status} ${short(login.body)}`);
    });

    await test('the username and the full identity still select the account', async () => {
        smtp!.clear();
        const ip = client();
        assert((await post('/v1/ghii/password/reset-request', { username: alice }, ip)).status === 200, 'reset-request by username');
        await smtp!.waitForMail(aliceEmail, /\b\d{6}\b/);
        const me = await ownerSignIn(BASE, alice, 'ByEmailReset-9x');
        const ghii = String(me.body?.data?.ghii?.ghii ?? '');
        assert(ghii.startsWith(`${alice}@`), `the sign-in names the account's identity: ${short(me.body?.data)}`);
        smtp!.clear();
        assert((await post('/v1/ghii/password/reset-request', { username: ghii }, ip)).status === 200, 'reset-request by identity');
        await smtp!.waitForMail(aliceEmail, /\b\d{6}\b/);
    });

    await test('an address no account verified gets no code, and a reset with it is refused as an unknown code', async () => {
        smtp!.clear();
        const ip = client();
        const unknown = await post('/v1/ghii/password/reset-request', { username: nobodyEmail }, ip);
        assert(unknown.status === 200, `an unknown address answers as a known one does: ${unknown.status} ${short(unknown.body)}`);
        const unproven = await post('/v1/ghii/password/reset-request', { username: bobEmail }, ip);
        assert(unproven.status === 200, `reset-request ${unproven.status}: ${short(unproven.body)}`);
        await sleep(1500);
        assert(smtp!.mailTo(nobodyEmail).length === 0, 'no code may go to an address no account holds');
        assert(smtp!.mailTo(bobEmail).length === 0, 'an address the account never confirmed selects nothing, so no code goes there');
        const reset = await post('/v1/ghii/password/reset', { username: nobodyEmail, code: '123456', newPassword: 'NotApplied-9x' }, client());
        expectRefusal(reset, 400, 'INVALID_CODE');
    });
}

try {
    await run();
} catch (err) {
    console.error(`  ❌ the suite stopped: ${(err as Error).message}`);
    if (process.env.E2E_EMAIL_DEBUG) console.error(nodeLog.slice(-4000));
} finally {
    await stopAll();
}
finish();

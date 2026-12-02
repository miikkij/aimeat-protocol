/**
 * @file test/e2e-email-delivery.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every way this node sends mail, driven over HTTP against a real SMTP server, with the
 *   assertions made on the message that arrived.
 *
 *   WHY THIS SUITE EXISTS. `src/services/email.ts` and `src/services/email/templates.ts` were never
 *   executed by any suite in the sweep. Every `.env.test.*` leaves AIMEAT_SMTP_HOST unset, so
 *   `config.emailEnabled` is false, `createEmailService()` returns the disabled stub, and every
 *   caller sits behind `if (emailSvc?.enabled)`. The templates had unit tests; the transport, the
 *   retry, the subjects, the attachment path and the eleven doors that reach them had nothing. A
 *   defect in any of them would have shipped green.
 *
 *   WHAT IT PROVES, AND WHAT WOULD BE WORTHLESS. "A message arrived" is close to no assertion at
 *   all, because the failure this catches is a message that arrives WRONG. So every case reads the
 *   content back: the six-digit code in the mail is the code the API then accepts, the link in the
 *   mail is a link that opens, the subject names the organism it invites you to, the access code is
 *   the password that signs the account in, the credentials mail carries the password the login
 *   issued, and the invoice mail carries two attachments with their filenames, base64-encoded, a
 *   Reply-To and the AI-disclosure header.
 *
 *   IT RUNS ITS OWN NODE. SMTP is process-wide configuration and the shared E2E server has email
 *   off, so this spawns a node of its own on its own port with AIMEAT_SMTP_* pointed at the sink in
 *   this process. That node's database follows the run's backend (test/helpers/own-node-db.ts), and
 *   the suite seeds passwords into that same database. `E2E_EMAIL_PORT` moves it (default 28294,
 *   with the SMTP sink one port above).
 *
 *   THE TRANSPORT AUTHENTICATES. AIMEAT_SMTP_USER is set, so `createEmailService()` builds its
 *   transport down the `auth:` branch and the sink counts the AUTH command. Without it that branch
 *   is dead code in every test that will ever run.
 * @structure
 *   - Phase 0: the node, the sink, an operator
 *   - Phase 1: verification codes (three doors) and the magic link
 *   - Phase 2: invitations (organism email, access key, first-login credentials, node registration,
 *     contact) and the notification door
 *   - Phase 3: the admin email doors, including all three of the test route's templates
 *   - Phase 4: the outbound door with attachments, Reply-To and a custom header
 *   - Phase 5: the refusals
 * @usage
 *   cd aimeat && pnpm exec node --import tsx test/e2e-email-delivery.ts
 *   cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=email-delivery
 * @version-history
 *   2026-12-02 — The password reset takes the account's verified email in place of the username, and an
 *     email no account verified gets no code.
 *   2026-12-01 — The emailed link signs in on the person's press after its GET (helpers/open-sign-in-link.ts).
 *   2026-11-15 — Audit M153: a repeat registration invite for the same address mails nothing more.
 *   2026-11-15 — The key template's footer reads "Sent by AIMEAT"; the assertion follows the text.
 *   2026-11-08 — An address proven before a code key's first sign-in gets no credentials mail; the
 *     first sign-in's answer carries them (ruling 1, secaudit2026nov08 round 14b).
 *   2026-11-05 — The first sign-in's credentials mail waits for a verified address: the first sign-in
 *     sends nothing and says so, and verifying the address sends it (Jouni 2026-11-05, decision 14a).
 *     The operator's group mail skips an unverified address and says how many, and app invitations an
 *     agent sends by email count against the account's emailed-invitation allowance (decision 14a).
 *   2026-11-02 — The emailed link's refresh cookie is found on any Set-Cookie line, since aimeat_session_hint
 *     comes before it (fbf5ec149).
 *   2026-10-31 — A notification with email: true is mailed to the owner, at most ten a day (v31 K46),
 *     with Reply-To from email.reply_to when it is set, and an address that does not parse is refused.
 *   2026-10-31 — The auth prelude says linkFirst only on a node with a purchase plan (v28 #7).
 *   2026-10-16 — A marketing newsletter: the sender footer from outbound.sender, the List-Unsubscribe
 *     and List-Unsubscribe-Post headers, the body vocabulary escaped, a lead image; the RFC 8058
 *     one-click POST to the header's address opts the reader out and the next newsletter is refused.
 *   2026-10-16 — The node(s) this suite starts follow the run's backend (test/helpers/own-node-db.ts); they were SQLite on both runs (QA audit P1-02).
 *   2026-10-15 —The registration invite on a mailing node answers `sent`, and GET / offers it in getting_started (feature-list audit #23).
 *   2026-10-16 — The mailed registration link is accepted end to end: the account the person names, its session, its password, and a second accept refused INVITE_USED (QA audit F02a-04).
 *   2026-10-16 — The password reset limit is one bucket per address: a fourth reset carrying another identity's token is refused (QA audit F02a-02).
 *   2026-10-15 — The registration invite on a mailing node answers `sent`, and GET / offers it in getting_started (feature-list audit #23).
 *   v1.3.0 -- 2026-09-30 -- The organism invitation names the inviter by display name, is written in
 *     the language the inviter asks for (`locale`), and refuses a language it has no template for
 *     before storing or sending anything.
 *   v1.2.0 -- 2026-09-29 -- Password reset: the mail is the reset template, and asked twice only the
 *     newest code works (SQLite had checked the oldest).
 *   v1.1.0 -- 2026-09-29 -- The magic link in the mail is the browser endpoint /v1/ghii/magic-link/open:
 *     opening it sets the refresh cookie and redirects, and the refreshed session is the account's.
 *   v1.0.0 -- 2026-09-08 -- Initial. Written with the fix for sendWithAttachments dropping opts.headers.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { ownNodeDb, type OwnNodeDb } from './helpers/own-node-db.js';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeSmtp, decodeWords, type FakeSmtp, type ParsedMail } from './helpers/fake-smtp.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { ownerSignIn, OWNER_PASSWORD } from './helpers/owner-login.js';
import { seedPassword } from './helpers/seed-password.js';
import { openInBrowser } from './helpers/open-sign-in-link.js';

const PORT = Number(process.env.E2E_EMAIL_PORT ?? 28294);
const SMTP_PORT = PORT + 1;
const BASE = `http://127.0.0.1:${PORT}`;
const STAMP = Date.now().toString(36).slice(-6);

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => Promise<void>): Promise<void> {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err) {
        failed++;
        console.error(`  ❌ ${name}: ${(err as Error).message}`);
        if (process.env.E2E_EMAIL_DEBUG) console.error(nodeLog.slice(-4000));
    }
}
function assert(cond: unknown, msg: string): asserts cond { if (!cond) throw new Error(msg); }
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

async function json(path: string, opts: RequestInit = {}): Promise<{ status: number; body: any }> {
    let res: Response | null = null;
    for (let attempt = 0; attempt < 5; attempt++) {
        try {
            res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
            break;
        } catch (err) {
            // Extensions keep mounting for a few seconds after /v1/spec answers, and a connection
            // made in that window is reset. Retrying beats widening the readiness probe into
            // something that lies about what is ready.
            if (attempt === 4) throw err;
            await sleep(500);
        }
    }
    if (!res) throw new Error('unreachable');
    const ct = res.headers.get('content-type') ?? '';
    const body = res.status === 204 ? null : ct.includes('json') ? await res.json() : { _raw: await res.text() };
    return { status: res.status, body };
}
const bearer = (t: string): Record<string, string> => ({ Authorization: `Bearer ${t}` });
/** A client address of its own, so a case does not spend the per-address limit of the cases before it. */
let clientSeq = 0;
const client = (): Record<string, string> => ({ 'X-Forwarded-For': `203.0.113.${++clientSeq}` });
const short = (v: unknown): string => JSON.stringify(v).slice(0, 300);

/**
 * A session for an account the web door made, which has no password. The owner-key sign-in that
 * used to open it is removed in 4.0.0, so the account gets a password in this node's database and
 * signs in with it (helpers/seed-password.ts).
 */
async function ownerToken(owner: string): Promise<string> {
    await seedPassword(owner, OWNER_PASSWORD, { sqlitePath: db!.dbUrl || db!.sqlitePath });
    const r = await ownerSignIn(BASE, owner);
    assert(r.status === 200 && r.body?.data?.token, `owner token for ${owner}: ${r.status} ${short(r.body)}`);
    return r.body.data.token as string;
}

/** Register through the web door (which is the door that mails a verification code) and sign in. */
async function registerWeb(username: string, email: string, displayName: string): Promise<{ token: string; verificationId: string; privateKey: string }> {
    const reg = await json('/v1/ghii/register-web', {
        method: 'POST',
        body: JSON.stringify({ username, display_name: displayName, email }),
    });
    assert(reg.status === 201, `register-web ${username}: ${reg.status} ${short(reg.body)}`);
    return {
        token: await ownerToken(username),
        verificationId: reg.body.data.verification_id as string,
        privateKey: reg.body.data.private_key as string,
    };
}

const sixDigits = (mail: ParsedMail): string => {
    const m = /\b(\d{6})\b/.exec(mail.text);
    assert(m !== null, `no six-digit code in the message: ${mail.text.slice(0, 400)}`);
    return m[1];
};

// ─── The node and the sink ────────────────────────────────────────────────────

let node: ChildProcess | null = null;
let nodeLog = '';
let smtp: FakeSmtp | null = null;
const dbDir = mkdtempSync(join(tmpdir(), 'aimeat-email-'));
let db: OwnNodeDb | null = null;

async function startNode(): Promise<void> {
    db = await ownNodeDb(String(PORT), { sqlitePath: join(dbDir, 'email.db') });
    node = spawn('node', [...nodeEntryArgs(), 'start', ...db.args, '--port', String(PORT)], {
        cwd: process.cwd(),
        env: {
            ...process.env,
            ...db.env,
            AIMEAT_PORT: String(PORT),
            AIMEAT_BASE_URL: BASE,
            AIMEAT_DEFAULT_AGENT_SCOPES: '*',
            // The whole point: a node with email ON, pointed at the sink in this process, and
            // authenticating, so the transport's `auth:` branch is executed rather than skipped.
            AIMEAT_SMTP_HOST: '127.0.0.1',
            AIMEAT_SMTP_PORT: String(SMTP_PORT),
            AIMEAT_SMTP_SECURE: 'false',
            AIMEAT_SMTP_REJECT_UNAUTHORIZED: 'false',
            AIMEAT_SMTP_USER: 'aimeat-test',
            AIMEAT_SMTP_PASS: 'aimeat-test-secret',
            AIMEAT_SMTP_FROM: 'AIMEAT Test <noreply@aimeat.test>',
            // The per-address limits read X-Forwarded-For from this process only (helper client()).
            AIMEAT_TRUST_PROXY: 'loopback',
            AIMEAT_LOGIN_TARPIT_ENABLED: 'false',
            AIMEAT_LOGIN_RATE_LIMIT_MAX: '1000',
            AIMEAT_OUTBOUND_DAILY_LIMIT: '200',
            AIMEAT_RL_GLOBAL: '10000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_WORK: '1000', AIMEAT_RL_MEMORY: '1000',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    node.stdout?.on('data', c => { nodeLog += c.toString(); });
    node.stderr?.on('data', c => { nodeLog += c.toString(); });
    await waitForServer(node, BASE, { label: 'the mail node' });
}

async function stopAll(): Promise<void> {
    if (node) {
        const dying = node;
        node = null;
        dying.kill();
        // The coverage preload defers the signal and gives the node four seconds to write its
        // snapshot. Exiting this process before it has is how a measured run loses the measure.
        await Promise.race([once(dying, 'exit'), sleep(15_000)]);
    }
    if (smtp) { await smtp.close(); smtp = null; }
    try { rmSync(dbDir, { recursive: true, force: true }); } catch { /* the OS will get it */ }
}

// ─── The run ──────────────────────────────────────────────────────────────────

console.log('\n=== Email delivery: every send path, against a real SMTP server ===\n');

const opName = `edop${STAMP}`;
const opEmail = `${opName}@aimeat.test`;
const mlName = `edml${STAMP}`;
const mlEmail = `${mlName}@aimeat.test`;
const recName = `edrec${STAMP}`;
const recEmail = `${recName}@aimeat.test`;
const recPassword = 'RecoverMe9x';
const inviteeEmail = `edinv${STAMP}@aimeat.test`;
const invitedName = `edivr${STAMP}`;
const invitedEmail = `${invitedName}@aimeat.test`;
const confirmName = `edivc${STAMP}`;
const confirmEmail = `${confirmName}@aimeat.test`;
const strangerEmail = `edstr${STAMP}@aimeat.test`;
const keyName = `edkey${STAMP}`;
const keyEmail = `${keyName}@aimeat.test`;
const KEY_CODE = 'KeyAccess9x';
const regInviteEmail = `edreg${STAMP}@aimeat.test`;
const contactInviteEmail = `edcon${STAMP}@aimeat.test`;
const outboundEmail = `edout${STAMP}@aimeat.test`;
const newsletterEmail = `ednews${STAMP}@aimeat.test`;
let newsletterContactId = '';
let newsletterUnsubscribeUrl = '';
const ORG_NAME = `Email Delivery Org ${STAMP}`;

async function run(): Promise<void> {
    smtp = await startFakeSmtp({ port: SMTP_PORT, requireAuth: true });
    await startNode();

    let opToken = '';
    let opVerificationId = '';
    let recToken = '';
    let organismId = '';
    let regInviteToken = '';

    console.log('Phase 0 — the operator, and a transport that authenticates');

    await test('the first owner of a clean database registers and is the operator', async () => {
        const op = await registerWeb(opName, opEmail, 'Email Delivery Operator');
        opToken = op.token;
        opVerificationId = op.verificationId;
        const status = await json('/v1/admin/email/status', { headers: bearer(opToken) });
        assert(status.status === 200, `admin email status ${status.status}: ${short(status.body)}`);
        assert(status.body.data.enabled === true, 'the node under test must have email ON');
        assert(status.body.data.smtp_user_configured === true, 'the transport must be configured with credentials');
    });

    await test('the sign-in dialog is told this node sends mail, so it offers the emailed sign-in link', async () => {
        const lib = await fetch(`${BASE}/v1/libs/aimeat-auth.js`).then(r => r.text());
        assert(lib.includes('"emailLogin":true'), `the auth prelude must say emailLogin true: ${lib.slice(0, 400)}`);
    });

    await test('on a node bought from the store the sign-in dialog opens on the emailed link; elsewhere on the password (v28 #7)', async () => {
        // The source was broken: a buyer's own node opened its top-bar sign-in on the password form,
        // although the buyer has no password and the store promised none.
        const prelude = async () => (await fetch(`${BASE}/v1/libs/aimeat-auth.js`).then(r => r.text())).slice(0, 2000);
        assert((await prelude()).includes('"linkFirst":false'), 'a node with no purchase plan keeps the password first');
        const set = (value: string) => json('/v1/admin/config', {
            method: 'PUT', headers: { ...bearer(opToken), 'Content-Type': 'application/json' },
            body: JSON.stringify({ changes: [{ path: 'site.purchase_plan', value }] }),
        });
        const on = await set('Solo');
        assert(on.status === 200, `setting site.purchase_plan: ${on.status} ${short(on.body)}`);
        try {
            assert((await prelude()).includes('"linkFirst":true'), 'a store-bought node opens on the emailed link');
        } finally {
            await set('');
        }
        assert((await prelude()).includes('"linkFirst":false'), 'clearing the plan restores the password first');

        // The node's own language travels in the libraries' prelude, which reads it before the
        // browser's (crew32 check: the pill spoke English on a Finnish place). The source was broken.
        assert(!(await prelude()).includes('"defaultLocale"'), 'no node language named, none in the prelude');
        const lang = (value: string) => json('/v1/admin/config', {
            method: 'PUT', headers: { ...bearer(opToken), 'Content-Type': 'application/json' },
            body: JSON.stringify({ changes: [{ path: 'site.default_locale', value }] }),
        });
        assert((await lang('fi')).status === 200, 'setting site.default_locale');
        try {
            assert((await prelude()).includes('"defaultLocale":"fi"'), 'the prelude names the node\'s language');
        } finally {
            await lang('');
        }
    });

    await test('the node authenticated to the SMTP server, so the transport built its auth branch', async () => {
        // Registration above already sent one message, so at least one session has completed.
        assert(smtp!.authAttempts > 0, `expected an AUTH command, got ${smtp!.authAttempts}`);
    });

    console.log('\nPhase 1 — verification codes and the magic link');

    await test('registration mails a six-digit code, and that code is what verify-email accepts', async () => {
        const mail = await smtp!.waitForMail(opEmail, /\b\d{6}\b/);
        assert(mail.subject === 'Your AIMEAT Verification Code', `subject: ${mail.subject}`);
        assert(/Email Verification/.test(mail.text), `the verification template must render its heading: ${mail.text.slice(0, 200)}`);
        // The registration response carried the id; the code comes only from the mailbox.
        const reg = smtp!.mailTo(opEmail);
        assert(reg.length >= 1, 'the operator got no mail at all');
        const code = sixDigits(mail);
        const verify = await json('/v1/ghii/verify-email', {
            method: 'POST',
            body: JSON.stringify({ verification_id: opVerificationId, code }),
        });
        assert(verify.status === 200, `verify-email ${verify.status}: ${short(verify.body)}`);
        assert(verify.body.data.verification_level === 1, `expected level 1, got ${verify.body.data.verification_level}`);
    });

    await test('a notification with email: true is mailed to the owner\'s verified address, at most 10 a day from one sender (v31 K46)', async () => {
        // The source was broken: a notification reached the bell and the devices only, so an agent
        // asked to send its morning summary by email had no way to do it.
        const post = (b: Record<string, unknown>) => json('/v1/notifications', {
            method: 'POST', headers: { ...bearer(opToken), 'Content-Type': 'application/json' }, body: JSON.stringify(b),
        });
        smtp!.clear();
        const quiet = await post({ title: 'No mail for this one' });
        assert(quiet.status === 201 && quiet.body.data.emailed === 'not_asked', `without email: ${quiet.status} ${short(quiet.body)}`);
        const r = await post({ title: 'Aamun uutiskatsaus on valmis', body: 'Viisi kohtaa lähteineen.', link: '/v1/home', email: true });
        assert(r.status === 201 && r.body.data.emailed === 'sent', `with email: ${r.status} ${short(r.body)}`);
        const mail = await smtp!.waitForMail(opEmail, /Aamun uutiskatsaus/);
        assert(/Viisi kohtaa/.test(mail.text) && mail.text.includes('/v1/home'), `the mail carries the body and the link: ${mail.text.slice(0, 300)}`);
        assert(smtp!.mailTo(opEmail).length === 1, `one mail, for the one that asked: ${smtp!.mailTo(opEmail).length}`);
        assert(!mail.headers['reply-to'], `no Reply-To while email.reply_to is empty: ${mail.headers['reply-to']}`);
        // email.reply_to (Jouni, 2026-10-31 20.14): the owner's reply to an agent's report goes where
        // somebody reads it. The source was broken: the node's sends carried no Reply-To at all.
        const setReplyTo = (value: string) => json('/v1/admin/config', {
            method: 'PUT', headers: { ...bearer(opToken), 'Content-Type': 'application/json' },
            body: JSON.stringify({ changes: [{ path: 'email.reply_to', value }] }),
        });
        const badAddr = await setReplyTo('not an address');
        assert(badAddr.status === 400, `an address that does not parse is refused: ${badAddr.status} ${short(badAddr.body)}`);
        const on = await setReplyTo('support@example.org');
        assert(on.status === 200, `setting email.reply_to: ${on.status} ${short(on.body)}`);
        try {
            smtp!.clear();
            const r2 = await post({ title: 'Toinen katsaus', email: true });
            assert(r2.body.data.emailed === 'sent', `second report: ${short(r2.body)}`);
            const replied = await smtp!.waitForMail(opEmail, /Toinen katsaus/);
            assert(replied.headers['reply-to'] === 'support@example.org', `Reply-To is the setting: ${replied.headers['reply-to']}`);
        } finally {
            await setReplyTo('');
        }
        const bad = await post({ title: 'x', email: 'yes' });
        assert(bad.status === 400, `a non-boolean email is refused: ${bad.status}`);
        let last = '';
        for (let i = 0; i < 9; i++) last = (await post({ title: `report ${i}`, email: true })).body.data.emailed;
        assert(last === 'limit', `the eleventh in a day is not mailed: ${last}`);
    });

    let magicToken = '';
    await test('a magic link is mailed, and the link in the message signs the account in', async () => {
        const ml = await registerWeb(mlName, mlEmail, 'Magic Link Reader');
        const codeMail = await smtp!.waitForMail(mlEmail, /\b\d{6}\b/);
        const v = await json('/v1/ghii/verify-email', {
            method: 'POST', body: JSON.stringify({ verification_id: ml.verificationId, code: sixDigits(codeMail) }),
        });
        assert(v.status === 200, `verify-email ${v.status}: ${short(v.body)}`);

        const req = await json('/v1/ghii/magic-link', { method: 'POST', body: JSON.stringify({ email: mlEmail }) });
        assert(req.status === 200, `magic-link ${req.status}: ${short(req.body)}`);
        // The emailed link is the browser endpoint: with the person's press it opens an owner session and redirects.
        const mail = await smtp!.waitForMail(mlEmail, /magic-link\/open\?token=/);
        assert(mail.subject === 'Your AIMEAT Login Link', `subject: ${mail.subject}`);
        assert(/Sign In to AIMEAT/.test(mail.text), 'the magic-link template must render its heading');
        magicToken = /magic-link\/open\?token=([a-f0-9]{64})/.exec(mail.text)![1];

        const opened = await openInBrowser(`${BASE}/v1/ghii/magic-link/open?token=${magicToken}`);
        assert(opened.status === 302 && opened.location === `${BASE}/` && !!opened.rt, `the emailed link must sign in and redirect: ${opened.status} ${opened.location}`);
        const refresh = await json('/v1/auth/refresh', { method: 'POST', headers: { Cookie: `aimeat_rt=${encodeURIComponent(opened.rt!)}`, 'X-AIMEAT-Refresh': '1' } });
        assert(refresh.status === 200, `the session must refresh: ${refresh.status} ${short(refresh.body)}`);
        const me = await json('/v1/ghii/me', { headers: bearer(refresh.body.data.token) });
        assert(me.status === 200 && JSON.stringify(me.body.data).includes(mlName),
            `the session it opens must be ${mlName}: ${short(me.body)}`);
    });

    await test('the owner door mails a code too, and confirming it verifies the address', async () => {
        const reg = await json('/v1/ghii', {
            method: 'POST',
            body: JSON.stringify({ username: recName, display_name: 'Recovery Reader', password: recPassword }),
        });
        assert(reg.status === 201, `register ${reg.status}: ${short(reg.body)}`);
        const signIn = await ownerSignIn(BASE, recName, recPassword);
        assert(signIn.status === 200 && signIn.body?.data?.token, `sign-in ${recName}: ${signIn.status} ${short(signIn.body)}`);
        recToken = signIn.body.data.token as string;

        const ask = await json('/v1/ghii/email/verify', { method: 'POST', headers: bearer(recToken), body: JSON.stringify({ email: recEmail }) });
        assert(ask.status === 200, `email/verify ${ask.status}: ${short(ask.body)}`);
        const mail = await smtp!.waitForMail(recEmail, /\b\d{6}\b/);
        assert(mail.subject === 'Your AIMEAT Verification Code', `subject: ${mail.subject}`);
        const confirm = await json('/v1/ghii/email/confirm', {
            method: 'POST', headers: bearer(recToken),
            body: JSON.stringify({ verification_id: ask.body.data.verification_id, code: sixDigits(mail) }),
        });
        assert(confirm.status === 200 && confirm.body.data.verified === true, `email/confirm ${confirm.status}: ${short(confirm.body)}`);
    });

    // secaudit2026oct22 (ghii/recovery.ts password-reset-keeps-owner-sessions): a reset is what a person
    // does when someone else may have had the account, so it ends every sign-in session of theirs. The
    // account's agents keep theirs: they are ended from the Agents surface, one at a time.
    let recAgentToken = '';
    await test('the password-reset door mails a code, and the reset it opens really changes the password', async () => {
        const da = await json('/v1/agents/device-authorize', { method: 'POST', body: JSON.stringify({ agent_name: 'keeper', owner: recName }) });
        const v = await json('/v1/agents/verify', { method: 'POST', body: JSON.stringify({ user_code: da.body.data.user_code, action: 'approve', scopes: ['memory:read'], owner_token: recToken }) });
        assert(v.status === 200, `agent approve ${v.status}: ${short(v.body)}`);
        const tk = await json('/v1/agents/device-token', { method: 'POST', body: JSON.stringify({ device_code: da.body.data.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }) });
        recAgentToken = tk.body.token as string;
        assert(typeof recAgentToken === 'string', `agent token: ${short(tk.body)}`);
        const before = await json('/v1/ghii/me', { headers: bearer(recToken) });
        assert(before.status === 200, `the session works before the reset: ${before.status}`);

        smtp!.clear();
        const ask = await json('/v1/ghii/password/reset-request', { method: 'POST', body: JSON.stringify({ username: recName }) });
        assert(ask.status === 200, `reset-request ${ask.status}: ${short(ask.body)}`);
        const mail = await smtp!.waitForMail(recEmail, /\b\d{6}\b/);
        assert(mail.subject === 'Your AIMEAT password reset code', `the reset mail must say it is a reset code: ${mail.subject}`);
        const newPassword = 'ResetWorked9x';
        const reset = await json('/v1/ghii/password/reset', {
            method: 'POST', body: JSON.stringify({ username: recName, code: sixDigits(mail), newPassword }),
        });
        assert(reset.status === 200, `password/reset ${reset.status}: ${short(reset.body)}`);
        const login = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: recName, password: newPassword }) });
        assert(login.status === 200, `the emailed code must produce a working password: ${login.status} ${short(login.body)}`);

        const after = await json('/v1/ghii/me', { headers: bearer(recToken) });
        assert(after.status === 401, `the session from before the reset must end: ${after.status} ${short(after.body)}`);
        const agentStill = await json('/v1/memory', { headers: bearer(recAgentToken) });
        assert(agentStill.status === 200, `the account's agent must keep working after the reset: ${agentStill.status} ${short(agentStill.body)}`);
    });

    await test('asked twice, only the newest reset code works, and the username may be typed in capitals', async () => {
        // Found on a sold customer node (SQLite), 2026-09-29: the second request's mail carried a
        // code the reset refused, because the lookup returned the OLDEST pending code.
        smtp!.clear();
        await json('/v1/ghii/password/reset-request', { method: 'POST', body: JSON.stringify({ username: recName }) });
        const first = sixDigits(await smtp!.waitForMail(recEmail, /\b\d{6}\b/));
        smtp!.clear();
        await json('/v1/ghii/password/reset-request', { method: 'POST', body: JSON.stringify({ username: recName.toUpperCase() }) });
        const second = sixDigits(await smtp!.waitForMail(recEmail, /\b\d{6}\b/));
        const newPassword = 'NewestWins9x';
        const old = await json('/v1/ghii/password/reset', { method: 'POST', body: JSON.stringify({ username: recName, code: first, newPassword }) });
        assert(first === second || (old.status === 400 && old.body.error?.code === 'INVALID_CODE'),
            `the earlier code must be refused: ${old.status} ${short(old.body)}`);
        const reset = await json('/v1/ghii/password/reset', { method: 'POST', body: JSON.stringify({ username: recName, code: second, newPassword }) });
        assert(reset.status === 200, `the newest mail's code must work: ${reset.status} ${short(reset.body)}`);
        const login = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: recName, password: newPassword }) });
        assert(login.status === 200, `the new password must sign in: ${login.status} ${short(login.body)}`);
    });

    // QA audit F02a-02. The reset limit (three per ten minutes) was keyed on the identity of whatever
    // token came with the request, so each identity a caller held had a bucket of its own. The three
    // resets above came from this address with no token; a fourth from the same address carrying the
    // operator's token is the same bucket and is refused.
    await test('the reset limit counts per address: a fourth reset with another identity\'s token is refused', async () => {
        const r = await json('/v1/ghii/password/reset', {
            method: 'POST', headers: bearer(opToken),
            body: JSON.stringify({ username: recName, code: '000000', newPassword: 'NotApplied9x' }),
        });
        assert(r.status === 429, `the fourth reset from one address must be refused whatever token it carries, got ${r.status} ${short(r.body)}`);
    });

    // secaudit2026oct22: a password change keeps the session it was made from and ends the person's
    // other sign-in sessions; the agent keeps its session.
    await test('a password change ends the other sign-in sessions and keeps this one and the agent', async () => {
        const a = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: recName, password: 'NewestWins9x' }) });
        const b = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: recName, password: 'NewestWins9x' }) });
        assert(a.status === 200 && b.status === 200, `two sign-ins: ${a.status} ${b.status}`);
        const change = await json('/v1/ghii/password/change', {
            method: 'POST', headers: bearer(a.body.data.token),
            body: JSON.stringify({ current_password: 'NewestWins9x', new_password: 'ChangedHere9x' }),
        });
        assert(change.status === 200, `password/change ${change.status}: ${short(change.body)}`);
        const meA = await json('/v1/ghii/me', { headers: bearer(a.body.data.token) });
        assert(meA.status === 200, `the session the change was made from must stay: ${meA.status} ${short(meA.body)}`);
        const meB = await json('/v1/ghii/me', { headers: bearer(b.body.data.token) });
        assert(meB.status === 401, `the other sign-in session must end: ${meB.status} ${short(meB.body)}`);
        const agentStill = await json('/v1/memory', { headers: bearer(recAgentToken) });
        assert(agentStill.status === 200, `the agent must keep working after the change: ${agentStill.status}`);
        // The later refusal tests sign in as this plain owner; the reset ended the earlier session.
        recToken = a.body.data.token as string;
    });

    await test('account recovery mails a notification carrying the username', async () => {
        smtp!.clear();
        const r = await json('/v1/ghii/account/recover', { method: 'POST', body: JSON.stringify({ email: recEmail }) });
        assert(r.status === 200, `account/recover ${r.status}: ${short(r.body)}`);
        const mail = await smtp!.waitForMail(recEmail, new RegExp(recName));
        assert(mail.subject === 'Your AIMEAT Username', `subject: ${mail.subject}`);
        assert(mail.text.includes(`Your username is: ${recName}`), `the message must name the account: ${mail.text.slice(0, 300)}`);
    });

    console.log('\nPhase 2 — invitations');

    await test('an organism email invitation names the organism in its subject, and its link opens', async () => {
        const org = await json('/v1/organisms', {
            method: 'POST', headers: bearer(opToken),
            body: JSON.stringify({ name: ORG_NAME, type: 'project', join_policy: 'invite_only', visibility: 'public' }),
        });
        assert(org.status === 201, `organism ${org.status}: ${short(org.body)}`);
        organismId = org.body.data.organism.id;

        smtp!.clear();
        const invite = await json(`/v1/organisms/${organismId}/invitations/email`, {
            method: 'POST', headers: bearer(opToken),
            body: JSON.stringify({ email: inviteeEmail, orgRole: 'member', message: 'Tule mukaan tähän.' }),
        });
        assert(invite.status === 201, `email invitation ${invite.status}: ${short(invite.body)}`);
        assert(invite.body.data.email_sent === true, 'the invite must report the message as sent');

        const mail = await smtp!.waitForMail(inviteeEmail, /v1\/invite\?token=/);
        assert(mail.subject === `You're invited to join ${ORG_NAME} on AIMEAT`,
            `the subject must name the organism, got: ${mail.subject}`);
        assert(mail.text.includes('Tule mukaan tähän.'), `the personal message must survive into the mail: ${mail.text.slice(0, 400)}`);
        const token = /v1\/invite\?token=([a-f0-9]{64})/.exec(mail.text)![1];
        const lookup = await json(`/v1/invitations/${token}`);
        assert(lookup.status === 200, `the emailed invitation link must resolve: ${lookup.status} ${short(lookup.body)}`);
        assert(lookup.body.data.invitation.organism.name === ORG_NAME,
            `the invitation must be for ${ORG_NAME}: ${short(lookup.body)}`);
        // The recipient knows the inviter by name. The email said the account name until 2026-09-30.
        assert(mail.text.includes(`Email Delivery Operator invited you to join ${ORG_NAME}`),
            `the mail must name the inviter by display name: ${mail.text.slice(0, 400)}`);
        assert(!mail.text.includes(`${opName} invited you`), 'the mail must not name the inviter by account name');
    });

    await test('an organism email invitation is written in the language the inviter asks for', async () => {
        // An address with no account had no language, so the email was always English although the
        // Finnish template existed (reported by omnituinen, 2026-09-29).
        const fiEmail = `edinvfi${STAMP}@aimeat.test`;
        smtp!.clear();
        const invite = await json(`/v1/organisms/${organismId}/invitations/email`, {
            method: 'POST', headers: bearer(opToken),
            body: JSON.stringify({ email: fiEmail, orgRole: 'member', locale: 'fi-FI' }),
        });
        assert(invite.status === 201, `email invitation ${invite.status}: ${short(invite.body)}`);
        assert(invite.body.data.email_locale === 'fi', `email_locale must say fi: ${short(invite.body.data)}`);
        const mail = await smtp!.waitForMail(fiEmail, /v1\/invite\?token=/);
        assert(mail.subject === `Sinut on kutsuttu liittymään: ${ORG_NAME}`, `the subject must be Finnish, got: ${mail.subject}`);
        assert(mail.text.includes(`Email Delivery Operator kutsui sinut liittymään: ${ORG_NAME}.`),
            `the body must be Finnish and name the inviter: ${mail.text.slice(0, 400)}`);
    });

    await test('an organism email invitation refuses a language it has no template for, and stores nothing', async () => {
        const xxEmail = `edinvxx${STAMP}@aimeat.test`;
        smtp!.clear();
        const invite = await json(`/v1/organisms/${organismId}/invitations/email`, {
            method: 'POST', headers: bearer(opToken),
            body: JSON.stringify({ email: xxEmail, orgRole: 'member', locale: 'xx' }),
        });
        assert(invite.status === 400 && invite.body.error?.code === 'INVALID_INPUT', `expected 400 INVALID_INPUT: ${invite.status} ${short(invite.body)}`);
        const pending = await json(`/v1/organisms/${organismId}/invitations/email`, { headers: bearer(opToken) });
        assert(pending.status === 200, `pending list ${pending.status}`);
        assert(!(pending.body.data.invitations as Array<{ email?: string }>).some(i => i.email === xxEmail),
            'a refused invitation must not be stored');
        await sleep(300);
        assert(smtp!.mailTo(xxEmail).length === 0, 'a refused invitation must not send mail');
    });

    // Reported from an organisation node on 4.3.0 (2026-11-12): a person who joined from an emailed
    // invitation never typed the address code, forgot the password, and the reset sent nothing,
    // because the address an invitation link makes stays unconfirmed (APP-2) and the reset mails only
    // a confirmed address. The accept answer now carries the code step, and the reset and the
    // username reminder reach the address an invitation that made this account was sent to.
    // The limits of the reset doors are per client address; each case below comes from an address
    // of its own (X-Forwarded-For, trusted from loopback on this node) so the cases above keep theirs.
    let invitedToken = '';
    await test('an account made from an emailed invitation is sent the address code, and the accept answer says so', async () => {
        smtp!.clear();
        const invite = await json(`/v1/organisms/${organismId}/invitations/email`, {
            method: 'POST', headers: bearer(opToken),
            body: JSON.stringify({ email: invitedEmail, orgRole: 'member' }),
        });
        assert(invite.status === 201, `email invitation ${invite.status}: ${short(invite.body)}`);
        const link = await smtp!.waitForMail(invitedEmail, /v1\/invite\?token=/);
        const token = /v1\/invite\?token=([a-f0-9]{64})/.exec(link.text)![1];
        const accept = await json(`/v1/invitations/${token}/accept`, {
            method: 'POST', headers: client(),
            body: JSON.stringify({ username: invitedName, password: 'Invited-Join-9x' }),
        });
        assert(accept.status === 200 && accept.body.data?.created_account === true && typeof accept.body.data.token === 'string',
            `accept ${accept.status}: ${short(accept.body)}`);
        const step = accept.body.data.email_verification;
        assert(step && step.sent === true && typeof step.verification_id === 'string',
            `the accept answer must name the code it mailed: ${short(accept.body.data)}`);
        await smtp!.waitForMail(invitedEmail, /\b\d{6}\b/);
        invitedToken = accept.body.data.token as string;
        const me = await json('/v1/ghii/me', { headers: bearer(invitedToken) });
        assert(me.status === 200 && me.body.data.email_verified_at === null,
            `the code is not typed yet, so the address is unconfirmed: ${short(me.body.data)}`);
    });

    await test('the username reminder reaches the invited address the account never confirmed', async () => {
        smtp!.clear();
        const r = await json('/v1/ghii/account/recover', { method: 'POST', headers: client(), body: JSON.stringify({ email: invitedEmail }) });
        assert(r.status === 200, `account/recover ${r.status}: ${short(r.body)}`);
        const mail = await smtp!.waitForMail(invitedEmail, new RegExp(invitedName));
        assert(mail.text.includes(`Your username is: ${invitedName}`), `the message must name the account: ${mail.text.slice(0, 300)}`);
    });

    // The failure mode, and the reason the reset does not simply mail any unconfirmed address: an
    // address written onto the account (an agent may write it through PUT /v1/ghii) is not one an
    // invitation went to, so no code goes there.
    await test('an address written onto an invited account after it joined gets no reset code', async () => {
        const moved = await json('/v1/ghii', { method: 'PUT', headers: bearer(invitedToken), body: JSON.stringify({ notification_email: strangerEmail }) });
        assert(moved.status === 200, `PUT /v1/ghii ${moved.status}: ${short(moved.body)}`);
        smtp!.clear();
        const ask = await json('/v1/ghii/password/reset-request', { method: 'POST', headers: client(), body: JSON.stringify({ username: invitedName }) });
        assert(ask.status === 200, `reset-request ${ask.status}: ${short(ask.body)}`);
        await sleep(1500);
        assert(smtp!.mailTo(strangerEmail).length === 0, 'no reset code may go to an address no invitation was sent to');
        assert(smtp!.mailTo(invitedEmail).length === 0, 'the account no longer names the invited address, so nothing goes there either');
        const back = await json('/v1/ghii', { method: 'PUT', headers: bearer(invitedToken), body: JSON.stringify({ notification_email: invitedEmail }) });
        assert(back.status === 200, `PUT /v1/ghii back ${back.status}: ${short(back.body)}`);
    });

    await test('an unconfirmed address the account was registered with gets no reset code', async () => {
        const name = `edself${STAMP}`;
        const email = `${name}@aimeat.test`;
        const reg = await json('/v1/ghii', { method: 'POST', headers: client(), body: JSON.stringify({ username: name, display_name: 'Self Registered', password: 'SelfMade-9x', email }) });
        assert(reg.status === 201, `register ${reg.status}: ${short(reg.body)}`);
        await sleep(500);
        smtp!.clear();
        const ask = await json('/v1/ghii/password/reset-request', { method: 'POST', headers: client(), body: JSON.stringify({ username: name }) });
        assert(ask.status === 200, `reset-request ${ask.status}: ${short(ask.body)}`);
        await sleep(1500);
        assert(smtp!.mailTo(email).length === 0, 'an address no code or invitation proved gets no reset code');
    });

    await test('a password reset reaches the invited address, and the code it mails confirms that address', async () => {
        smtp!.clear();
        const ip = client();
        const ask = await json('/v1/ghii/password/reset-request', { method: 'POST', headers: ip, body: JSON.stringify({ username: invitedName }) });
        assert(ask.status === 200, `reset-request ${ask.status}: ${short(ask.body)}`);
        const mail = await smtp!.waitForMail(invitedEmail, /\b\d{6}\b/);
        assert(mail.subject === 'Your AIMEAT password reset code', `the reset mail must say it is a reset code: ${mail.subject}`);
        const reset = await json('/v1/ghii/password/reset', {
            method: 'POST', headers: ip, body: JSON.stringify({ username: invitedName, code: sixDigits(mail), newPassword: 'Invited-Reset-9x' }),
        });
        assert(reset.status === 200, `password/reset ${reset.status}: ${short(reset.body)}`);
        const login = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: invitedName, password: 'Invited-Reset-9x' }) });
        assert(login.status === 200, `the new password must sign in: ${login.status} ${short(login.body)}`);
        const me = await json('/v1/ghii/me', { headers: bearer(login.body.data.token) });
        assert(me.status === 200 && typeof me.body.data.email_verified_at === 'string' && me.body.data.verification_level === 1,
            `the code came back from the address, so the address is confirmed: ${short(me.body.data)}`);
    });

    // The reset field takes what the sign-in field takes. An email address in it was read as a username,
    // matched no account, and the answer still said a code was sent, so the person waited for nothing.
    await test('a password reset asked with the account\'s verified email mails the code there, and the reset takes the same address', async () => {
        smtp!.clear();
        const ip = client();
        const ask = await json('/v1/ghii/password/reset-request', { method: 'POST', headers: ip, body: JSON.stringify({ username: recEmail.toUpperCase() }) });
        assert(ask.status === 200, `reset-request ${ask.status}: ${short(ask.body)}`);
        const mail = await smtp!.waitForMail(recEmail, /\b\d{6}\b/);
        assert(mail.subject === 'Your AIMEAT password reset code', `the reset mail must say it is a reset code: ${mail.subject}`);
        const newPassword = 'ByEmailReset9x';
        const reset = await json('/v1/ghii/password/reset', {
            method: 'POST', headers: ip, body: JSON.stringify({ username: recEmail, code: sixDigits(mail), newPassword }),
        });
        assert(reset.status === 200, `password/reset by email ${reset.status}: ${short(reset.body)}`);
        const login = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: recName, password: newPassword }) });
        assert(login.status === 200, `the new password must sign in the account the email selected: ${login.status} ${short(login.body)}`);
        // The later refusal tests sign in as this plain owner; the reset ended the earlier session.
        recToken = login.body.data.token as string;
    });

    await test('an email no account verified gets no reset code, and a reset with it is refused as an unknown code', async () => {
        const nobody = `nobody${STAMP}@aimeat.test`;
        const selfName = `edself${STAMP}`;
        smtp!.clear();
        const ip = client();
        const ask = await json('/v1/ghii/password/reset-request', { method: 'POST', headers: ip, body: JSON.stringify({ username: nobody }) });
        assert(ask.status === 200, `an unknown address answers as a known one does: ${ask.status} ${short(ask.body)}`);
        // The account above was registered with this address and never confirmed it: it selects nothing.
        const unproven = await json('/v1/ghii/password/reset-request', { method: 'POST', headers: ip, body: JSON.stringify({ username: `${selfName}@aimeat.test` }) });
        assert(unproven.status === 200, `reset-request ${unproven.status}: ${short(unproven.body)}`);
        await sleep(1500);
        assert(smtp!.mailTo(nobody).length === 0 && smtp!.mailTo(`${selfName}@aimeat.test`).length === 0,
            'no code may go to an address no account verified');
        const reset = await json('/v1/ghii/password/reset', {
            method: 'POST', headers: ip, body: JSON.stringify({ username: nobody, code: '123456', newPassword: 'NotApplied9x' }),
        });
        assert(reset.status === 400 && reset.body.error?.code === 'INVALID_CODE', `a reset for an unknown address: ${reset.status} ${short(reset.body)}`);
    });

    await test('the code mailed at acceptance confirms the address from the new account\'s own session', async () => {
        smtp!.clear();
        const invite = await json(`/v1/organisms/${organismId}/invitations/email`, {
            method: 'POST', headers: bearer(opToken),
            body: JSON.stringify({ email: confirmEmail, orgRole: 'member' }),
        });
        assert(invite.status === 201, `email invitation ${invite.status}: ${short(invite.body)}`);
        const link = await smtp!.waitForMail(confirmEmail, /v1\/invite\?token=/);
        const token = /v1\/invite\?token=([a-f0-9]{64})/.exec(link.text)![1];
        smtp!.clear();
        const accept = await json(`/v1/invitations/${token}/accept`, {
            method: 'POST', headers: client(),
            body: JSON.stringify({ username: confirmName, password: 'Invited-Join-9x' }),
        });
        assert(accept.status === 200 && accept.body.data?.email_verification?.verification_id, `accept ${accept.status}: ${short(accept.body)}`);
        const code = sixDigits(await smtp!.waitForMail(confirmEmail, /\b\d{6}\b/));
        const confirm = await json('/v1/ghii/email/confirm', {
            method: 'POST', headers: bearer(accept.body.data.token),
            body: JSON.stringify({ verification_id: accept.body.data.email_verification.verification_id, code }),
        });
        assert(confirm.status === 200 && confirm.body.data.verified === true, `email/confirm ${confirm.status}: ${short(confirm.body)}`);
    });

    await test('an access key mails a code that is the password the account signs in with', async () => {
        smtp!.clear();
        const mint = await json(`/v1/organisms/${organismId}/invitations/code`, {
            method: 'POST', headers: bearer(opToken),
            body: JSON.stringify({ email: keyEmail, username: keyName, code: KEY_CODE, display_name: 'Key Holder' }),
        });
        assert(mint.status === 201, `code mint ${mint.status}: ${short(mint.body)}`);
        assert(mint.body.data.email_sent === true, 'the mint must report the key as sent');

        const mail = await smtp!.waitForMail(keyEmail, new RegExp(KEY_CODE));
        assert(mail.subject === `Your access key to ${ORG_NAME} on AIMEAT`, `subject: ${mail.subject}`);
        assert(mail.text.includes(KEY_CODE), 'the access code must be in the message');
        // The key template is the one that carries the wordmark and its own footer.
        assert(/AIME/.test(mail.raw) && /Sent by AIMEAT/.test(mail.text), `the key template's brand and footer are missing: ${mail.text.slice(-300)}`);
    });

    // Jouni 2026-11-05, decision 14a: the credentials mail is an owner mail and goes to a verified
    // address only. A key's address starts unverified, so the first sign-in sends nothing and says the
    // mail waits; verifying the address sends it. The mail and the password are asserted as before.
    await test("the first sign-in mails durable credentials once the address is verified, and the emailed password works", async () => {
        smtp!.clear();
        const login = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: keyName, password: KEY_CODE }) });
        assert(login.status === 200, `first login ${login.status}: ${short(login.body)}`);
        const issued = login.body.data?.key_credentials?.password as string;
        assert(typeof issued === 'string' && issued.length > 0, `first sign-in must issue a durable password: ${short(login.body.data?.key_credentials)}`);
        const kc = login.body.data.key_credentials;
        assert(kc.email_sent === false && kc.email_held === true && /not verified yet/.test(kc.email_note ?? ''),
            `an unverified address gets no mail, and the answer says it waits: ${short(kc)}`);
        await sleep(500);
        assert(!smtp!.mailTo(keyEmail).some(m => m.text.includes(issued)), 'no credentials mail may reach an unverified address');

        const ask = await json('/v1/ghii/email/verify', { method: 'POST', headers: bearer(login.body.data.token), body: JSON.stringify({ email: keyEmail }) });
        assert(ask.status === 200, `email/verify ${ask.status}: ${short(ask.body)}`);
        const code = await smtp!.waitForMail(keyEmail, /\b\d{6}\b/);
        const confirm = await json('/v1/ghii/email/confirm', {
            method: 'POST', headers: bearer(login.body.data.token),
            body: JSON.stringify({ verification_id: ask.body.data.verification_id, code: sixDigits(code) }),
        });
        assert(confirm.status === 200 && confirm.body.data.verified === true, `email/confirm ${confirm.status}: ${short(confirm.body)}`);

        const mail = await smtp!.waitForMail(keyEmail, new RegExp(issued));
        assert(mail.subject === `Your login to ${ORG_NAME} on AIMEAT`, `subject: ${mail.subject}`);
        assert(mail.text.includes(`Username: ${keyName}`), `the mail must carry the username verbatim: ${mail.text.slice(0, 400)}`);
        assert(mail.text.includes(`Password: ${issued}`), 'the mail must carry the password the login issued, verbatim');
        const again = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: keyName, password: issued }) });
        assert(again.status === 200, `the emailed password must sign in: ${again.status} ${short(again.body)}`);
    });

    // The developer's ruling 1 of 2026-11-08 (secaudit2026nov08 round 14b): an address proven BEFORE
    // the holder's first sign-in can be one that whoever knew the key proved, so the first sign-in
    // shows the new password in its answer and mails it to nobody.
    await test('an address proven before the first sign-in gets no credentials mail, and the shown password signs in', async () => {
        const preName = `edkeypre${STAMP}`;
        const preEmail = `${preName}@aimeat.test`;
        const preCode = 'KeyBefore7x';
        smtp!.clear();
        const mint = await json(`/v1/organisms/${organismId}/invitations/code`, {
            method: 'POST', headers: bearer(opToken),
            body: JSON.stringify({ email: preEmail, username: preName, code: preCode, display_name: 'Key Holder Before' }),
        });
        assert(mint.status === 201, `code mint ${mint.status}: ${short(mint.body)}`);
        await smtp!.waitForMail(preEmail, new RegExp(preCode));

        const attach = await json('/v1/ghii/login/attach-email', {
            method: 'POST', body: JSON.stringify({ username: preName, password: preCode, email: preEmail }),
        });
        assert(attach.status === 200, `attach-email ${attach.status}: ${short(attach.body)}`);
        const codeMail = await smtp!.waitForMail(preEmail, /\b\d{6}\b/);
        const verified = await json('/v1/ghii/verify-email', {
            method: 'POST', body: JSON.stringify({ verification_id: attach.body.data.verification_id, code: sixDigits(codeMail) }),
        });
        assert(verified.status === 200, `verify-email ${verified.status}: ${short(verified.body)}`);

        smtp!.clear();
        const login = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: preName, password: preCode }) });
        assert(login.status === 200, `first login ${login.status}: ${short(login.body)}`);
        const kc = login.body.data?.key_credentials;
        assert(typeof kc?.password === 'string' && kc.password.length > 0 && kc.username === preName,
            `the first sign-in must answer the new details: ${short(kc)}`);
        assert(kc.email_sent === false && kc.email_held === undefined, `nothing is mailed or held: ${short(kc)}`);
        await sleep(800);
        assert(!smtp!.mailTo(preEmail).some(m => m.text.includes(kc.password)), 'no credentials mail may reach an address proven before the first sign-in');
        const again = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: preName, password: kc.password }) });
        assert(again.status === 200 && !again.body.data.key_credentials, `the shown password must sign in: ${again.status} ${short(again.body)}`);
    });

    await test('a mailing node offers the registration invite in getting_started', async () => {
        const r = await json('/', { headers: { Accept: 'application/json' } });
        const noAccount = JSON.stringify(r.body.data?.getting_started?.step_2_connect_to_user?.paths?.no_account ?? {});
        assert(noAccount.includes('/v1/registration-invites'), `no_account must name the invite: ${noAccount.slice(0, 300)}`);
    });

    await test('the agent registration door mails a traceable invitation naming the model that asked', async () => {
        smtp!.clear();
        const r = await json('/v1/registration-invites', {
            method: 'POST', headers: { 'User-Agent': 'aimeat-e2e-email/1.0' },
            body: JSON.stringify({ email: regInviteEmail, agent: { model: 'claude-opus-5', vendor: 'Anthropic', client: 'Claude Code' } }),
        });
        assert(r.status === 202, `registration-invites ${r.status}: ${short(r.body)}`);
        // On a node that sends mail the answer is `sent` and the AI is told to send the person to
        // their inbox; the no-mail answer (not_sent + register_url) is e2e-registration-invites'.
        assert(r.body.data.status === 'sent' && /email/i.test(r.body.data.tell_the_person),
            `a mailing node answers sent: ${short(r.body.data)}`);
        assert(r.body.data.mcp_client_recognised === 'claude-code',
            `a known client should be recognised: ${r.body.data.mcp_client_recognised}`);

        const mail = await smtp!.waitForMail(regInviteEmail, /v1\/invite\?token=/);
        assert(mail.subject === 'Someone asked us to set up an AIMEAT account for this address', `subject: ${mail.subject}`);
        assert(mail.text.includes('claude-opus-5') && mail.text.includes('Anthropic'),
            `the claim the AI made about itself must be in the message: ${mail.text.slice(0, 500)}`);
        assert(mail.text.includes('aimeat-e2e-email/1.0'), 'what the server observed must be in the message too');
        const token = /v1\/invite\?token=([a-f0-9]{64})/.exec(mail.text)![1];
        const lookup = await json(`/v1/invitations/${token}`);
        assert(lookup.status === 200, `the emailed link must resolve: ${lookup.status} ${short(lookup.body)}`);
        regInviteToken = token;
    });

    // A repeat mails nothing: once a control address asked after it has its mail, a second mail would be here too.
    await test('a repeat for the same address mails nothing more (one live invitation per address)', async () => {
        smtp!.clear();
        const ask = (email: string) => json('/v1/registration-invites', { method: 'POST', body: JSON.stringify({ email, agent: { model: 'claude-opus-5', vendor: 'Anthropic' } }) });
        const repeat = await ask(regInviteEmail), control = `edregc${STAMP}@aimeat.test`;
        assert(repeat.status === 202 && repeat.body.data.status === 'sent' && (await ask(control)).status === 202, `repeat ${repeat.status}: ${short(repeat.body)}`);
        await smtp!.waitForMail(control, /v1\/invite\?token=/);
        assert(smtp!.mailTo(regInviteEmail).length === 0, `the repeat mailed the address again: ${smtp!.mailTo(regInviteEmail).length} message(s)`);
    });

    // QA audit F02a-04: no test accepted a registration invitation, so the node-level branch of the
    // accept handler ran nowhere. The person picks the username; the account and its session follow.
    await test('the emailed registration link makes the account the person names, signs it in, and works once', async () => {
        assert(regInviteToken, 'the previous test must have read the token from the mail');
        const username = `edrgu${STAMP}`;
        const accept = await json(`/v1/invitations/${regInviteToken}/accept`, {
            method: 'POST', body: JSON.stringify({ username, password: 'Registered-Door-9x', display_name: 'Door Person' }),
        });
        assert(accept.status === 200 && accept.body.data?.status === 'registered' && accept.body.data.created_account === true
            && accept.body.data.organism_id === null && typeof accept.body.data.token === 'string',
            `accept ${accept.status}: ${short(accept.body)}`);
        const me = await json('/v1/ghii/me', { headers: bearer(accept.body.data.token) });
        assert(me.status === 200 && JSON.stringify(me.body.data).includes(username),
            `the session the link opens must be ${username}: ${me.status} ${short(me.body)}`);
        const login = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username, password: 'Registered-Door-9x' }) });
        assert(login.status === 200, `the chosen password must sign in: ${login.status} ${short(login.body)}`);

        const again = await json(`/v1/invitations/${regInviteToken}/accept`, {
            method: 'POST', body: JSON.stringify({ username: `edrgv${STAMP}`, password: 'Registered-Door-9x' }),
        });
        assert(again.status === 410 && again.body.error?.code === 'INVITE_USED', `a second accept is refused: ${again.status} ${short(again.body)}`);
        const second = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: `edrgv${STAMP}`, password: 'Registered-Door-9x' }) });
        assert(second.status !== 200, `the refused second accept made no account: ${second.status}`);
    });

    await test('a contact invitation names the inviter and carries their message', async () => {
        smtp!.clear();
        const r = await json('/v1/contacts/invite', {
            method: 'POST', headers: bearer(opToken),
            body: JSON.stringify({ email: contactInviteEmail, message: 'Tavataan AIMEATissa.' }),
        });
        assert(r.status === 201, `contacts/invite ${r.status}: ${short(r.body)}`);
        const acceptUrl = r.body.data.accept_url as string;

        const mail = await smtp!.waitForMail(contactInviteEmail, /v1\/invite\?token=/);
        assert(mail.subject === 'Email Delivery Operator invited you to AIMEAT', `subject: ${mail.subject}`);
        assert(mail.text.includes('Tavataan AIMEATissa.'), `the message must survive into the mail: ${mail.text.slice(0, 400)}`);
        assert(mail.text.includes(acceptUrl), `the link in the mail must be the accept_url the API returned: ${acceptUrl}`);
    });

    console.log('\nPhase 3 — the admin email doors');

    await test('the admin test route renders all three of its templates', async () => {
        const cases: Array<{ template: string; subject: string; marker: RegExp }> = [
            { template: 'verification', subject: 'AIMEAT Test — Verification Code', marker: /123456/ },
            { template: 'magic_link', subject: 'AIMEAT Test — Magic Link', marker: /login\?token=sample/ },
            { template: 'notification', subject: 'AIMEAT Test Email', marker: /test email from your AIMEAT node/ },
        ];
        for (const c of cases) {
            smtp!.clear();
            const r = await json('/v1/admin/email/test', {
                method: 'POST', headers: bearer(opToken),
                body: JSON.stringify({ to: opEmail, template: c.template }),
            });
            assert(r.status === 200 && r.body.data.sent === true, `admin test ${c.template}: ${r.status} ${short(r.body)}`);
            const mail = await smtp!.waitForMail(opEmail, c.marker);
            assert(mail.subject === c.subject, `${c.template} subject: ${mail.subject}`);
        }
    });

    await test('the same route in Finnish renders the Finnish string table', async () => {
        smtp!.clear();
        const r = await json('/v1/admin/email/test', {
            method: 'POST', headers: bearer(opToken),
            body: JSON.stringify({ to: opEmail, template: 'verification', locale: 'fi' }),
        });
        assert(r.status === 200, `admin test fi ${r.status}: ${short(r.body)}`);
        const mail = await smtp!.waitForMail(opEmail, /Sähköpostivahvistus/);
        assert(/Koodi vanhenee 15 minuutissa/.test(mail.text),
            `the Finnish body must be the Finnish one: ${mail.text.slice(0, 300)}`);
    });

    await test('a group send reaches every account with a notification address', async () => {
        smtp!.clear();
        const subject = `Group message ${STAMP}`;
        const r = await json('/v1/admin/email/send-group', {
            method: 'POST', headers: bearer(opToken),
            body: JSON.stringify({ group: 'all', subject, body: 'One line to everybody with an address on file.' }),
        });
        assert(r.status === 200, `send-group ${r.status}: ${short(r.body)}`);
        assert(r.body.data.sent >= 2, `expected at least two recipients, got ${short(r.body.data)}`);
        const mail = await smtp!.waitForMail(opEmail, new RegExp(`Group message ${STAMP}`));
        assert(mail.subject === subject, `subject: ${mail.subject}`);
        assert(mail.text.includes('One line to everybody with an address on file.'), 'the body must arrive intact');
    });

    // Decision 14a of 2026-11-05: the group mail follows the rule of every mail to an account's own
    // address, so an address nobody verified gets nothing, and both the page's numbers and the send's
    // answer say how many were skipped.
    await test('a group send skips an address nobody verified, and says how many it skipped', async () => {
        const name = `edunv${STAMP}`;
        const address = `${name}@aimeat.test`;
        const reg = await json('/v1/ghii', {
            method: 'POST', body: JSON.stringify({ username: name, display_name: 'Unverified', password: 'Unverified-Addr9x', email: address }),
        });
        assert(reg.status === 201, `register ${reg.status}: ${short(reg.body)}`);
        const status = await json('/v1/admin/email/status', { headers: bearer(opToken) });
        assert(status.status === 200 && status.body.data.recipients.unverified >= 1
            && typeof status.body.data.recipients.operators_unverified === 'number',
            `the status must count the unverified address: ${short(status.body.data?.recipients)}`);
        smtp!.clear();
        const subject = `Verified only ${STAMP}`;
        const r = await json('/v1/admin/email/send-group', {
            method: 'POST', headers: bearer(opToken), body: JSON.stringify({ group: 'all', subject, body: 'Only to verified addresses.' }),
        });
        assert(r.status === 200 && r.body.data.skipped_unverified === status.body.data.recipients.unverified
            && r.body.data.total === status.body.data.recipients.with_address,
            `the send must skip and count what the status counted: ${short(r.body.data)} vs ${short(status.body.data.recipients)}`);
        await smtp!.waitForMail(opEmail, new RegExp(`Verified only ${STAMP}`));
        await sleep(500);
        assert(smtp!.mailTo(address).length === 0, 'an unverified address must get no group mail');
    });

    // Decision 14a of 2026-11-05: an app invitation an agent or the app sends by email counts against
    // the account's emailed-invitation allowance, as the organism invitation does; past it, 429 and
    // nothing stored or sent. The owner in person keeps inviting (counted by the address lookup).
    await test('app invitations an agent sends by email count against the account allowance', async () => {
        const name = `edapp${STAMP}`;
        const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'App Owner', password: 'AppOwner-Mail9x' }) });
        assert(reg.status === 201, `register ${reg.status}: ${short(reg.body)}`);
        const signIn = await ownerSignIn(BASE, name, 'AppOwner-Mail9x');
        const ownerToken = signIn.body?.data?.token as string;
        assert(typeof ownerToken === 'string', `sign-in ${signIn.status}: ${short(signIn.body)}`);
        const pub = await json('/v1/apps', {
            method: 'POST', headers: bearer(ownerToken),
            body: JSON.stringify({ filename: 'club.html', name: 'Club', description: 'invitations', content: Buffer.from('<!doctype html><title>club</title><p>hi', 'utf8').toString('base64') }),
        });
        assert(pub.status === 200 || pub.status === 201, `publish ${pub.status}: ${short(pub.body)}`);
        const da = await json('/v1/agents/device-authorize', { method: 'POST', body: JSON.stringify({ agent_name: 'inviter', owner: name }) });
        const v = await json('/v1/agents/verify', { method: 'POST', body: JSON.stringify({ user_code: da.body.data.user_code, action: 'approve', scopes: ['exchange:grant'], owner_token: ownerToken }) });
        assert(v.status === 200, `agent approve ${v.status}: ${short(v.body)}`);
        const tk = await json('/v1/agents/device-token', { method: 'POST', body: JSON.stringify({ device_code: da.body.data.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }) });
        const agentToken = tk.body.token as string;
        assert(typeof agentToken === 'string', `agent token: ${short(tk.body)}`);

        smtp!.clear();
        const guest = (i: number) => `edguest${i}.${STAMP}@aimeat.test`;
        const invite = (token: string, i: number) => json(`/v1/apps/${name}/club.html/members`, {
            method: 'POST', headers: bearer(token), body: JSON.stringify({ email: guest(i), role: 'member', locale: 'en' }),
        });
        const MAX = 20; // services/account/limits.ts INVITE_EMAIL_LIMIT
        for (let i = 0; i < MAX; i++) {
            const r = await invite(agentToken, i);
            assert(r.status === 201 && r.body.data.emailSent === true, `invitation ${i}: ${r.status} ${short(r.body)}`);
        }
        await smtp!.waitForMail(guest(MAX - 1), /./);
        const refused = await invite(agentToken, MAX);
        assert(refused.status === 429 && refused.body.error?.code === 'RATE_LIMITED'
            && refused.body.error?.details?.retry_after_sec > 0,
            `the invitation past the allowance must be refused: ${refused.status} ${short(refused.body)}`);
        const roster = await json(`/v1/apps/${name}/club.html/members`, { headers: bearer(ownerToken) });
        assert(roster.status === 200, `roster ${roster.status}: ${short(roster.body)}`);
        const shown = JSON.stringify(roster.body.data.invites ?? []);
        assert(shown.includes(guest(MAX - 1)) && !shown.includes(guest(MAX)), `a refused invitation must not be stored: ${shown.slice(0, 300)}`);
        const own = await invite(ownerToken, MAX + 1);
        assert(own.status === 201 && own.body.data.emailSent === true, `the owner in person keeps inviting: ${own.status} ${short(own.body)}`);
        await sleep(500);
        assert(smtp!.mailTo(guest(MAX)).length === 0, 'a refused invitation must send nothing');
    });

    console.log('\nPhase 4 — the outbound door: attachments, Reply-To and the disclosure header');

    await test('an invoice is delivered with both attachments, a Reply-To and the AI-disclosure header', async () => {
        const contact = await json('/v1/outbound/contacts', {
            method: 'POST', headers: bearer(opToken),
            body: JSON.stringify({ name: 'Ulkoinen Asiakas', email: outboundEmail, tags: ['asiakas'] }),
        });
        assert(contact.status === 201, `contact ${contact.status}: ${short(contact.body)}`);
        assert(contact.body.data.contact.ghii === null, 'the recipient must have no account here, or the send takes the inbox channel');
        const contactId = contact.body.data.contact.id as string;

        const draft = await json('/v1/finance/invoices', {
            method: 'POST', headers: bearer(opToken),
            body: JSON.stringify({
                seller: { name: 'Lähettäjä Oy', businessId: '1234567-8', iban: 'FI2112345600000785', bic: 'NDEAFIHH', streetAddress: 'Katu 1', postalCode: '00100', city: 'Helsinki' },
                buyer: { name: 'Ulkoinen Asiakas', email: outboundEmail },
                lines: [{ description: 'Palvelu', quantityMilli: 1000, unit: 'kpl', unitPriceMinor: 5000, vatCodeId: 'fi-std-2550' }],
            }),
        });
        assert(draft.status === 201, `invoice draft ${draft.status}: ${short(draft.body)}`);
        const invoiceId = draft.body.data.invoice.id as string;
        const sentInvoice = await json(`/v1/finance/invoices/${invoiceId}/send`, {
            method: 'POST', headers: bearer(opToken), body: JSON.stringify({ delivery_method: 'email' }),
        });
        assert(sentInvoice.status === 200, `invoice send ${sentInvoice.status}: ${short(sentInvoice.body)}`);
        const invoiceNumber = sentInvoice.body.data.invoice.invoiceNumber as string;

        smtp!.clear();
        const deliver = await json('/v1/outbound/send', {
            method: 'POST', headers: bearer(opToken),
            body: JSON.stringify({
                contact_id: contactId, kind: 'invoice', invoice_id: invoiceId,
                reply_to: 'laskutus@lahettaja.test', from_name: 'Lähettäjä Oy',
                ai_disclosure: { level: 'ai-generated' },
            }),
        });
        assert(deliver.status === 200, `outbound send ${deliver.status}: ${short(deliver.body)}`);
        assert(deliver.body.data.channel === 'email' && deliver.body.data.status === 'sent',
            `expected email/sent, got ${short(deliver.body.data)}`);

        const mail = await smtp!.waitForMail(outboundEmail, new RegExp(invoiceNumber));
        assert(mail.attachments.length === 2, `expected two attachments, got ${mail.attachments.map(a => a.filename).join(', ') || 'none'}`);
        const pdf = mail.attachments.find(a => a.filename === `lasku-${invoiceNumber}.pdf`);
        const xml = mail.attachments.find(a => a.filename === `finvoice-${invoiceNumber}.xml`);
        assert(pdf !== undefined, `the PDF must arrive under its own name: ${mail.attachments.map(a => a.filename).join(', ')}`);
        assert(xml !== undefined, `the Finvoice XML must arrive under its own name: ${mail.attachments.map(a => a.filename).join(', ')}`);
        assert(pdf.encoding.toLowerCase() === 'base64', `a PDF must cross the wire base64-encoded, got ${pdf.encoding}`);
        assert(pdf.content.subarray(0, 5).toString('latin1') === '%PDF-', 'the decoded attachment must really be a PDF');
        assert(pdf.content.length > 1500, `the PDF is suspiciously small: ${pdf.content.length} bytes`);
        assert(xml.content.toString('utf-8').includes(invoiceNumber), 'the Finvoice XML must carry the invoice number');

        const from = decodeWords(mail.headers['from'] ?? '');
        assert(/laskutus@lahettaja\.test/.test(mail.headers['reply-to'] ?? ''), `Reply-To: ${mail.headers['reply-to']}`);
        assert(from.includes('noreply@aimeat.test'), `the envelope sender stays the node's own: ${from}`);
        assert(from.includes('Lähettäjä Oy'), `the business name must ride on the From display name: ${from}`);
        // THE DEFECT. sendWithAttachments() accepted opts.headers in its signature and never passed
        // them to sendMail(), so an AI disclosure declared on the send never reached the message.
        assert(mail.headers['x-ai-disclosure'] === 'ai-generated',
            `the declared AI disclosure must be a header on the message, got ${JSON.stringify(mail.headers['x-ai-disclosure'])}`);
    });

    await test('a marketing newsletter carries the sender footer, the List-Unsubscribe pair and its structure, all escaped', async () => {
        const sender = await json('/v1/memory', {
            method: 'POST', headers: bearer(opToken),
            body: JSON.stringify({
                key: 'outbound.sender', visibility: 'private',
                value: {
                    legal_name: 'Uutiset Oy', business_id: '1234567-8', address: 'Katu 1, 00100 Helsinki',
                    privacy_url: 'https://uutiset.example/tietosuoja',
                    reason: { fi: 'Saat tämän, koska tilasit uutiskirjeen.', en: 'You get this because you subscribed to our newsletter.' },
                },
            }),
        });
        assert(sender.status === 200 || sender.status === 201, `sender record ${sender.status}: ${short(sender.body)}`);
        const read = await json('/v1/outbound/sender', { headers: bearer(opToken) });
        assert(read.status === 200 && read.body.data.ok === true && read.body.data.sender?.legal_name === 'Uutiset Oy',
            `GET /v1/outbound/sender: ${read.status} ${short(read.body)}`);

        const contact = await json('/v1/outbound/contacts', {
            method: 'POST', headers: bearer(opToken),
            body: JSON.stringify({ name: 'Tilaaja', email: newsletterEmail }),
        });
        assert(contact.status === 201, `contact ${contact.status}: ${short(contact.body)}`);
        newsletterContactId = contact.body.data.contact.id as string;

        smtp!.clear();
        const body = [
            '## What is new', 'This is **important**, read [the post](https://uutiset.example/post?a=1&b=2).', '',
            '- first', '- second', '', '---', '',
            '<script>alert(1)</script> [bad](javascript:alert(1)) <img src=x onerror=alert(1)>',
        ].join('\n');
        const r = await json('/v1/outbound/send', {
            method: 'POST', headers: bearer(opToken),
            body: JSON.stringify({
                contact_id: newsletterContactId, kind: 'marketing', subject: 'Newsletter 1', body, locale: 'en',
                image_url: 'https://uutiset.example/cover.png', image_alt: 'Cover',
            }),
        });
        assert(r.status === 200, `newsletter send ${r.status}: ${short(r.body)}`);
        const mail = await smtp!.waitForMail(newsletterEmail, /Newsletter 1/);

        const lu = /^<(https?:\/\/[^>]+\/v1\/outbound\/unsubscribe\?token=[\w-]+)>$/.exec(mail.headers['list-unsubscribe'] ?? '');
        assert(lu !== null, `List-Unsubscribe: ${JSON.stringify(mail.headers['list-unsubscribe'])}`);
        assert(mail.headers['list-unsubscribe-post'] === 'List-Unsubscribe=One-Click',
            `List-Unsubscribe-Post: ${JSON.stringify(mail.headers['list-unsubscribe-post'])}`);
        newsletterUnsubscribeUrl = lu[1];

        // mail.text is the decoded HTML part and text part together.
        for (const needle of ['Uutiset Oy', 'Business ID 1234567-8', 'Katu 1, 00100 Helsinki',
            'You get this because you subscribed to our newsletter.', '>Privacy notice</a>', '>Unsubscribe</a>',
            'href="https://uutiset.example/tietosuoja"', '>What is new</h2>', '<strong style="font-weight:700;">important</strong>',
            'href="https://uutiset.example/post?a=1&amp;b=2"', 'alt="Cover"', 'Privacy notice: https://uutiset.example/tietosuoja']) {
            assert(mail.text.includes(needle), `the message must carry ${JSON.stringify(needle)}`);
        }
        // The HTML part only: the text/plain part carries the caller's words as they were, which is
        // what plain text is.
        const htmlStart = mail.text.indexOf('<!DOCTYPE html>');
        assert(htmlStart >= 0, 'the message must have an HTML part');
        const html = mail.text.slice(htmlStart, mail.text.indexOf('</html>', htmlStart));
        assert(!/<script|href="javascript:|<img src=x/i.test(html), 'nothing the caller wrote may become markup');
        assert(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'the script text arrives escaped');
    });

    await test('the one-click POST to the List-Unsubscribe address opts the reader out, and the next newsletter is refused', async () => {
        assert(newsletterUnsubscribeUrl, 'needs the previous case');
        // RFC 8058: the mail program posts multipart/form-data with List-Unsubscribe=One-Click.
        const form = new FormData();
        form.set('List-Unsubscribe', 'One-Click');
        const url = newsletterUnsubscribeUrl.replace(/^https?:\/\/[^/]+/, BASE);
        const first = await fetch(url, { method: 'POST', body: form, redirect: 'manual' });
        const firstBody = await first.json() as { ok: boolean; data?: { unsubscribed?: boolean } };
        assert(first.status === 200 && firstBody.data?.unsubscribed === true, `one-click: ${first.status} ${short(firstBody)}`);

        const list = await json('/v1/outbound/contacts', { headers: bearer(opToken) });
        const row = (list.body.data.contacts as Array<{ id: string; optedOut: boolean }>).find(c => c.id === newsletterContactId);
        assert(row?.optedOut === true, `the contact must be opted out, got ${short(row)}`);

        // Idempotent, and in the urlencoded form RFC 8058 also allows.
        const again = await fetch(url, {
            method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click',
        });
        assert(again.status === 200, `a second one-click: ${again.status}`);

        smtp!.clear();
        const refused = await json('/v1/outbound/send', {
            method: 'POST', headers: bearer(opToken),
            body: JSON.stringify({ contact_id: newsletterContactId, kind: 'marketing', subject: 'Newsletter 2', body: 'x' }),
        });
        assert(refused.status === 422 && refused.body.error?.code === 'OPTED_OUT',
            `second newsletter: expected 422 OPTED_OUT, got ${refused.status} ${short(refused.body)}`);
        await sleep(500);
        assert(smtp!.mailTo(newsletterEmail).length === 0, 'nothing may reach an opted-out reader');
    });

    console.log('\nPhase 5 — the refusals');

    await test('a plain owner cannot use the operator email doors', async () => {
        const r = await json('/v1/admin/email/test', {
            method: 'POST', headers: bearer(recToken), body: JSON.stringify({ to: recEmail, template: 'notification' }),
        });
        assert(r.status === 403, `expected 403, got ${r.status}: ${short(r.body)}`);
    });

    await test('the test door refuses a request with no recipient, and sends nothing', async () => {
        smtp!.clear();
        const r = await json('/v1/admin/email/test', { method: 'POST', headers: bearer(opToken), body: JSON.stringify({ template: 'notification' }) });
        assert(r.status === 400, `expected 400, got ${r.status}: ${short(r.body)}`);
        await sleep(500);
        assert(smtp!.inbox.length === 0, `a refused request must send nothing, got ${smtp!.inbox.length} message(s)`);
    });

    await test('the group door refuses a group it does not know', async () => {
        const r = await json('/v1/admin/email/send-group', {
            method: 'POST', headers: bearer(opToken), body: JSON.stringify({ group: 'nobody', subject: 'x', body: 'y' }),
        });
        assert(r.status === 400, `expected 400, got ${r.status}: ${short(r.body)}`);
    });

    await stopAll();
    console.log(`\nEmail delivery E2E: ${passed} passed, ${failed} failed (${passed + failed} total)\n`);
    process.exit(failed > 0 ? 1 : 0);
}

run().catch(async err => { console.error('Suite crashed:', err); await stopAll(); process.exit(1); });

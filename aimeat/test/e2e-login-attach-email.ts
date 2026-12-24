/**
 * @file e2e-login-attach-email.ts
 * @description E2E for recovering a legacy/unverified account during sign-in, and for registration under
 *   the email gate. Self-spawns its own server (the shared test server keeps the gate OFF). Phase 0 boots
 *   with the gate OFF and seeds accounts that PREDATE the gate (a no-email legacy account; a verified-email
 *   account via code-invite), then RESTARTS the same DB with the gate ON. It exercises: registration
 *   enforcement under the gate (no email → EMAIL_REQUIRED on both /v1/ghii and register-web; a fresh email →
 *   verification_id; a taken verified email → the same answer, F-fb2e87eb74), the login gate returning email_required/has_email
 *   details, the no-auth POST /v1/ghii/login/attach-email endpoint (password re-verification, validation,
 *   a taken address answered as a free one, federation rejection), and its wiring into POST /v1/ghii/verify-email. The final
 *   "correct code → verificationLevel 1 → login succeeds" leg needs the plaintext code, which is only
 *   delivered over SMTP (absent here), so it is covered by the unchanged verify-email path + the wrong-code
 *   assertion below.
 * @version-history
 *   2026-12-24 — attach-email with an address another account proved answers 200 as a free address does,
 *     and the holder keeps it; it asserted 409 EMAIL_TAKEN (security review, item 37.4; Jouni, 2026-12-24).
 *   2026-12-21 — A long code key alone under the gate answers EMAIL_NOT_VERIFIED with its username, the
 *     address step runs with it and the key, and the key alone then signs in; a sign-in that named the
 *     account and an unknown key are told no username.
 *   2026-12-15 — Registration with a taken verified address is answered as a fresh one (201 and a
 *     verification id), on the developer's decision of that day (F-fb2e87eb74).
 *   2026-11-15 — Audit M105, L069: with the lockout on, attach-email locks an account and then refuses
 *     the right password; a missing account gets the same 401 as a wrong password.
 *   2026-11-06 — A code key's holder who confirms the address before the first sign-in still gets the
 *     new password at that sign-in, and the key stops working: POST /v1/ghii/verify-email counted as
 *     the first sign-in, so the key was never replaced. The same for a holder who enters by a sign-in
 *     link first (GET /v1/ghii/magic-link/verify).
 *   2026-10-17 — The restart waits for the old node to EXIT and its port to go quiet. It waited on
 *     `child.killed`, which is true once the signal is sent, so on a loaded runner the old node
 *     answered the new one's readiness poll and then left (17/19 "fetch failed" every nightly since
 *     2026-10-07, both backends).
 *   2026-10-16 — The node(s) this suite starts follow the run's backend (test/helpers/own-node-db.ts); they were SQLite on both runs (QA audit P1-02).
 *   v1.2.0 — 2026-10-06 — A code key's holder under the gate: signing in with the key answers
 *     EMAIL_NOT_VERIFIED with has_email true, and attach-email takes the key as the password and sends a
 *     code to the key's own address, so the holder can sign in on a node that requires a confirmed
 *     address (audit of the secaudit last items, finding 3).
 *   v1.1.1 — 2026-10-06 — The code key's address is marked verified with helpers/verified-email.ts:
 *     a key's account starts unverified (secaudit 2026-10 follow-up, A1).
 *   v1.1.0 — 2026-07-19 — The "email already owned" 409 now requires a VERIFIED owner: emailHash is a
 *     verified-email binding (an unverified register-web email no longer reserves the address), so the
 *     taken-email account is provisioned with a verified email via the code-invite flow.
 *   v1.0.0 — 2026-07-08 — Initial suite for /v1/ghii/login/attach-email + login email-gate details
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { existsSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { markEmailVerified, seedEmailVerification } from './helpers/verified-email.js';
import { seedSignInLink } from './helpers/seed-password.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { ownerSignIn } from './helpers/owner-login.js';
import { ownNodeDb, type OwnNodeDb } from './helpers/own-node-db.js';
import { sameJson } from './helpers/same-json.js';

const PORT = process.env.E2E_ATTACH_EMAIL_PORT ?? '28402';
const BASE = `http://localhost:${PORT}`;
const NODE_ID = 'aimeat-local-001-dev';
const DB_PATH = resolve(process.cwd(), 'test/.test-attach-email.db');
// Asked for once: the restart in Phase 1 reuses the same database, and a second ownNodeDb() on
// PostgreSQL would empty it.
let db: OwnNodeDb | null = null;

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }

async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const body = await res.json() as any;
    return { status: res.status, body };
}

function cleanupDb() {
    for (const f of [DB_PATH, DB_PATH + '-wal', DB_PATH + '-shm']) {
        try { if (existsSync(f)) unlinkSync(f); } catch { /* ignore */ }
    }
}

async function startServer(gateOn: boolean, freshDb: boolean): Promise<ChildProcess> {
    if (freshDb) cleanupDb();               // first boot wipes; the restart REUSES the same DB file
    db ??= await ownNodeDb(String(PORT), { sqlitePath: DB_PATH });
    const env = {
        ...process.env,
        ...db.env,
        AIMEAT_PORT: PORT,
        AIMEAT_BASE_URL: BASE,
        AIMEAT_NODE_ID: NODE_ID,
        // The whole point of this suite: the operator requires a verified email to log in / register.
        AIMEAT_EMAIL_CONFIRMATION_REQUIRED: gateOn ? 'true' : 'false',
        AIMEAT_RL_GLOBAL: '10000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_WORK: '1000',
        AIMEAT_RL_MEMORY: '1000', AIMEAT_RL_BOARDS: '1000',
        AIMEAT_DEFAULT_AGENT_SCOPES: '*',
        // The per-account lock is off by default; on here so attach-email's lock is under test.
        AIMEAT_SIGN_IN_LOCKOUT: 'on', AIMEAT_PASSWORD_LOCKOUT_ATTEMPTS: '5',
    };
    const child = spawn('node', [...nodeEntryArgs(), 'start', ...db.args],
        { env, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
    return waitForServer(child, BASE, { label: 'the login-attach node' });
}

/**
 * Stop the node and wait until it has EXITED and its port answers nothing.
 *
 * `child.killed` turns true the moment the signal is SENT, not when the process ends, so the loop
 * this replaces waited 0.5 s. On a loaded CI runner the old node was still serving: the restart's
 * readiness poll was answered by the OLD node, the new one lost the port, and the old one then went
 * away under every later request ("fetch failed", 17 of 19, every nightly since 2026-10-07).
 */
async function stopServer(child: ChildProcess): Promise<void> {
    const exited = new Promise<void>(r => {
        if (child.exitCode !== null || child.signalCode !== null) r();
        else child.once('exit', () => r());
    });
    child.kill('SIGTERM');
    const done = await Promise.race([exited.then(() => true), new Promise<boolean>(r => setTimeout(() => r(false), 15_000))]);
    if (!done) { child.kill('SIGKILL'); await exited; }
    const start = Date.now();
    while (Date.now() - start < 15_000) {
        try { await fetch(`${BASE}/v1/spec`, { signal: AbortSignal.timeout(1000) }); }
        catch { break; } // nothing answers: the port is free
        await new Promise(r => setTimeout(r, 200));
    }
    await new Promise(r => setTimeout(r, 200)); // the DB lock follows the process
}

async function main() {
    const legacy = `legacy${Date.now() % 1000000}`;      // no-email account (the fatalii case)
    const lockName = `locktarget${Date.now() % 1000000}`; // takes the wrong guesses, so `legacy` stays usable
    const password = 'LegacyPass123';
    const emailOwner = `hasmail${Date.now() % 1000000}`;  // holds a taken (verified) email
    const takenEmail = `taken-${Date.now()}@example.com`;
    const keyOwner = `keyholder${Date.now() % 1000000}`;   // made by a code key, address unverified
    const keyEmail = `key-${Date.now()}@example.com`;
    const keyCode = 'KeyCode12345';
    const linkKeyOwner = `linkkey${Date.now() % 1000000}`;
    const linkKeyEmail = `linkkey-${Date.now()}@example.com`;
    const aloneKeyOwner = `alonekey${Date.now() % 1000000}`;
    const aloneKeyEmail = `alonekey-${Date.now()}@example.com`;
    const aloneKeyCode = `AloneKey-${Date.now()}-code`;
    let verificationId = '';

    console.log('\n=== Login → attach-email recovery E2E ===\n');

    // ── Phase 0: with the gate OFF, seed accounts that PREDATE the operator turning the gate on:
    //    a no-email legacy account, and an account holding a verified email (via code-invite). ──
    console.log('Phase 0 — seed pre-gate accounts (email gate OFF)');
    let server = await startServer(false, true);
    try {
        await test('register no-email account WITH a password (POST /v1/ghii, gate off)', async () => {
            const { status, body } = await json('/v1/ghii', {
                method: 'POST', body: JSON.stringify({ username: legacy, display_name: 'Legacy User', password }),
            });
            assert(status === 201, `status ${status}: ${JSON.stringify(body.error)}`);
            const lock = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: lockName, display_name: 'Lock Target', password }) });
            assert(lock.status === 201, `lock target: ${lock.status} ${JSON.stringify(lock.body.error)}`);
        });
        await test('provision an account with a VERIFIED email (code-invite)', async () => {
            // emailHash is a verified-email binding, so the "email taken" case below needs a VERIFIED
            // owner: a code key makes the account and helpers/verified-email.ts verifies its address (no SMTP).
            const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: `inviter${Date.now() % 1000000}`, display_name: 'Inviter', password: 'InviteP123' }) });
            assert(reg.status === 201, `inviter reg ${reg.status}`);
            const inv = reg.body.data.owner.name as string;
            const tok = await ownerSignIn(BASE, inv, 'InviteP123');
            const token = tok.body.data.token as string;
            const org = await json('/v1/organisms', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ name: 'Attach Org', type: 'project', join_policy: 'invite_only', visibility: 'public' }) });
            assert(org.status === 201, `org ${org.status}`);
            const mint = await json(`/v1/organisms/${org.body.data.organism.id}/invitations/code`, {
                method: 'POST', headers: { Authorization: `Bearer ${token}` },
                body: JSON.stringify({ email: takenEmail, username: emailOwner, code: 'SuperSecret99', display_name: 'Has Mail' }),
            });
            assert(mint.status === 201, `code mint ${mint.status}: ${JSON.stringify(mint.body.error)}`);
            // A key's address starts unverified since 2026-10-06 (secaudit 2026-10 follow-up, A1).
            await markEmailVerified(emailOwner, takenEmail, { sqlitePath: db!.dbUrl || db!.sqlitePath, nodeId: NODE_ID });
            // A second key, left as the recipient gets it: its address unverified.
            const second = await json(`/v1/organisms/${org.body.data.organism.id}/invitations/code`, {
                method: 'POST', headers: { Authorization: `Bearer ${token}` },
                body: JSON.stringify({ email: keyEmail, username: keyOwner, code: keyCode, display_name: 'Key Holder' }),
            });
            assert(second.status === 201, `second code mint ${second.status}: ${JSON.stringify(second.body.error)}`);
            // A third key, whose holder enters by a sign-in link before signing in with the key.
            const third = await json(`/v1/organisms/${org.body.data.organism.id}/invitations/code`, {
                method: 'POST', headers: { Authorization: `Bearer ${token}` },
                body: JSON.stringify({ email: linkKeyEmail, username: linkKeyOwner, code: keyCode, display_name: 'Link Key Holder' }),
            });
            assert(third.status === 201, `third code mint ${third.status}: ${JSON.stringify(third.body.error)}`);
            // A fourth key, long enough to sign in alone in the node's window.
            const fourth = await json(`/v1/organisms/${org.body.data.organism.id}/invitations/code`, {
                method: 'POST', headers: { Authorization: `Bearer ${token}` },
                body: JSON.stringify({ email: aloneKeyEmail, username: aloneKeyOwner, code: aloneKeyCode, display_name: 'Alone Key Holder' }),
            });
            assert(fourth.status === 201 && fourth.body.data.key_alone === true, `fourth code mint ${fourth.status}: ${JSON.stringify(fourth.body.error ?? fourth.body.data?.key_alone)}`);
        });
    } finally {
        await stopServer(server);
    }

    // ── Restart with the gate ON (same DB): the legacy account now exists but is unverified. ──
    console.log('\nSwitching the email gate ON (restart, same DB)…');
    server = await startServer(true, false);
    try {
        console.log('\nPhase 0b — registration is now gated (no email → refused)');
        await test('register WITHOUT email under the gate → 400 EMAIL_REQUIRED (POST /v1/ghii)', async () => {
            const { status, body } = await json('/v1/ghii', {
                method: 'POST', body: JSON.stringify({ username: `noemail${Date.now() % 1000000}`, display_name: 'No Email', password }),
            });
            assert(status === 400, `expected 400, got ${status}`);
            assert(body.error?.code === 'EMAIL_REQUIRED', `code ${body.error?.code}`);
        });
        await test('register WITHOUT email under the gate → 400 EMAIL_REQUIRED (register-web)', async () => {
            const { status, body } = await json('/v1/ghii/register-web', {
                method: 'POST', body: JSON.stringify({ username: `noemailw${Date.now() % 1000000}`, display_name: 'No Email Web' }),
            });
            assert(status === 400, `expected 400, got ${status}`);
            assert(body.error?.code === 'EMAIL_REQUIRED', `code ${body.error?.code}`);
        });
        await test('register WITH a fresh email under the gate → 201 + verification_id (POST /v1/ghii)', async () => {
            const { status, body } = await json('/v1/ghii', {
                method: 'POST', body: JSON.stringify({ username: `withmail${Date.now() % 1000000}`, display_name: 'With Email', password, email: `fresh-${Date.now()}@example.com` }),
            });
            assert(status === 201, `expected 201, got ${status}: ${JSON.stringify(body.error)}`);
            assert(typeof body.data.verification_id === 'string' && body.data.verification_id.length > 0, 'verification_id present');
        });
        await test('register WITH an already-verified email under the gate → 201 + verification_id, as a fresh email', async () => {
            const { status, body } = await json('/v1/ghii', {
                method: 'POST', body: JSON.stringify({ username: `dupmail${Date.now() % 1000000}`, display_name: 'Dup', password, email: takenEmail }),
            });
            // Assertion changed on the developer's decision of 2026-12-15 (F-fb2e87eb74): registration does not tell whether an address has an account
            assert(status === 201, `expected 201, got ${status}: ${JSON.stringify(body.error)}`);
            assert(typeof body.data.verification_id === 'string' && body.data.verification_id.length > 0, 'verification_id present');
        });

        console.log('\nPhase 1 — login is gated and tells the client an email is required');
        await test('login with correct password → 403 EMAIL_NOT_VERIFIED with details', async () => {
            const { status, body } = await json('/v1/ghii/login', {
                method: 'POST', body: JSON.stringify({ username: legacy, password }),
            });
            assert(status === 403, `expected 403, got ${status}`);
            assert(body.error?.code === 'EMAIL_NOT_VERIFIED', `code ${body.error?.code}`);
            assert(body.error?.details?.email_required === true, 'details.email_required should be true');
            assert(body.error?.details?.has_email === false, 'details.has_email should be false for a legacy account');
        });
        await test('a code key\'s holder signs in with the code → 403 EMAIL_NOT_VERIFIED that says the address exists', async () => {
            // The sign-in window (sdk-libs/auth/modal.js) opens the email completion on this answer and
            // prefills the address, so the key holder confirms it with a code sent at that moment.
            const { status, body } = await json('/v1/ghii/login', {
                method: 'POST', body: JSON.stringify({ username: keyOwner, password: keyCode }),
            });
            assert(status === 403, `expected 403, got ${status}`);
            assert(body.error?.code === 'EMAIL_NOT_VERIFIED', `code ${body.error?.code}`);
            assert(body.error?.details?.has_email === true, 'details.has_email should be true for a key account');
            assert(body.error?.details?.username === undefined, 'a sign-in that named the account is not told its username');
        });
        // A key that comes alone names no account, so the answer says which one: the window confirms
        // the address with that username and the key, and the first sign-in with the key alone follows.
        await test('a long code key alone → 403 EMAIL_NOT_VERIFIED with its username; the address step and the first sign-in follow', async () => {
            const wrong = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ key: `NotAnyKey-${Date.now()}-code` }) });
            assert(wrong.status === 401 && wrong.body.error?.details?.username === undefined, `an unknown key names no account: ${wrong.status} ${JSON.stringify(wrong.body.error?.details)}`);
            const alone = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ key: aloneKeyCode }) });
            assert(alone.status === 403 && alone.body.error?.code === 'EMAIL_NOT_VERIFIED', `expected 403 EMAIL_NOT_VERIFIED, got ${alone.status} ${alone.body.error?.code}`);
            assert(alone.body.error?.details?.username === aloneKeyOwner && alone.body.error?.details?.has_email === true,
                `the answer names the key's account: ${JSON.stringify(alone.body.error?.details)}`);
            const attach = await json('/v1/ghii/login/attach-email', {
                method: 'POST', body: JSON.stringify({ username: alone.body.error.details.username, password: aloneKeyCode, email: aloneKeyEmail }),
            });
            assert(attach.status === 200 && typeof attach.body.data?.verification_id === 'string', `attach-email with the key ${attach.status}: ${JSON.stringify(attach.body.error)}`);
            const code = '535353';
            const id = await seedEmailVerification(aloneKeyOwner, aloneKeyEmail, code, { sqlitePath: db!.dbUrl || db!.sqlitePath });
            const verified = await json('/v1/ghii/verify-email', { method: 'POST', body: JSON.stringify({ verification_id: id, code }) });
            assert(verified.status === 200, `verify-email ${verified.status}: ${JSON.stringify(verified.body.error)}`);
            const first = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ key: aloneKeyCode }) });
            assert(first.status === 200 && first.body.data?.key_credentials?.username === aloneKeyOwner, `the key alone signs in after the address: ${first.status} ${JSON.stringify(first.body.error)}`);
            const me = await json('/v1/ghii/me', { headers: { Authorization: `Bearer ${first.body.data.token}` } });
            assert(me.status === 200 && JSON.stringify(me.body.data ?? {}).includes(aloneKeyOwner), `the session is the key's account: ${me.status}`);
        });
        await test('login with WRONG password → generic 401 (no email hint leaked)', async () => {
            const { status, body } = await json('/v1/ghii/login', {
                method: 'POST', body: JSON.stringify({ username: legacy, password: 'wrong' }),
            });
            assert(status === 401, `expected 401, got ${status}`);
            assert(body.error?.code === 'AUTH_REQUIRED', `code ${body.error?.code}`);
        });

        console.log('\nPhase 2 — attach-email validates + re-verifies the password');
        await test('attach-email missing email → 400', async () => {
            const { status, body } = await json('/v1/ghii/login/attach-email', {
                method: 'POST', body: JSON.stringify({ username: legacy, password }),
            });
            assert(status === 400, `expected 400, got ${status}`);
            assert(body.error?.code === 'INVALID_INPUT', `code ${body.error?.code}`);
        });
        await test('attach-email invalid email format → 400', async () => {
            const { status } = await json('/v1/ghii/login/attach-email', {
                method: 'POST', body: JSON.stringify({ username: legacy, password, email: 'nope' }),
            });
            assert(status === 400, `expected 400, got ${status}`);
        });
        await test('attach-email WRONG password → 401 (cannot attach to someone else\'s account)', async () => {
            const { status, body } = await json('/v1/ghii/login/attach-email', {
                method: 'POST', body: JSON.stringify({ username: legacy, password: 'wrong', email: 'a@b.com' }),
            });
            assert(status === 401, `expected 401, got ${status}`);
            assert(body.error?.code === 'AUTH_REQUIRED', `code ${body.error?.code}`);
        });
        await test('attach-email for an account that does not exist → the same 401 as a wrong password', async () => {
            const attach = (username: string) => json('/v1/ghii/login/attach-email', {
                method: 'POST', body: JSON.stringify({ username, password: 'wrong', email: 'a@b.com' }),
            });
            const missing = await attach(`nobody${Date.now() % 1000000}`);
            const wrong = await attach(lockName);
            assert(missing.status === 401 && missing.body.error?.code === 'AUTH_REQUIRED', `missing account: ${missing.status} ${JSON.stringify(missing.body.error)}`);
            assert(missing.body.error?.message === wrong.body.error?.message, `messages differ: ${missing.body.error?.message} / ${wrong.body.error?.message}`);
        });
        await test('attach-email locks the account after the lockout count, and then refuses the RIGHT password', async () => {
            let last = { status: 0, body: {} as any };
            for (let i = 0; i < 6; i++) {
                last = await json('/v1/ghii/login/attach-email', {
                    method: 'POST', body: JSON.stringify({ username: lockName, password: `wrong${i}`, email: 'a@b.com' }),
                });
            }
            assert(last.status === 429 && last.body.error?.code === 'PASSWORD_LOCKED', `after 6 wrong: ${last.status} ${JSON.stringify(last.body.error)}`);
            const right = await json('/v1/ghii/login/attach-email', {
                method: 'POST', body: JSON.stringify({ username: lockName, password, email: 'a@b.com' }),
            });
            assert(right.status === 429 && right.body.error?.code === 'PASSWORD_LOCKED', `right password while locked: ${right.status} ${JSON.stringify(right.body.error)}`);
        });
        await test('attach-email federated username → 400 FEDERATION_UNSUPPORTED', async () => {
            const { status, body } = await json('/v1/ghii/login/attach-email', {
                method: 'POST', body: JSON.stringify({ username: `${legacy}@some-other-node`, password, email: 'a@b.com' }),
            });
            assert(status === 400, `expected 400, got ${status}`);
            assert(body.error?.code === 'FEDERATION_UNSUPPORTED', `code ${body.error?.code}`);
        });
        await test('attach-email with an email already owned by another account → answered as a free one, and the holder keeps it', async () => {
            // Assertion changed on the developer's decision of 2026-12-24 (item 37.4): 409 EMAIL_TAKEN
            // told a caller who had not shown they hold the address that it has an account.
            const attach = (email: string) => json('/v1/ghii/login/attach-email', {
                method: 'POST', body: JSON.stringify({ username: legacy, password, email }),
            });
            const free = await attach(`free-${Date.now()}@example.com`);
            const taken = await attach(takenEmail);
            assert(taken.status === 200 && free.status === 200, `both answer 200: ${taken.status} ${JSON.stringify(taken.body.error)} / ${free.status}`);
            assert(sameJson(Object.keys(taken.body.data).sort(), Object.keys(free.body.data).sort()), `the same fields: ${Object.keys(taken.body.data)}`);
            assert(typeof taken.body.data.verification_id === 'string' && taken.body.data.email_sent === free.body.data.email_sent && taken.body.data.message === free.body.data.message,
                `the same answer: ${JSON.stringify(taken.body.data)} / ${JSON.stringify(free.body.data)}`);
            // No code confirms it, and the account stays behind the gate.
            const guess = await json('/v1/ghii/verify-email', { method: 'POST', body: JSON.stringify({ verification_id: taken.body.data.verification_id, code: '000000' }) });
            assert(guess.status === 400 && guess.body.error?.code === 'INVALID_CODE', `a guess: ${guess.status} ${JSON.stringify(guess.body.error)}`);
            const gated = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: legacy, password }) });
            assert(gated.status === 403 && gated.body.error?.code === 'EMAIL_NOT_VERIFIED', `still gated: ${gated.status} ${JSON.stringify(gated.body.error)}`);
            // The holder keeps the address: the next test signs in as the holder and reads the address and
            // its level (the holder's code key is replaced at the first sign-in, so it signs in only there).
        });

        await test('attach-email on an ALREADY VERIFIED account → 409, recovery handle untouched', async () => {
            // This endpoint takes NO session — only username + password. Without the
            // verificationLevel >= 1 gate a verified account's notificationEmail can be re-pointed
            // and magicLinkEnabled re-armed through it: post-compromise persistence on the recovery
            // handle. emailOwner was provisioned by code-invite (the code IS the password) with a
            // verified email, so it is the one verified account the suite holds.
            const attacker = `attacker-${Date.now()}@example.com`;
            const { status, body } = await json('/v1/ghii/login/attach-email', {
                method: 'POST', body: JSON.stringify({ username: emailOwner, password: 'SuperSecret99', email: attacker }),
            });
            assert(status === 409, `expected 409 for an already-verified account, got ${status}: ${JSON.stringify(body.error ?? body)}`);
            assert(body.error?.code === 'ALREADY_VERIFIED', `expected ALREADY_VERIFIED, got ${body.error?.code}`);

            // The refusal was real: the recovery email still points where it did.
            const login = await json('/v1/ghii/login', {
                method: 'POST', body: JSON.stringify({ username: emailOwner, password: 'SuperSecret99' }),
            });
            assert(login.status === 200, `verified account should log in, got ${login.status}: ${JSON.stringify(login.body.error)}`);
            const me = await json('/v1/ghii/me', { headers: { Authorization: `Bearer ${login.body.data.token}` } });
            assert(me.status === 200, `me ${me.status}`);
            assert(me.body.data.notification_email === takenEmail,
                `the recovery email must be unchanged, got ${JSON.stringify(me.body.data.notification_email)}`);
            assert(me.body.data.verification_level >= 1,
                `the account must still be verified, got ${JSON.stringify(me.body.data.verification_level)}`);
        });

        console.log('\nPhase 3 — happy send returns a verification_id wired to verify-email');
        await test('attach-email correct password + fresh email → 200 + verification_id', async () => {
            const { status, body } = await json('/v1/ghii/login/attach-email', {
                method: 'POST', body: JSON.stringify({ username: legacy, password, email: `mine-${Date.now()}@example.com` }),
            });
            assert(status === 200, `expected 200, got ${status}: ${JSON.stringify(body.error)}`);
            assert(body.data.ok === true, 'data.ok true');
            assert(typeof body.data.verification_id === 'string' && body.data.verification_id.length > 0, 'verification_id present');
            verificationId = body.data.verification_id;
            // email_sent reflects whether SMTP is configured — boolean either way (true when the env has SMTP).
            assert(typeof body.data.email_sent === 'boolean', 'email_sent is a boolean');
        });
        await test('the key holder asks for a code to the key\'s own address with the key → 200 + verification_id', async () => {
            const { status, body } = await json('/v1/ghii/login/attach-email', {
                method: 'POST', body: JSON.stringify({ username: keyOwner, password: keyCode, email: keyEmail }),
            });
            assert(status === 200, `expected 200, got ${status}: ${JSON.stringify(body.error)}`);
            assert(typeof body.data.verification_id === 'string' && body.data.verification_id.length > 0, 'verification_id present');
        });
        await test('the key holder confirms the address first, and the first sign-in with the key still gives the new password', async () => {
            // On this node the holder confirms the address before any sign-in, so the confirmation
            // must not take the place of the first sign-in: that sign-in replaces the key, which the
            // person who minted it also knows, with a password only the holder gets.
            const code = '424242';
            const id = await seedEmailVerification(keyOwner, keyEmail, code, { sqlitePath: db!.dbUrl || db!.sqlitePath });
            const verified = await json('/v1/ghii/verify-email', { method: 'POST', body: JSON.stringify({ verification_id: id, code }) });
            assert(verified.status === 200, `verify-email ${verified.status}: ${JSON.stringify(verified.body.error)}`);
            const first = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: keyOwner, password: keyCode }) });
            assert(first.status === 200, `first sign-in with the key ${first.status}: ${JSON.stringify(first.body.error)}`);
            const issued = first.body.data.key_credentials;
            assert(typeof issued?.password === 'string' && issued.password.length > 0, `the first sign-in gave no new password: ${JSON.stringify(issued)}`);
            const old = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: keyOwner, password: keyCode }) });
            assert(old.status === 401, `the key still signs in after it was replaced: ${old.status}`);
            const fresh = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: keyOwner, password: issued.password }) });
            assert(fresh.status === 200 && !fresh.body.data.key_credentials, `the new password: ${fresh.status} ${JSON.stringify(fresh.body.error)}`);
        });
        await test('a key holder who enters by a sign-in link first still gets the new password at the first sign-in with the key', async () => {
            const dbArg = { sqlitePath: db!.dbUrl || db!.sqlitePath, nodeId: NODE_ID };
            await markEmailVerified(linkKeyOwner, linkKeyEmail, dbArg);
            const link = await seedSignInLink(BASE, linkKeyOwner, linkKeyEmail, dbArg);
            const token = new URL(link).searchParams.get('token') ?? '';
            const entered = await json(`/v1/ghii/magic-link/verify?token=${encodeURIComponent(token)}`);
            assert(entered.status === 200, `the sign-in link ${entered.status}: ${JSON.stringify(entered.body.error)}`);
            const first = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: linkKeyOwner, password: keyCode }) });
            assert(first.status === 200, `first sign-in with the key ${first.status}: ${JSON.stringify(first.body.error)}`);
            assert(typeof first.body.data.key_credentials?.password === 'string', `the first sign-in after a link gave no new password: ${JSON.stringify(first.body.data.key_credentials)}`);
        });
        await test('login still gated until the code is confirmed → 403', async () => {
            const { status } = await json('/v1/ghii/login', {
                method: 'POST', body: JSON.stringify({ username: legacy, password }),
            });
            assert(status === 403, `expected 403, got ${status}`);
        });
        await test('verify-email with a wrong code → INVALID_CODE (record is wired, not yet verified)', async () => {
            const { status, body } = await json('/v1/ghii/verify-email', {
                method: 'POST', body: JSON.stringify({ verification_id: verificationId, code: '000000' }),
            });
            assert(status === 400, `expected 400, got ${status}`);
            assert(body.error?.code === 'INVALID_CODE', `code ${body.error?.code}`);
        });

        console.log('\n─────────────────────────────────────');
        console.log(`Results: ${passed} passed, ${failed} failed, ${passed + failed} total`);
    } finally {
        server.kill('SIGTERM');
        setTimeout(() => { if (!server.killed) server.kill('SIGKILL'); }, 3000);
        cleanupDb();
    }
    if (failed > 0) { console.log('⚠️  Some tests failed!'); process.exit(1); }
    console.log('✅ All tests passed!');
}

main().catch((e) => { console.error(e); process.exit(1); });

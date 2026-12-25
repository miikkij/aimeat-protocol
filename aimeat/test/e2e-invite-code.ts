/**
 * @file test/e2e-invite-code.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An emailed invitation is accepted with a code to the invited address, not a password
 *   (routes/invite-accept.ts, services/invitation/code.ts; Jouni, 2026-12-02,
 *   decision-an-emailed-invitation-is-accepted-with-a-code-to-the-invited).
 *
 *   It runs its own node with email on (a real SMTP sink), because the code is the whole point and the
 *   shared test node sends no mail. Pass criteria, each on the real node and the real mail:
 *     - `request_code` mails six digits to the invited address and makes no account;
 *     - the right code with a name makes the account with no password, signs it in, joins the
 *       organism, and the address is verified: a sign-in link asked for that address arrives;
 *     - THE REFUSALS: a code before any was asked, a wrong code, a used invitation, and the sixth
 *       guess of one code are refused, and nothing is made by any of them; a right code after five
 *       wrong ones is refused too;
 *     - an invitation to an address that has an account answers whoever holds the link as one to a
 *       free address: only the right code, or the holder's own session, is told (item 37.4).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=invite-code
 * @version-history
 *   2026-12-25 — The new account, which has no password, answers a password sign-in as a wrong password (Core AUTH-06).
 *   2026-12-24 — An invitation to an address with an account does not say so to the holder of the link
 *     (security review, item 37.4; Jouni, 2026-12-24).
 *   v1.0.0 — 2026-12-02 — Initial (wish-kutsu-ilman-salasanaa-kutsulinkki-kirjaa-sis-n-kuten-valmis-).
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
import { test, assert, expectRefusal, finish } from './helpers/harness.js';

const PORT = Number(process.env.E2E_INVITE_CODE_PORT ?? 28636);
const SMTP_PORT = PORT + 1;
// Its own node, so its own address: the harness's json() reads the runner's E2E_BASE.
const BASE = `http://127.0.0.1:${PORT}`;

function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }

// Every request comes from its own documentation address: the accept allows ten per ten minutes per
// address, and this suite sends more. The node trusts loopback as a proxy (AIMEAT_TRUST_PROXY below).
let clientSeq = 0;
const asClient = () => ({ 'X-Forwarded-For': `198.51.100.${++clientSeq}` });

async function json(path: string, opts: RequestInit = {}): Promise<{ status: number; body: any }> {
    let res: Response | null = null;
    for (let attempt = 0; attempt < 5; attempt++) {
        try {
            res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...asClient(), ...opts.headers } });
            break;
        } catch (err) {
            if (attempt === 4) throw err;
            await sleep(500);
        }
    }
    if (!res) throw new Error('unreachable');
    const ct = res.headers.get('content-type') ?? '';
    const body = res.status === 204 ? null : ct.includes('json') ? await res.json() : { _raw: await res.text() };
    return { status: res.status, body };
}

let node: ChildProcess | null = null;
let nodeLog = '';
let smtp: FakeSmtp | null = null;
const dbDir = mkdtempSync(join(tmpdir(), 'aimeat-invitecode-'));
let db: OwnNodeDb | null = null;

async function startNode(): Promise<void> {
    db = await ownNodeDb(String(PORT), { sqlitePath: join(dbDir, 'invite.db') });
    node = spawn('node', [...nodeEntryArgs(), 'start', ...db.args, '--port', String(PORT)], {
        cwd: process.cwd(),
        env: {
            ...process.env,
            ...db.env,
            AIMEAT_PORT: String(PORT),
            AIMEAT_BASE_URL: BASE,
            AIMEAT_SMTP_HOST: '127.0.0.1',
            AIMEAT_SMTP_PORT: String(SMTP_PORT),
            AIMEAT_SMTP_SECURE: 'false',
            AIMEAT_SMTP_REJECT_UNAUTHORIZED: 'false',
            AIMEAT_SMTP_FROM: 'AIMEAT Test <noreply@aimeat.test>',
            AIMEAT_TRUST_PROXY: 'loopback',
            AIMEAT_RL_GLOBAL: '10000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_WORK: '1000', AIMEAT_RL_MEMORY: '1000',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    node.stdout?.on('data', c => { nodeLog += c.toString(); });
    node.stderr?.on('data', c => { nodeLog += c.toString(); });
    await waitForServer(node, BASE, { label: 'the invite-code node' });
}

async function stopAll(): Promise<void> {
    if (node) { node.kill(); node = null; }
    if (smtp) { await smtp.close(); smtp = null; }
    await sleep(300);
    try { rmSync(dbDir, { recursive: true, force: true }); } catch { /* the OS will get it */ }
}

console.log('\n=== An emailed invitation is accepted with a code, not a password ===\n');

async function run() {
    smtp = await startFakeSmtp({ port: SMTP_PORT });
    await startNode();

    const stamp = Date.now().toString(36);
    const inviterName = `icop${stamp}`;
    let inviterToken = '';
    let orgId = '';
    const tokenOf = (acceptUrl: string) => new URL(acceptUrl).searchParams.get('token') ?? '';

    /** An email invitation to `email`, as an admin of the organism; its raw token. */
    async function invite(email: string): Promise<string> {
        const r = await json(`/v1/organisms/${orgId}/invitations/email`, {
            method: 'POST', headers: { Authorization: `Bearer ${inviterToken}` }, body: JSON.stringify({ email, orgRole: 'admin' }),
        });
        assert(r.status === 201 || r.status === 200, `invite ${r.status}: ${JSON.stringify(r.body?.error)}`);
        const token = tokenOf(r.body.data.accept_url);
        assert(token.length > 20, `accept_url: ${r.body.data.accept_url}`);
        return token;
    }
    const accept = (token: string, body: Record<string, unknown>) =>
        json(`/v1/invitations/${encodeURIComponent(token)}/accept`, { method: 'POST', body: JSON.stringify(body) });
    /** Ask for the code and read it from the mail to `email`. */
    async function codeFor(token: string, email: string): Promise<string> {
        smtp!.clear();
        const r = await accept(token, { request_code: true });
        assert(r.status === 200 && r.body.data.status === 'code_sent' && r.body.data.sent === true, `request_code ${r.status}: ${JSON.stringify(r.body)}`);
        const mail = await smtp!.waitForMail(email, /\b\d{6}\b/);
        return /\b(\d{6})\b/.exec(mail.text)![1];
    }

    const email = `ickutsuttu${stamp}@aimeat.test`;
    const name = `ickutsuttu${stamp}`;
    let token = '';

    await test('setup: an operator with an organism invites a person by email', async () => {
        inviterToken = (await registerOwner(BASE, inviterName, { displayName: 'Invite Operator' })).token;
        const o = await json('/v1/organisms', {
            method: 'POST', headers: { Authorization: `Bearer ${inviterToken}` },
            body: JSON.stringify({ name: 'Koti', description: 'The family place', type: 'project', join_policy: 'invite', visibility: 'private' }),
        });
        assert(o.status === 201, `organism ${o.status}: ${JSON.stringify(o.body?.error)}`);
        orgId = o.body.data.organism.id;
        token = await invite(email);
    });

    await test('DENIAL: the inviter, who holds the link, signed in can neither ask a code nor take the invitation', async () => {
        smtp!.clear();
        const asked = await json(`/v1/invitations/${encodeURIComponent(token)}/accept`, {
            method: 'POST', headers: { Authorization: `Bearer ${inviterToken}` }, body: JSON.stringify({ request_code: true }),
        });
        expectRefusal(asked, 403, 'EMAIL_MISMATCH');
        const took = await json(`/v1/invitations/${encodeURIComponent(token)}/accept`, {
            method: 'POST', headers: { Authorization: `Bearer ${inviterToken}` }, body: '{}',
        });
        expectRefusal(took, 403, 'EMAIL_MISMATCH');
        assert((await json(`/v1/invitations/${encodeURIComponent(token)}`)).status === 200, 'the invitation stays open');
        await sleep(500);
        assert(smtp!.mailTo(email).length === 0, `no code was mailed: ${smtp!.mailTo(email).length}`);
    });

    await test('DENIAL: a code before any was asked is refused, and no account is made', async () => {
        const r = await accept(token, { username: name, code: '123456' });
        assert(r.status === 400 && r.body.error?.code === 'CODE_EXPIRED', `accept ${r.status}: ${JSON.stringify(r.body?.error)}`);
        const again = await json(`/v1/invitations/${encodeURIComponent(token)}`);
        assert(again.status === 200, `the invitation stays open: ${again.status}`);
    });

    let code = '';
    await test('request_code mails six digits to the invited address and makes nothing', async () => {
        code = await codeFor(token, email);
        assert(/^\d{6}$/.test(code), `code ${code}`);
        const inv = await json(`/v1/invitations/${encodeURIComponent(token)}`);
        assert(inv.status === 200 && inv.body.data.invitation.registered === false, `no account yet: ${JSON.stringify(inv.body?.data?.invitation)}`);
    });

    await test('DENIAL: a wrong code is refused, and the invitation stays open', async () => {
        const wrong = code === '000000' ? '111111' : '000000';
        const r = await accept(token, { username: name, code: wrong });
        assert(r.status === 400 && r.body.error?.code === 'INVALID_CODE', `wrong ${r.status}: ${JSON.stringify(r.body?.error)}`);
        assert((await json(`/v1/invitations/${encodeURIComponent(token)}`)).status === 200, 'the invitation is still open');
    });

    let session = '';
    await test('the right code with a name makes the account with no password, signs it in and joins the organism', async () => {
        const r = await accept(token, { username: name, code });
        assert(r.status === 200, `accept ${r.status}: ${JSON.stringify(r.body?.error)}`);
        const d = r.body.data;
        assert(d.created_account === true && d.status === 'joined' && d.organism_id === orgId, `answer ${JSON.stringify(d)}`);
        assert(typeof d.token === 'string' && d.token.length > 20, 'a session token');
        assert(d.email_verification === undefined, `no second code: ${JSON.stringify(d.email_verification)}`);
        session = d.token;
        const members = await json(`/v1/organisms/${orgId}`, { headers: { Authorization: `Bearer ${session}` } });
        assert(members.status === 200, `the new member reads the organism: ${members.status}`);
        const pw = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: name, password: 'anything-at-all-1' }) });
        expectRefusal(pw, 401, 'AUTH_REQUIRED');
    });

    await test('the address is verified: a sign-in link asked for it arrives', async () => {
        smtp!.clear();
        const r = await json('/v1/ghii/magic-link', { method: 'POST', body: JSON.stringify({ email }) });
        assert(r.status === 200, `magic-link ${r.status}: ${JSON.stringify(r.body).slice(0, 300)}`);
        const mail = await smtp!.waitForMail(email, /magic-link\/open\?token=/);
        assert(!!mail, 'no sign-in link');
    });

    await test('DENIAL: the used invitation and its code are refused', async () => {
        const r = await accept(token, { username: `${name}b`, code });
        assert(r.status === 410 && r.body.error?.code === 'INVITE_USED', `again ${r.status}: ${JSON.stringify(r.body?.error)}`);
    });

    await test('DENIAL: five wrong guesses end the code; the sixth and the right one are refused, and nothing is made', async () => {
        const email2 = `ickaksi${stamp}@aimeat.test`;
        const token2 = await invite(email2);
        const right = await codeFor(token2, email2);
        const wrong = right === '000000' ? '111111' : '000000';
        for (let i = 0; i < 5; i++) {
            const r = await accept(token2, { username: `ickaksi${stamp}`, code: wrong });
            assert(r.status === 400 && r.body.error?.code === 'INVALID_CODE', `guess ${i + 1}: ${r.status} ${JSON.stringify(r.body?.error)}`);
        }
        const sixth = await accept(token2, { username: `ickaksi${stamp}`, code: right });
        assert(sixth.status === 429 && sixth.body.error?.code === 'TOO_MANY_ATTEMPTS', `sixth ${sixth.status}: ${JSON.stringify(sixth.body?.error)}`);
        const inv = await json(`/v1/invitations/${encodeURIComponent(token2)}`);
        assert(inv.status === 200 && inv.body.data.invitation.registered === false, `nothing made: ${JSON.stringify(inv.body?.data?.invitation)}`);
        // A new code is the way on, and it works.
        const fresh = await codeFor(token2, email2);
        const ok = await accept(token2, { username: `ickaksi${stamp}`, code: fresh });
        assert(ok.status === 200 && ok.body.data.created_account === true, `a new code: ${ok.status} ${JSON.stringify(ok.body?.error)}`);
    });

    await test('an invitation to an address with an account says so only to the right code and to that account itself', async () => {
        // `email` has an account by now (the acceptance above), `freeEmail` has none.
        const freeEmail = `icvapaa${stamp}@aimeat.test`;
        const takenLink = await invite(email);
        const freeLink = await invite(freeEmail);
        const look = async (link: string, bearer?: string) => (await json(`/v1/invitations/${encodeURIComponent(link)}`,
            bearer ? { headers: { Authorization: `Bearer ${bearer}` } } : {})).body.data.invitation.registered;
        assert(await look(takenLink) === false && await look(freeLink) === false, 'the link alone tells neither');
        assert(await look(takenLink, inviterToken) === false, 'the inviter, who holds the link, is not told');
        assert(await look(takenLink, session) === true, 'the account itself is');

        // Before a code is asked, and with a wrong one, both links answer the same.
        const early = [await accept(takenLink, { username: `icx${stamp}`, code: '123456' }), await accept(freeLink, { username: `icx${stamp}`, code: '123456' })];
        for (const r of early) expectRefusal(r, 400, 'CODE_EXPIRED');
        const right = await codeFor(takenLink, email);
        const freeRight = await codeFor(freeLink, freeEmail);
        const wrongOf = (c: string) => (c === '000000' ? '111111' : '000000');
        expectRefusal(await accept(takenLink, { username: `icx${stamp}`, code: wrongOf(right) }), 400, 'INVALID_CODE');
        expectRefusal(await accept(freeLink, { username: `icx${stamp}`, code: wrongOf(freeRight) }), 400, 'INVALID_CODE');

        // The right code shows the caller reads the mailbox, so it is told; no account is made.
        expectRefusal(await accept(takenLink, { username: `icx${stamp}`, code: right }), 409, 'EMAIL_TAKEN');
        const none = await json(`/v1/ghii/${encodeURIComponent(`icx${stamp}`)}`);
        assert(none.status === 404, `no account was made: ${none.status}`);
        // The designed use: the person signs in with the account they have and takes the invitation.
        const took = await json(`/v1/invitations/${encodeURIComponent(takenLink)}/accept`, {
            method: 'POST', headers: { Authorization: `Bearer ${session}` }, body: '{}',
        });
        assert(took.status === 200, `the account itself accepts: ${took.status} ${JSON.stringify(took.body?.error)}`);
        expectRefusal(await json(`/v1/invitations/${encodeURIComponent(takenLink)}`), 410, 'INVITE_USED');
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

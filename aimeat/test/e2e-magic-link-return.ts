/**
 * @file test/e2e-magic-link-return.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The emailed sign-in link returns the person to the place they asked from, and never
 *   anywhere else.
 *
 *   WHY THIS SUITE EXISTS. Until 2026-09-29 GET /v1/ghii/magic-link/open always redirected to the
 *   front page, so a person who asked for a link inside an app, or on any page of the node, had to
 *   find their way back after signing in. POST /v1/ghii/magic-link now takes `redirect`: a path of
 *   this node, or an address on one of this node's own published app origins. The link carries it,
 *   and the open endpoint checks it again, because the person's own mail is not a trusted store and
 *   a link can be edited before it is opened.
 *
 *   WHAT IT PROVES. A path lands on that path. An app origin the node serves lands on that app. A
 *   foreign address, asked for or written into the link afterwards, lands on the front page, signed
 *   in, because the token was good and only the address was not. A refused token still goes to the
 *   front page with `auth_error`, whatever address it carries. The session a link opens is the
 *   mailed account's, and the operator's endpoint refuses it with 403. On an account with two-step
 *   sign-in the link opens no session: it redirects to `/?auth_step=second_factor` with a ticket
 *   cookie, and POST /v1/ghii/magic-link/second-factor opens the session once, with the right code.
 *   POST /v1/ghii/login/attach-email asks such an account for its code too.
 *
 *   It runs its own node, with email on (a real SMTP sink) and app origins on, because the shared
 *   E2E server has neither. That node follows the run's backend (test/helpers/own-node-db.ts).
 *   `E2E_MAGIC_RETURN_PORT` moves
 *   it (default 28030, with the SMTP sink one port above).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=magic-link-return
 * @version-history
 *   2026-12-25 — The link's GET names its account to a request that accepts JSON (security review portion 55).
 *   2026-12-22 — The pair is 28030 and 28031: its SMTP sink was on 28455, the node of e2e-sign-in-policy.
 *   2026-12-01 — A link is opened by its GET and the person's press: a fetch (a mail scanner) spends
 *     nothing, and a press from another site is refused.
 *   2026-10-31 — A link asked for from the consent page returns to it, and the mail is in the language
 *     the page sent (`lang`), not the account's (v27 P1, the store's sign-in).
 *   2026-10-24 — POST /v1/ghii/verify-email refuses a sign-in link's token and leaves the link live (secaudit2026oct22, verify-email:no-purpose-binding).
 *   2026-10-16 — The node(s) this suite starts follow the run's backend (test/helpers/own-node-db.ts); they were SQLite on both runs (QA audit P1-02).
 *   v1.1.0 — 2026-10-09 — Two-step sign-in: the link, the code step and attach-email (secaudit
 *     2026-10-09, S1).
 *   v1.0.0 — 2026-09-29 — Initial (the emailed link returns to the place it was asked from).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TOTP, Secret } from 'otpauth';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { startFakeSmtp, type FakeSmtp } from './helpers/fake-smtp.js';
import { registerOwner, ownerToken as passwordToken, OWNER_PASSWORD } from './helpers/owner-login.js';
import { seedPassword } from './helpers/seed-password.js';
import { openSignInLink } from './helpers/open-sign-in-link.js';
import { ownNodeDb, type OwnNodeDb } from './helpers/own-node-db.js';

const PORT = Number(process.env.E2E_MAGIC_RETURN_PORT ?? 28030);
const SMTP_PORT = PORT + 1;
const BASE = `http://127.0.0.1:${PORT}`;
const APP_HOST = 'apps.aimeat.test';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err) { failed++; console.error(`  ❌ ${name}: ${(err as Error).message}`); if (process.env.E2E_ML_DEBUG) console.error(nodeLog.slice(-4000)); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }
function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }

// Every request comes from a different documentation address. The link request allows five per ten
// minutes per address, and this suite asks for more than five links; its node trusts loopback as a
// proxy (AIMEAT_TRUST_PROXY below), so it reads the forwarded address as the client's.
let clientSeq = 0;
const asClient = () => ({ 'X-Forwarded-For': `203.0.113.${++clientSeq}` });

async function json(path: string, opts: RequestInit = {}): Promise<{ status: number; body: any }> {
    let res: Response | null = null;
    for (let attempt = 0; attempt < 5; attempt++) {
        try {
            res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...asClient(), ...opts.headers } });
            break;
        } catch (err) {
            // The node is still standing extensions up for a few seconds after /v1/spec answers.
            if (attempt === 4) throw err;
            await sleep(500);
        }
    }
    if (!res) throw new Error('unreachable');
    const ct = res.headers.get('content-type') ?? '';
    const body = res.status === 204 ? null : ct.includes('json') ? await res.json() : { _raw: await res.text() };
    return { status: res.status, body };
}

/**
 * A session for an account the web door made, which has no password. The owner-key sign-in that
 * used to open it is removed in 4.0.0, so the account gets a password in this node's database and
 * signs in with it (helpers/seed-password.ts). Done before two-step sign-in is armed.
 */
async function ownerToken(owner: string): Promise<string> {
    await seedPassword(owner, OWNER_PASSWORD, { sqlitePath: db!.dbUrl || db!.sqlitePath });
    return passwordToken(BASE, owner);
}

/** The code an authenticator app shows now (or `offset` periods later) for this secret. */
function totpCode(secret: string, offset = 0): string {
    return new TOTP({ secret: Secret.fromBase32(secret), algorithm: 'SHA1', digits: 6, period: 30 })
        .generate({ timestamp: Date.now() + offset * 30_000 });
}

/** A six-digit code outside the window the server accepts around now. */
function wrongCode(secret: string): string {
    const near = new Set([-2, -1, 0, 1, 2].map(o => totpCode(secret, o)));
    for (let n = 0; ; n++) { const c = String(n).padStart(6, '0'); if (!near.has(c)) return c; }
}

/** Arm two-step sign-in on the account the token is for, and return its base32 secret. */
async function armTotp(token: string): Promise<string> {
    const setup = await json('/v1/ghii/totp/setup', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: '{}' });
    assert(setup.status === 200, `totp setup ${setup.status}: ${JSON.stringify(setup.body).slice(0, 300)}`);
    const secret = setup.body.data.totp_secret as string;
    const verify = await json('/v1/ghii/totp/verify', {
        method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ code: totpCode(secret) }),
    });
    assert(verify.status === 200, `totp verify ${verify.status}: ${JSON.stringify(verify.body).slice(0, 300)}`);
    return secret;
}

// ─── The node ─────────────────────────────────────────────────────────────────

let node: ChildProcess | null = null;
let nodeLog = '';
let smtp: FakeSmtp | null = null;
const dbDir = mkdtempSync(join(tmpdir(), 'aimeat-magicreturn-'));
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
            AIMEAT_APP_HOST: APP_HOST,
            AIMEAT_APP_ORIGIN_ENABLED: 'true',
            AIMEAT_SMTP_HOST: '127.0.0.1',
            AIMEAT_SMTP_PORT: String(SMTP_PORT),
            AIMEAT_SMTP_SECURE: 'false',
            AIMEAT_SMTP_REJECT_UNAUTHORIZED: 'false',
            AIMEAT_SMTP_FROM: 'AIMEAT Test <noreply@aimeat.test>',
            // A node on 127.0.0.1 trusts no proxy by default; this one trusts loopback, so the
            // forwarded address each request carries (asClient above) is the one it limits by.
            AIMEAT_TRUST_PROXY: 'loopback',
            AIMEAT_RL_GLOBAL: '10000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_WORK: '1000', AIMEAT_RL_MEMORY: '1000',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    node.stdout?.on('data', c => { nodeLog += c.toString(); });
    node.stderr?.on('data', c => { nodeLog += c.toString(); });
    await waitForServer(node, BASE, { label: 'the magic-link return node' });
}

async function stopAll(): Promise<void> {
    if (node) { node.kill(); node = null; }
    if (smtp) { await smtp.close(); smtp = null; }
    await sleep(300);
    try { rmSync(dbDir, { recursive: true, force: true }); } catch { /* the OS will get it */ }
}

// ─── The link, as the mail carries it ─────────────────────────────────────────

const LINK_RE = /(https?:\/\/[^\s"<>]*\/v1\/ghii\/magic-link\/open\?token=[a-f0-9]{64}[^\s"<>]*)/;

/** Ask for a link as the dialog does, and return the address the mail carries. */
async function askLink(email: string, redirect?: string, lang?: string): Promise<string> {
    return (await askLinkMail(email, redirect, lang)).link;
}

/** askLink(), with the mail's subject as well. */
async function askLinkMail(email: string, redirect?: string, lang?: string): Promise<{ link: string; subject: string }> {
    smtp!.clear();
    const body: Record<string, string> = { email };
    if (redirect !== undefined) body.redirect = redirect;
    if (lang !== undefined) body.lang = lang;
    const r = await json('/v1/ghii/magic-link', { method: 'POST', body: JSON.stringify(body) });
    assert(r.status === 200, `magic-link ${r.status}: ${JSON.stringify(r.body).slice(0, 300)}`);
    const mail = await smtp!.waitForMail(email, /magic-link\/open\?token=/);
    const m = LINK_RE.exec(mail.text);
    assert(!!m, `no link in the mail: ${mail.text.slice(0, 400)}`);
    return { link: m![1], subject: mail.subject };
}

/** Open a link as a browser and the person's press do, and say where it went and whether a session was opened. */
async function open(link: string): Promise<{ status: number; location: string; session: boolean }> {
    const r = await openSignInLink(link, { headers: asClient() });
    const session = r.headers.getSetCookie().some(c => c.startsWith('aimeat_rt=') && !/^aimeat_rt=;/.test(c));
    return { status: r.status, location: r.headers.get('location') ?? '', session };
}

/** The same link with its `redirect` replaced, the way a person or a mail filter could edit it. */
function withRedirect(link: string, redirect: string): string {
    const u = new URL(link);
    u.searchParams.set('redirect', redirect);
    return u.toString();
}

// ─── The run ──────────────────────────────────────────────────────────────────

console.log('\n=== The emailed sign-in link returns the person to the place they asked from ===\n');

async function run() {
    smtp = await startFakeSmtp({ port: SMTP_PORT });
    await startNode();

    const stamp = Date.now().toString(36);
    const userName = `mruser${stamp}`;
    const email = `${userName}@aimeat.test`;
    let userToken = '';
    let appOrigin = '';
    const opName = `mrop${stamp}`;
    let opToken = '';

    await test('setup: an operator exists, so the next account is an ordinary one', async () => {
        opToken = (await registerOwner(BASE, opName, { displayName: 'Return Operator' })).token;
    });

    await test('setup: the person registers and verifies the address, which turns the link on', async () => {
        const reg = await json('/v1/ghii/register-web', {
            method: 'POST',
            body: JSON.stringify({ username: userName, display_name: 'Return User', email }),
        });
        assert(reg.status === 201, `register ${reg.status}: ${JSON.stringify(reg.body).slice(0, 300)}`);
        const mail = await smtp!.waitForMail(email, /\b\d{6}\b/);
        const code = /\b(\d{6})\b/.exec(mail.text)![1];
        const verify = await json('/v1/ghii/verify-email', {
            method: 'POST', body: JSON.stringify({ verification_id: reg.body.data.verification_id, code }),
        });
        assert(verify.status === 200, `verify-email ${verify.status}: ${JSON.stringify(verify.body).slice(0, 300)}`);
        userToken = await ownerToken(userName);
    });

    await test('setup: the person publishes an app, and the node gives it an origin of its own', async () => {
        const html = '<!doctype html><html><head><title>Return demo</title></head><body>return demo</body></html>';
        const pub = await json('/v1/apps', {
            method: 'POST', headers: { Authorization: `Bearer ${userToken}` },
            body: JSON.stringify({ filename: 'return-demo.html', content: Buffer.from(html).toString('base64'), name: 'Return Demo', description: 'd', category: 'utility', tags: [] }),
        });
        assert(pub.status === 201, `publish ${pub.status}: ${JSON.stringify(pub.body).slice(0, 300)}`);
        // Opening the app on the apex assigns its subdomain and redirects there.
        const r = await fetch(`${BASE}/v1/apps/${userName}/return-demo.html?mode=inline`, { redirect: 'manual' });
        const loc = r.headers.get('location') ?? '';
        assert(r.status === 301 && loc.includes(`.${APP_HOST}:${PORT}`), `expected a redirect to the app origin, got ${r.status} ${loc}`);
        appOrigin = new URL(loc).origin;
    });

    // ── Asked for with a return address ──

    await test('a link asked for from a page of the node lands on that page, signed in', async () => {
        const link = await askLink(email, '/v1/profile?tab=agents#connect');
        const r = await open(link);
        assert(r.status === 302 && r.location === `${BASE}/v1/profile?tab=agents#connect`,
            `expected ${BASE}/v1/profile?tab=agents#connect, got ${r.status} ${r.location}`);
        assert(r.session, 'the link must open a session');
    });

    await test('a link asked for from inside an app lands back in that app, signed in', async () => {
        const back = `${appOrigin}/?view=board#week`;
        const link = await askLink(email, back);
        const r = await open(link);
        assert(r.status === 302 && r.location === back, `expected ${back}, got ${r.status} ${r.location}`);
        assert(r.session, 'the link must open a session');
    });

    // Secaudit 2026-10, WEB-3: anyone may ask for a link to somebody's address naming any app here, so
    // the address must be the account's own app, or one it holds a grant for.
    await test('a link that names another person\'s app the account never used lands on the front page, signed in', async () => {
        const html = '<!doctype html><html><head><title>Other</title></head><body>other</body></html>';
        const pub = await json('/v1/apps', {
            method: 'POST', headers: { Authorization: `Bearer ${opToken}` },
            body: JSON.stringify({ filename: 'other-demo.html', content: Buffer.from(html).toString('base64'), name: 'Other', description: 'd', category: 'utility', tags: [] }),
        });
        assert(pub.status === 201, `publish ${pub.status}: ${JSON.stringify(pub.body).slice(0, 300)}`);
        const r0 = await fetch(`${BASE}/v1/apps/${opName}/other-demo.html?mode=inline`, { redirect: 'manual' });
        const otherOrigin = new URL(r0.headers.get('location') ?? '').origin;
        assert(otherOrigin !== appOrigin && otherOrigin.includes(APP_HOST), `the other app's origin: ${otherOrigin}`);
        const r = await open(await askLink(email, `${otherOrigin}/`));
        assert(r.status === 302 && r.location === `${BASE}/`, `expected the front page, got ${r.status} ${r.location}`);
        assert(r.session, 'the good token still signs the person in');
    });

    // v27 P1, the store's sign-in: the buyer asks for the link in the consent window of an app the
    // account holds no grant for yet. The link returns to that window's page, a path of the node, and
    // the mail is in the page's language, not the account's.
    await test('a link asked for from the consent page of an app the account never used returns to that page, signed in', async () => {
        const back = '/v1/app-grant?req=agr-e2e-store&lang=en';
        const r = await open(await askLink(email, back, 'en'));
        assert(r.status === 302 && r.location === `${BASE}${back}`, `expected ${BASE}${back}, got ${r.status} ${r.location}`);
        assert(r.session, 'the link must open a session');
    });

    await test('the mail is written in the language of the page the link was asked from (v27 P1)', async () => {
        // The source was broken: the request carried no language and the mail used the account's.
        const fi = await askLinkMail(email, undefined, 'fi');
        assert(fi.subject === 'AIMEAT-kirjautumislinkkisi', `asked in Finnish, got ${fi.subject}`);
        const en = await askLinkMail(email, undefined, 'en');
        assert(en.subject === 'Your AIMEAT sign-in link', `asked in English, got ${en.subject}`);
        const other = await askLinkMail(email, undefined, 'xx');
        assert(other.subject === en.subject || other.subject === fi.subject, `an unknown language falls back to the account's, got ${other.subject}`);
    });

    await test('a link asked for with no return address still lands on the front page', async () => {
        const r = await open(await askLink(email));
        assert(r.status === 302 && r.location === `${BASE}/`, `expected the front page, got ${r.status} ${r.location}`);
        assert(r.session, 'the link must open a session');
    });

    // ── A foreign address ──

    await test('a link asked for with a foreign URL lands on the front page, and the mail does not carry the URL', async () => {
        const link = await askLink(email, 'https://evil.example/steal');
        assert(!link.includes('evil.example'), `the mail must not carry a foreign address: ${link}`);
        const r = await open(link);
        assert(r.status === 302 && r.location === `${BASE}/`, `expected the front page, got ${r.status} ${r.location}`);
        assert(r.session, 'a good token still signs the person in; only the address is dropped');
    });

    // Each of these is written into a good link after it was sent. The open endpoint is the check
    // that counts, because the link in a person's mailbox is not something the node controls.
    const forged: Array<[string, string]> = [
        ['a foreign https URL', 'https://evil.example/'],
        ['a protocol-relative address', '//evil.example/'],
        ['a backslash the browser reads as a slash', '/\\evil.example'],
        ['a tab the browser drops', '/\t/evil.example'],
        ['a javascript: address', 'javascript:alert(1)'],
        ['an app host subdomain nothing is published at', `http://nothing-here.${APP_HOST}:${PORT}/`],
        ['a subdomain nested under a real app', `http://a.${appOrigin ? new URL(appOrigin).hostname : `x.${APP_HOST}`}:${PORT}/`],
        ['the node itself, lookalike host', `http://127.0.0.1.evil.example:${PORT}/`],
    ];
    for (const [what, value] of forged) {
        await test(`a link edited to carry ${what} lands on the front page`, async () => {
            const link = withRedirect(await askLink(email), value);
            const r = await open(link);
            assert(r.status === 302 && r.location === `${BASE}/`, `expected the front page, got ${r.status} ${r.location}`);
        });
    }

    await test('a real app origin on another port or with a user name in it lands on the front page', async () => {
        const host = new URL(appOrigin).hostname;
        for (const value of [`http://${host}:${PORT + 7}/`, `http://someone@${host}:${PORT}/`, `https://${host}:${PORT}/`]) {
            const r = await open(withRedirect(await askLink(email), value));
            assert(r.status === 302 && r.location === `${BASE}/`, `${value}: expected the front page, got ${r.status} ${r.location}`);
        }
    });

    // ── Whose session it is ──

    await test("the session a link opens is the mailed account's, and it cannot act as another person", async () => {
        // The return address changes where the browser goes, never whose session it carries. The
        // operator is a different person here (the first account); the link's session is refused
        // on the operator's endpoint, whatever address the link returned to.
        const link = await askLink(email, `${appOrigin}/`);
        const r = await openSignInLink(link, { headers: asClient() });
        assert(r.status === 302 && r.headers.get('location') === `${appOrigin}/`, `open: ${r.status} ${r.headers.get('location')}`);
        const cookie = r.headers.getSetCookie().find(c => c.startsWith('aimeat_rt=') && !/^aimeat_rt=;/.test(c));
        assert(!!cookie, 'the link must set the refresh cookie');
        const refresh = await json('/v1/auth/refresh', {
            method: 'POST', headers: { Cookie: cookie!.split(';')[0], 'X-AIMEAT-Refresh': '1' },
        });
        assert(refresh.status === 200, `refresh ${refresh.status}: ${JSON.stringify(refresh.body).slice(0, 300)}`);
        const token = refresh.body.data.token as string;
        const me = await json('/v1/ghii/me', { headers: { Authorization: `Bearer ${token}` } });
        assert(me.status === 200 && me.body.data.ghii === `${userName}@${NODE_ID}`, `me: ${me.status} ${me.body?.data?.ghii}`);
        const asOperator = await json(`/v1/admin/owners/mrop${stamp}/disable`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
        assert(asOperator.status === 403, `the link's session must be refused on the operator's endpoint, got ${asOperator.status}`);
    });

    // ── A refusal is still a refusal ──

    await test('a spent link carrying a good address is refused on the front page, and opens no session', async () => {
        const link = await askLink(email, '/v1/profile');
        const first = await open(link);
        assert(first.location === `${BASE}/v1/profile`, `first open: ${first.location}`);
        const again = await open(link);
        assert(again.status === 302 && again.location === `${BASE}/?auth_error=INVALID_TOKEN`,
            `expected the front page with INVALID_TOKEN, got ${again.status} ${again.location}`);
        assert(!again.session, 'a refused link must not open a session');
    });

    // 2026-12-01: a mail scanner fetched the link before the person did, got the session, and left
    // the person "this link has already been used". The GET now spends nothing; the press does.
    await test('a fetch of the link (a mail scanner) opens no session and spends nothing; the press then signs in', async () => {
        const link = await askLink(email, '/v1/profile');
        for (let k = 0; k < 2; k++) {
            const scanned = await fetch(link, { redirect: 'manual', headers: asClient() });
            const loc = scanned.headers.get('location') ?? '';
            assert(scanned.status === 302 && loc.startsWith(`${BASE}/?auth_step=login_link#login_link=`) && loc.endsWith(`&back=${encodeURIComponent('/v1/profile')}`),
                `the fetch must hand the link to the dialog: ${scanned.status} ${loc}`);
            assert(!scanned.headers.getSetCookie().some(c => c.startsWith('aimeat_rt=') && !/^aimeat_rt=;/.test(c)), 'a fetch must not open a session');
        }
        const r = await open(link);
        assert(r.status === 302 && r.location === `${BASE}/v1/profile` && r.session, `the press must sign in: ${r.status} ${r.location}`);
    });

    // Security review portion 55: the dialog names the account before the press, and asks the node for
    // it, because the address of the page can be written by anybody.
    await test('the page that asks for the press can ask which account the link signs in to; the link stays unspent', async () => {
        const link = await askLink(email, '/v1/profile');
        const asked = await fetch(link, { redirect: 'manual', headers: { ...asClient(), Accept: 'application/json' } });
        const body = asked.headers.get('content-type')?.includes('json') ? await asked.json() as any : null;
        assert(asked.status === 200 && body?.data?.account === `${userName}@${NODE_ID}`, `the account: ${asked.status} ${JSON.stringify(body)}`);
        const r = await open(link);
        assert(r.status === 302 && r.session, `the press still signs in: ${r.status} ${r.location}`);
        const used = await fetch(link, { redirect: 'manual', headers: { ...asClient(), Accept: 'application/json' } });
        const refused = await used.json() as any;
        assert(used.status === 400 && refused.error?.code === 'INVALID_TOKEN' && !refused.data, `a used link names nobody: ${used.status} ${JSON.stringify(refused)}`);
    });

    await test('a press posted from another site is refused and leaves the link for the person', async () => {
        const link = await askLink(email, '/v1/profile');
        const token = new URL(link).searchParams.get('token') ?? '';
        const forged = await fetch(`${BASE}/v1/ghii/magic-link/open`, {
            method: 'POST', redirect: 'manual',
            headers: { ...asClient(), 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'https://elsewhere.example' },
            body: new URLSearchParams({ token, redirect: '/v1/profile' }).toString(),
        });
        assert(forged.status === 302 && forged.headers.get('location') === `${BASE}/?auth_error=LOGIN_LINK_FAILED`,
            `a foreign press must be refused: ${forged.status} ${forged.headers.get('location')}`);
        assert(!forged.headers.getSetCookie().some(c => c.startsWith('aimeat_rt=') && !/^aimeat_rt=;/.test(c)), 'a foreign press must not open a session');
        const r = await open(link);
        assert(r.status === 302 && r.location === `${BASE}/v1/profile` && r.session, `the link still works for the person: ${r.status} ${r.location}`);
    });

    // ── Two-step sign-in (secaudit 2026-10-09, S1) ──
    //
    // Until 2026-10-09 the link opened a full session on an account with TOTP armed, without the code
    // the password sign-in asks for. Now it leaves a ticket and the code finishes it.

    const totpName = `mrtotp${stamp}`;
    const totpEmail = `${totpName}@aimeat.test`;
    let totpSecret = '';

    await test('setup: a second person verifies the address and arms two-step sign-in', async () => {
        const reg = await json('/v1/ghii/register-web', {
            method: 'POST', body: JSON.stringify({ username: totpName, display_name: 'Totp User', email: totpEmail }),
        });
        assert(reg.status === 201, `register ${reg.status}: ${JSON.stringify(reg.body).slice(0, 300)}`);
        const mail = await smtp!.waitForMail(totpEmail, /\b\d{6}\b/);
        const code = /\b(\d{6})\b/.exec(mail.text)![1];
        const verify = await json('/v1/ghii/verify-email', {
            method: 'POST', body: JSON.stringify({ verification_id: reg.body.data.verification_id, code }),
        });
        assert(verify.status === 200, `verify-email ${verify.status}`);
        totpSecret = await armTotp(await ownerToken(totpName));
    });

    await test('a link for an account with TOTP armed opens no session; it asks for the code', async () => {
        const link = await askLink(totpEmail, '/v1/profile');
        const r = await openSignInLink(link, { headers: asClient() });
        const cookies = r.headers.getSetCookie();
        assert(r.status === 302 && r.headers.get('location') === `${BASE}/?auth_step=second_factor`,
            `expected the front page's code step, got ${r.status} ${r.headers.get('location')}`);
        assert(!cookies.some(c => c.startsWith('aimeat_rt=') && !/^aimeat_rt=;/.test(c)), 'the link alone must not set the refresh cookie');
        const ticket = cookies.find(c => c.startsWith('aimeat_link_2fa='))?.split(';')[0] ?? '';
        assert(ticket.length > 'aimeat_link_2fa='.length, `the link must leave a ticket cookie: ${cookies.join(' | ')}`);

        // Signed out: the refresh endpoint has nothing to refresh, whatever the browser sends.
        const refresh = await json('/v1/auth/refresh', { method: 'POST', headers: { Cookie: ticket, 'X-AIMEAT-Refresh': '1' } });
        assert(refresh.status !== 200, `the session endpoint must stay signed out, got ${refresh.status}`);

        const url = '/v1/ghii/magic-link/second-factor';
        const wrong = await json(url, { method: 'POST', headers: { Cookie: ticket }, body: JSON.stringify({ totp_code: wrongCode(totpSecret) }) });
        assert(wrong.status === 401 && wrong.body.error?.code === 'INVALID_TOTP', `a wrong code: ${wrong.status} ${wrong.body.error?.code}`);

        const res = await fetch(`${BASE}${url}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: ticket, ...asClient() },
            body: JSON.stringify({ totp_code: totpCode(totpSecret) }),
        });
        const body = await res.json() as any;
        assert(res.status === 200, `the right code: ${res.status} ${JSON.stringify(body).slice(0, 300)}`);
        assert(body.data.redirect === `${BASE}/v1/profile`, `the return address comes back from the server: ${body.data.redirect}`);
        assert(res.headers.getSetCookie().some(c => c.startsWith('aimeat_rt=') && !/^aimeat_rt=;/.test(c)), 'the right code sets the refresh cookie');

        const again = await json(url, { method: 'POST', headers: { Cookie: ticket }, body: JSON.stringify({ totp_code: totpCode(totpSecret, 1) }) });
        assert(again.status === 401 && again.body.error?.code === 'SECOND_FACTOR_EXPIRED', `the same ticket twice: ${again.status} ${again.body.error?.code}`);
    });

    // secaudit2026oct22 (web-verify.ts magic-link-verify:no-second-factor): the program endpoint redeems
    // the same link, and on a TOTP account it handed out a lasting agent key without the code. It now
    // asks for the code before the link is spent; an account without TOTP answers as before.
    await test('the program endpoint asks a TOTP account for its code and keeps the link until it gets it', async () => {
        const token = new URL(await askLink(totpEmail)).searchParams.get('token')!;
        const bare = await json(`/v1/ghii/magic-link/verify?token=${token}`, { headers: asClient() });
        assert(bare.status === 401 && bare.body.error?.code === 'TOTP_REQUIRED', `expected 401 TOTP_REQUIRED, got ${bare.status} ${bare.body.error?.code}`);
        assert(!JSON.stringify(bare.body).includes('agent_private_key'), 'no key without the code');
        const withCode = await json(`/v1/ghii/magic-link/verify?token=${token}&totp_code=${totpCode(totpSecret, 1)}`, { headers: asClient() });
        assert(withCode.status === 200 && typeof withCode.body.data?.agent_private_key === 'string',
            `the same link with the code must work: ${withCode.status} ${JSON.stringify(withCode.body?.error)}`);

        const plain = new URL(await askLink(email)).searchParams.get('token')!;
        const noTotp = await json(`/v1/ghii/magic-link/verify?token=${plain}`, { headers: asClient() });
        assert(noTotp.status === 200 && typeof noTotp.body.data?.token === 'string', `an account without TOTP works as before: ${noTotp.status}`);
    });

    // secaudit2026oct22 (web-verify.ts verify-email:no-purpose-binding): POST /v1/ghii/verify-email
    // took any pending row of the verification table, so a sign-in link's token, sent as its own
    // hash and code, minted an agent key past the code step above. It takes the codes it mails
    // (registration and attach-email) and answers a link's row as not found, without spending it.
    await test('verify-email refuses a sign-in link token, and the link still works where it belongs', async () => {
        const token = new URL(await askLink(totpEmail)).searchParams.get('token')!;
        const id = createHash('sha256').update(token).digest('hex');
        const r = await json('/v1/ghii/verify-email', { method: 'POST', body: JSON.stringify({ verification_id: id, code: token }) });
        assert(r.status === 404 && r.body.error?.code === 'NOT_FOUND', `expected 404 NOT_FOUND, got ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
        assert(!JSON.stringify(r.body).includes('agent_private_key'), 'no key from a sign-in link at verify-email');
        // Not spent: the program endpoint still reads the link as live and asks for the code.
        const still = await json(`/v1/ghii/magic-link/verify?token=${token}`, { headers: asClient() });
        assert(still.status === 401 && still.body.error?.code === 'TOTP_REQUIRED', `the refused link stays live: ${still.status} ${still.body.error?.code}`);
    });

    await test('attach-email on an account with TOTP armed asks for the code', async () => {
        // An account below verification level 1 with a password, armed after a password sign-in:
        // the account the attach-email check is for.
        const name = `mrattach${stamp}`;
        const password = 'AttachEmailTotp1234';
        const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: name, password }) });
        if (reg.status === 400 && reg.body.error?.code === 'EMAIL_REQUIRED') { console.log('    (this node requires an email to register; skipped)'); return; }
        assert(reg.status === 201, `register ${reg.status}: ${JSON.stringify(reg.body).slice(0, 300)}`);
        await armTotp(await passwordToken(BASE, name, password));
        const r = await json('/v1/ghii/login/attach-email', {
            method: 'POST', body: JSON.stringify({ username: name, password, email: `${name}@aimeat.test` }),
        });
        assert(r.status === 401 && r.body.error?.code === 'TOTP_REQUIRED', `expected 401 TOTP_REQUIRED, got ${r.status} ${r.body.error?.code}`);
    });

    await stopAll();
    console.log(`\nMagic-link return E2E: ${passed} passed, ${failed} failed (${passed + failed} total)\n`);
    process.exit(failed > 0 ? 1 : 0);
}

run().catch(async err => { console.error('Suite crashed:', err); await stopAll(); process.exit(1); });

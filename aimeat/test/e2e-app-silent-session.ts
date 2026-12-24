/**
 * @file test/e2e-app-silent-session.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app's sign-in and the browser's session on the node (services/owner/session.ts,
 *   keepsSignedInSession; F-231e46f9b2). A sign-in an app composed sets the node's session cookie only
 *   when the browser holds no session the node's own check accepts:
 *   - with A signed in on the node, an app's sign-in as B answers with B's session, sets no cookie,
 *     and A's cookie still signs A in, on the refresh and on the silent bridge; B's session cannot
 *     read A's app record (403);
 *   - with no session, or a cookie the node refuses, the app's sign-in sets the cookie as before, and
 *     the silent bridge reads it;
 *   - a sign-in on the node's own page replaces the session as before;
 *   - a sign-in that arrives as a top-level navigation from another site (an identity provider's
 *     return, a link opened from mail) replaces the session too: the browser sends no SameSite=Strict
 *     refresh cookie on it, so it arrives with no session (the change-prover's question of m13).
 *
 *   A browser sends the app's request with Origin and Sec-Fetch-Site: same-site; X-Forwarded-Proto:
 *   https makes the node answer as behind nginx, with the __Host- cookie (Path=/), which is the one a
 *   browser sends to the sign-in. Self-spawns a node with app origins on, as e2e-app-silent.ts does,
 *   on the run's backend. On the old source the first test failed at "the app's sign-in set the
 *   node's cookie".
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-app-silent-session
 * @version-history
 *   2026-12-24 — An app the operator hid gives another person no new token through the bridge or a
 *     refresh, still signs its owner in, and works again when it is shown (F-aee8b8cc30).
 *   2026-12-21 — The node runs with AIMEAT_APP_ORIGIN_SIGN_IN_REFUSE=false: the refusal is on by
 *     default now, and this suite is about a node that lets an app sign in.
 *   2026-12-15 — A sign-in by a cross-site navigation switches the session, as a browser sends it:
 *     without the Strict refresh cookie (change-prover m13 question; no code change needed).
 *   2026-12-15 — Initial: moved from e2e-app-silent.ts (its Phase 11, written the same day), which
 *     stays under its line baseline, with B's session refused on A's app record.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { approveApp } from './helpers/app-grant.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { suitePort } from './helpers/free-port.js';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { waitForServer } from './helpers/wait-for-server.js';

const PORT = String(suitePort(31300, BASE));
const OWN = `http://localhost:${PORT}`;
const APP_HOST = 'apps.aimeat.test';
const NODE_ID = 'aimeat-local-001-dev';
const DB_PATH = resolve(process.cwd(), 'test/.test-app-silent-session.db');
const TAG = Date.now() % 100000;
const PW = 'SilentPw#2026';

const api = (path: string, opts: RequestInit = {}) => json(`${OWN}${path}`, opts);
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const shownSilent = (s: Record<string, unknown>) => JSON.stringify({ ...s, access_token: !!s.access_token });
const tokenOwner = (t: string) => JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString('utf8')).owner as string;

function cleanupDb(): void {
    for (const f of [DB_PATH, DB_PATH + '-wal', DB_PATH + '-shm']) { try { if (existsSync(f)) unlinkSync(f); } catch { /* not there */ } }
}

async function startServer(): Promise<ChildProcess> {
    cleanupDb();
    const db = await ownNodeDb(PORT, { sqlitePath: DB_PATH });
    const env = {
        ...process.env, ...db.env, AIMEAT_PORT: PORT, AIMEAT_BASE_URL: OWN, AIMEAT_NODE_ID: NODE_ID,
        AIMEAT_APP_HOST: APP_HOST, AIMEAT_APP_ORIGIN_ENABLED: 'true',
        AIMEAT_RL_GLOBAL: '10000', AIMEAT_RL_AUTH: '1000', AIMEAT_DEFAULT_AGENT_SCOPES: '*',
        // This suite signs in more times than the default sign-in limit allows a minute.
        AIMEAT_LOGIN_RATE_LIMIT_MAX: '1000',
        // What an app's sign-in does to the node's session is a question only while the operator lets
        // an app sign in: the refusal is on by default since 2026-12-21, so this node turns it off.
        AIMEAT_APP_ORIGIN_SIGN_IN_REFUSE: 'false',
    };
    const child = spawn('node', [...nodeEntryArgs(), 'start', ...db.args], { env, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
    return waitForServer(child, OWN, { label: 'the silent-session node' });
}

/** The cookie values a response set. */
const setCookies = (res: Response | Headers): string[] => ('headers' in res ? res.headers : res).getSetCookie();

/** The __Host- refresh cookie a sign-in over https set, or null. */
function hostCookie(res: Response): string | null {
    for (const c of setCookies(res)) { const m = /^__Host-aimeat_rt=([^;]*)/.exec(c); if (m && m[1]) return decodeURIComponent(m[1]); }
    return null;
}

async function register(username: string): Promise<string> {
    const reg = await api('/v1/ghii', { method: 'POST', body: JSON.stringify({ username, display_name: username, password: PW }) });
    assert(reg.status === 201, `register ${username}: ${reg.status} ${JSON.stringify(reg.body)}`);
    const login = await api('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username, password: PW }) });
    assert(login.status === 200, `login ${username}: ${login.status}`);
    return login.body.data.token as string;
}

async function publish(token: string, filename: string): Promise<void> {
    const html = '<!DOCTYPE html><html><head></head><body>app</body></html>';
    const r = await api('/v1/apps', { method: 'POST', headers: bearer(token),
        body: JSON.stringify({ filename, content: b64(html), name: filename, description: 'd', category: 'utility' }) });
    assert(r.status === 201, `publish ${filename}: ${r.status} ${JSON.stringify(r.body)}`);
}

async function assignSub(operatorToken: string, sub: string, target: string): Promise<void> {
    const r = await api('/v1/admin/subdomains', { method: 'POST', headers: bearer(operatorToken), body: JSON.stringify({ subdomain: sub, kind: 'app', target }) });
    assert(r.status === 201, `assign ${sub}: ${r.status} ${JSON.stringify(r.body)}`);
}

/** POST /v1/ghii/login over https, from `origin` (null: the node's own page; 'navigate': a top-level
 *  navigation from another site, as an identity provider's return or a link opened from mail arrives)
 *  with `cookie` in the jar. */
async function httpsLogin(username: string, origin: string | null, cookie: string | null) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https' };
    if (origin === 'navigate') { headers['Sec-Fetch-Site'] = 'cross-site'; headers['Sec-Fetch-Mode'] = 'navigate'; }
    else if (origin) { headers.Origin = origin; headers['Sec-Fetch-Site'] = 'same-site'; } else headers['Sec-Fetch-Site'] = 'same-origin';
    if (cookie) headers.Cookie = `__Host-aimeat_rt=${encodeURIComponent(cookie)}`;
    const res = await fetch(`${OWN}/v1/ghii/login`, { method: 'POST', headers, body: JSON.stringify({ username, password: PW }) });
    const body = await res.json() as any;
    return { status: res.status, body, cookie: hostCookie(res), setCookies: setCookies(res) };
}

/** Who the node's refresh says the cookie signs in. */
async function refreshOwner(cookie: string): Promise<string | null> {
    const res = await fetch(`${OWN}/v1/auth/refresh`, { method: 'POST', headers: {
        'X-Forwarded-Proto': 'https', 'X-AIMEAT-Refresh': '1', Cookie: `__Host-aimeat_rt=${encodeURIComponent(cookie)}` } });
    const body = await res.json() as any;
    return res.status === 200 ? tokenOwner(String(body.data.token)) : null;
}

/** Call the silent bridge as the apex bridge page does: the __Host- session cookie and the app's origin. */
async function silent(origin: string, scope: string, cookie: string): Promise<Record<string, any>> {
    const res = await fetch(`${OWN}/v1/auth/app-grant-silent?origin=${encodeURIComponent(origin)}&scope=${encodeURIComponent(scope)}`,
        { headers: { 'Content-Type': 'application/json', Cookie: `__Host-aimeat_rt=${encodeURIComponent(cookie)}` } });
    return (await res.json() as any).data;
}

console.log('\nAn app\'s sign-in leaves the browser\'s session on the node in place (own node with app origins)');
const server = await startServer();
try {
    const a = `silsesa${TAG}`;              // owner A, the operator (the first owner on this node)
    const bn = `silsesb${(TAG + 1) % 100000}`; // owner B
    const aToken = await register(a);
    const bToken = await register(bn);
    await publish(aToken, 'app-a.html');
    await publish(bToken, 'app-b.html');
    await assignSub(aToken, 'aaa', `${a}/app-a.html`);
    await assignSub(aToken, 'bbb', `${bn}/app-b.html`);
    const ORIGIN_A = `https://aaa.${APP_HOST}`;
    const ORIGIN_B = `https://bbb.${APP_HOST}`;

    await test('with A signed in on the node, an app\'s sign-in as B answers with B\'s session and leaves A\'s cookie', async () => {
        const own = await httpsLogin(a, null, null);
        assert(own.status === 200 && !!own.cookie, `A's sign-in on the node: ${own.status} ${JSON.stringify(own.setCookies)}`);
        const fromApp = await httpsLogin(bn, ORIGIN_B, own.cookie);
        assert(fromApp.status === 200 && tokenOwner(fromApp.body.data.token) === bn, `the app gets B's session: ${fromApp.status} ${JSON.stringify(fromApp.body?.error)}`);
        assert(!fromApp.setCookies.some(c => /^(__Host-)?aimeat_rt=[^;]+/.test(c)), `the app's sign-in set the node's cookie: ${JSON.stringify(fromApp.setCookies)}`);
        // Read back: the browser's cookie still signs A in, and the silent bridge still answers for A.
        const bridge = await silent(ORIGIN_A, 'memory:read', own.cookie!);
        assert(bridge.ok === true && !!bridge.access_token && tokenOwner(bridge.access_token) === a, `the bridge after the app's sign-in: ${shownSilent(bridge)}`);
        assert(await refreshOwner(own.cookie!) === a, 'the node\'s session is still A');
        // REFUSAL: the session the app got is B's, and B may not roll A's app back; A's audit shows no rollback.
        const r = await api(`/v1/apps/${a}/app-a.html/rollback`, { method: 'POST', headers: bearer(fromApp.body.data.token),
            body: JSON.stringify({ version: 1, note: 'B tries A\'s app' }) });
        expectRefusal(r, 403);
        const audit = await api(`/v1/apps/${a}/app-a.html/audit`, { headers: bearer(aToken) });
        assert(audit.status === 200 && !JSON.stringify(audit.body?.data ?? {}).includes('B tries'), `A's app audit after the refusal: ${audit.status}`);
    });

    await test('with no session on the node, an app\'s sign-in sets the cookie as before, and the silent bridge reads it', async () => {
        const fromApp = await httpsLogin(a, ORIGIN_A, null);
        assert(fromApp.status === 200 && !!fromApp.cookie, `the app's sign-in sets the cookie: ${fromApp.status} ${JSON.stringify(fromApp.setCookies)}`);
        const bridge = await silent(ORIGIN_A, 'memory:read', fromApp.cookie!);
        assert(bridge.ok === true && !!bridge.access_token && tokenOwner(bridge.access_token) === a, `the bridge: ${shownSilent(bridge)}`);
    });

    await test('a cookie the node\'s check refuses counts as no session: the app\'s sign-in sets the cookie', async () => {
        const fromApp = await httpsLogin(a, ORIGIN_A, 'h1.not-a-session-of-this-node');
        assert(fromApp.status === 200 && !!fromApp.cookie, `the app's sign-in over a dead cookie: ${fromApp.status} ${JSON.stringify(fromApp.setCookies)}`);
        assert(await refreshOwner(fromApp.cookie!) === a, 'the new cookie signs A in');
    });

    await test('a sign-in on the node\'s own page replaces the session as before', async () => {
        const own = await httpsLogin(a, null, null);
        const again = await httpsLogin(bn, null, own.cookie);
        assert(again.status === 200 && !!again.cookie && again.cookie !== own.cookie, `the node's own sign-in sets a new cookie: ${JSON.stringify(again.setCookies)}`);
        assert(await refreshOwner(again.cookie!) === bn, 'the new cookie signs B in');
    });

    await test('a sign-in that arrives as a navigation from another site (an identity provider\'s return) switches the session', async () => {
        // A browser signed in as A sends no SameSite=Strict refresh cookie on a cross-site navigation,
        // so the sign-in it carries arrives with no session and sets the node's cookie for B.
        const own = await httpsLogin(a, null, null);
        assert(own.status === 200 && !!own.cookie, `A's sign-in on the node: ${own.status}`);
        const navigated = await httpsLogin(bn, 'navigate', null);
        assert(navigated.status === 200 && !!navigated.cookie && navigated.cookie !== own.cookie,
            `the navigation's sign-in sets the node's cookie: ${navigated.status} ${JSON.stringify(navigated.setCookies)}`);
        assert(await refreshOwner(navigated.cookie!) === bn, 'the new cookie signs B in');
    });

    await test('an app the operator hid gives another person no new token, keeps its owner, and works again when shown', async () => {
        await approveApp(OWN, { app: `${bn}/app-b.html`, scope: 'memory:read', token: aToken, redirectUri: `${ORIGIN_B}/callback` });
        const sessionA = await httpsLogin(a, null, null);
        const sessionB = await httpsLogin(bn, null, null);
        const before = await silent(ORIGIN_B, 'memory:read', sessionA.cookie!);
        assert(before.ok === true && tokenOwner(before.access_token) === a, `A opens B's app before it is hidden: ${shownSilent(before)}`);

        const moderate = async (hidden: boolean) => {
            const r = await api(`/v1/admin/apps/${bn}/app-b.html/moderate`, { method: 'POST', headers: bearer(aToken), body: JSON.stringify({ hidden, reason: 'silent-session suite' }) });
            assert(r.status === 200, `moderate hidden=${hidden}: ${r.status} ${JSON.stringify(r.body?.error)}`);
        };
        await moderate(true);
        const hidden = await silent(ORIGIN_B, 'memory:read', sessionA.cookie!);
        assert(hidden.ok === false && hidden.error === 'unknown_app' && !hidden.access_token, `the bridge for the hidden app: ${shownSilent(hidden)}`);
        // The bridge rotated the grant's refresh token above, so the one A holds now is the bridge's.
        const refreshBody = JSON.stringify({ grant_type: 'refresh_token', refresh_token: before.refresh_token });
        expectRefusal(await api('/v1/app-grants/token', { method: 'POST', body: refreshBody }), 401);
        const own = await silent(ORIGIN_B, 'memory:read', sessionB.cookie!);
        assert(own.ok === true && tokenOwner(own.access_token) === bn, `the app's owner still opens it: ${shownSilent(own)}`);

        // Shown again: the refusals ended nothing, so the refresh token A holds still renews.
        await moderate(false);
        const renewed = await api('/v1/app-grants/token', { method: 'POST', body: refreshBody });
        assert(renewed.status === 200 && tokenOwner(renewed.body.data.access_token) === a, `A's refresh token after: ${renewed.status} ${JSON.stringify(renewed.body?.error)}`);
        const again = await silent(ORIGIN_B, 'memory:read', sessionA.cookie!);
        assert(again.ok === true && tokenOwner(again.access_token) === a, `the bridge after the app is shown again: ${shownSilent(again)}`);
    });
} finally {
    server.kill('SIGTERM');
    setTimeout(() => { if (!server.killed) server.kill('SIGKILL'); }, 3000);
    await new Promise(r => setTimeout(r, 500));
    cleanupDb();
}

finish();

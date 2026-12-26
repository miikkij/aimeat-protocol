/**
 * @file test/e2e-app-silent-rollback.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The silent app sign-in after a rollback: a rollback through another author's app grant
 *   names that app, as a publish through it does, so the restored version's wider words ask once and
 *   the owner is told; the owner's own rollback to that version stays silent.
 *
 *   A rollback through another author's app grant stamped only the owner, so the restored version's
 *   wider words signed in silently, and an app could make its own bytes read as the owner's by
 *   publishing wide, publishing narrow and rolling back. Self-spawns a node with app origins on, as
 *   e2e-app-silent.ts does, on the run's backend.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-app-silent-rollback
 * @version-history
 *   v1.1.0 — 2026-12-26 — The own app asks once after its owner ended the whole grant (security review portion 81).
 *   v1.0.0 — 2026-11-28 — Initial: the rollback step moved from e2e-app-silent.ts, which stays under
 *     its line baseline, with an app grant's scope refusal on the rollback route (secaudit2026nov26).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { suitePort } from './helpers/free-port.js';
import { mcpPkce } from './helpers/mcp-oauth-pkce.js';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { waitForServer } from './helpers/wait-for-server.js';

const PORT = String(suitePort(30300, BASE));
const OWN = `http://localhost:${PORT}`;
const APP_HOST = 'apps.aimeat.test';
const NODE_ID = 'aimeat-local-001-dev';
const DB_PATH = resolve(process.cwd(), 'test/.test-app-silent-rollback.db');
const TAG = Date.now() % 100000;

const api = (path: string, opts: RequestInit = {}) => json(`${OWN}${path}`, opts);
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const shownSilent = (s: Record<string, unknown>) => JSON.stringify({ ...s, access_token: !!s.access_token });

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
    };
    const child = spawn('node', [...nodeEntryArgs(), 'start', ...db.args], { env, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
    return waitForServer(child, OWN, { label: 'the silent-rollback node' });
}

/** The refresh cookie a sign-in answer set, which the silent bridge reads. */
function refreshCookie(headers: Headers): string | null {
    for (const c of headers.getSetCookie()) { const m = /(?:^|;\s*)aimeat_rt=([^;]*)/.exec(c); if (m) return decodeURIComponent(m[1]); }
    return null;
}

async function register(username: string): Promise<{ rt: string; token: string }> {
    const pw = 'SilentPw#2026';
    const reg = await api('/v1/ghii', { method: 'POST', body: JSON.stringify({ username, display_name: username, password: pw }) });
    assert(reg.status === 201, `register ${username}: ${reg.status} ${JSON.stringify(reg.body)}`);
    const login = await api('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username, password: pw }) });
    const rt = refreshCookie(login.headers);
    assert(login.status === 200 && !!rt, `login ${username}: ${login.status}`);
    return { rt: rt!, token: login.body.data.token };
}

/** Publish an app whose `<meta name="aimeat-scopes">` declares `declaredScopes`. */
async function publish(token: string, filename: string, declaredScopes: string): Promise<void> {
    const html = `<!DOCTYPE html><html><head><meta name="aimeat-scopes" content="${declaredScopes}"></head><body>app</body></html>`;
    const r = await api('/v1/apps', { method: 'POST', headers: bearer(token),
        body: JSON.stringify({ filename, content: b64(html), name: filename, description: 'd', category: 'utility' }) });
    assert(r.status === 201, `publish ${filename}: ${r.status} ${JSON.stringify(r.body)}`);
}

async function assignSub(operatorToken: string, sub: string, target: string): Promise<void> {
    const r = await api('/v1/admin/subdomains', { method: 'POST', headers: bearer(operatorToken), body: JSON.stringify({ subdomain: sub, kind: 'app', target }) });
    assert(r.status === 201, `assign ${sub}: ${r.status} ${JSON.stringify(r.body)}`);
}

/** Call the silent bridge as the apex bridge page does: the session cookie and the app's origin. */
async function silent(origin: string, scope: string, cookie: string): Promise<Record<string, any>> {
    const res = await fetch(`${OWN}/v1/auth/app-grant-silent?origin=${encodeURIComponent(origin)}&scope=${encodeURIComponent(scope)}`,
        { headers: { 'Content-Type': 'application/json', Cookie: `aimeat_rt=${encodeURIComponent(cookie)}` } });
    return (await res.json() as any).data;
}

/** The visible authorize flow (PKCE) for `app`, approved by `token`'s owner, exchanged for the grant token. */
async function grantThroughConsent(app: string, scope: string, redirectUri: string, token: string): Promise<{ access_token: string }> {
    const pkce = mcpPkce(OWN);
    const q = new URLSearchParams({ app, response_type: 'code', scope, redirect_uri: redirectUri, code_challenge: pkce.challenge, code_challenge_method: 'S256' });
    const res = await fetch(`${OWN}/v1/app-grants/authorize?${q}`, { redirect: 'manual' });
    const m = /req=([^&]+)/.exec(res.headers.get('location') ?? '');
    assert(res.status === 302 && !!m, `authorize ${app}: ${res.status}`);
    const con = await api('/v1/app-grants/authorize-consent', { method: 'POST', headers: bearer(token), body: JSON.stringify({ request_id: decodeURIComponent(m![1]) }) });
    assert(con.status === 200, `consent: ${con.status} ${JSON.stringify(con.body)}`);
    const code = new URL(con.body.data.redirect_url).searchParams.get('code') ?? '';
    const tok = await api('/v1/app-grants/token', { method: 'POST', body: JSON.stringify({ grant_type: 'authorization_code', code, code_verifier: pkce.verifier, redirect_uri: redirectUri }) });
    assert(tok.status === 200, `token: ${tok.status} ${JSON.stringify(tok.body)}`);
    return tok.body.data;
}

console.log('\nThe silent app sign-in after a rollback (own node with app origins)');
const server = await startServer();
try {
    const an = `silrba${TAG}`;              // owner A, the operator (the first owner on this node)
    const bn = `silrbb${(TAG + 1) % 100000}`; // owner B, whose app is rolled back
    const tn = `silrbt${(TAG + 2) % 100000}`; // owner T, the author of the tool app B granted
    const A = await register(an);
    const B = await register(bn);
    const T = await register(tn);

    // secaudit2026nov26. A rollback through another author's app grant stamped only the owner, so the
    // restored version's wider words signed in silently, and an app could make its own bytes read as
    // the owner's by publishing wide, publishing narrow and rolling back. The rollback now names the
    // app as a publish through it does. The owner's own rollback, also one back to the version that
    // app put live, is the owner's and stays silent (developer's decision 2026-11-28).
    await test('a rollback through another author\'s app grant asks once for the restored words; the owner\'s own rollback stays silent', async () => {
        await publish(T.token, 'rbtool.html', 'app:write');
        await assignSub(A.token, 'pbrbtool', `${tn}/rbtool.html`);
        const ORIGIN_T = `https://pbrbtool.${APP_HOST}`;
        const tool = await grantThroughConsent(`${tn}/rbtool.html`, 'app:write', `${ORIGIN_T}/callback`, B.token);
        const WIDE = 'memory:read contacts:read';
        await publish(B.token, 'rb.html', WIDE);
        await publish(B.token, 'rb.html', 'memory:read');
        await assignSub(A.token, 'pbrb', `${bn}/rb.html`);
        const ORIGIN_RB = `https://pbrb.${APP_HOST}`;
        const narrow = await silent(ORIGIN_RB, 'memory:read', B.rt);
        assert(narrow.ok === true, `the owner's own narrow version: ${shownSilent(narrow)}`);
        const rollback = (token: string, version: number, note: string) => api(`/v1/apps/${bn}/rb.html/rollback`,
            { method: 'POST', headers: bearer(token), body: JSON.stringify({ version, note }) });

        const byApp = await rollback(tool.access_token, 1, 'rollback through the tool');
        assert(byApp.status === 201, `the app's rollback: ${byApp.status} ${JSON.stringify(byApp.body?.error)}`);
        const s = await silent(ORIGIN_RB, WIDE, B.rt);
        assert(s.ok === false && s.error === 'consent_required' && s.why === 'publisher_version' && s.published_by_app === `${tn}/rbtool.html`,
            `the version the other author's app rolled back signed in silently: ${shownSilent(s)}`);
        const audit = await api(`/v1/apps/${bn}/rb.html/audit`, { headers: bearer(B.token) });
        assert(JSON.stringify(audit.body?.data ?? {}).includes(`"app":"${tn}/rbtool.html"`), `the audit row does not name the app: ${audit.status}`);
        const n = await api('/v1/notifications?limit=50', { headers: bearer(B.token) });
        assert(JSON.stringify(n.body).includes('app_published_by_app') && JSON.stringify(n.body).includes(`${bn}/rb.html`), 'the owner was not told of the rollback');

        // The owner's own rollback back to the version the app put live (version 3) is the owner's.
        await publish(B.token, 'rb.html', 'memory:read');
        const own = await rollback(B.token, 3, 'the owner puts the restored version back');
        assert(own.status === 201, `the owner's rollback: ${own.status} ${JSON.stringify(own.body?.error)}`);
        const silentOwn = await silent(ORIGIN_RB, WIDE, B.rt);
        assert(silentOwn.ok === true, `the owner's own rollback asks: ${shownSilent(silentOwn)}`);
    });

    await test('REFUSAL: the owner\'s own app grant without app:write is 403 SCOPE_DENIED on the rollback route', async () => {
        await publish(B.token, 'rbnarrow.html', 'memory:read');
        await assignSub(A.token, 'pbrbnarrow', `${bn}/rbnarrow.html`);
        const narrow = await silent(`https://pbrbnarrow.${APP_HOST}`, 'memory:read', B.rt);
        assert(narrow.ok === true && typeof narrow.access_token === 'string', `the owner's own app token: ${shownSilent(narrow)}`);
        const r = await api(`/v1/apps/${bn}/rbnarrow.html/rollback`, { method: 'POST', headers: bearer(narrow.access_token), body: JSON.stringify({ version: 1, note: 'no app:write' }) });
        expectRefusal(r, 403, 'SCOPE_DENIED');
    });

    await test('the owner ends the whole grant of the own app: it asks once, the yes signs in, and then it is silent again', async () => {
        const target = `${bn}/ended.html`;
        await publish(B.token, 'ended.html', 'memory:read');
        await assignSub(A.token, 'pbended', target);
        await publish(B.token, 'beside.html', 'memory:read');
        await assignSub(A.token, 'pbbeside', `${bn}/beside.html`);
        const origin = `https://pbended.${APP_HOST}`;
        const first = await silent(origin, 'memory:read', B.rt);
        assert(first.ok === true, `the own app signs in silently: ${shownSilent(first)}`);
        const list = async () => (await api('/v1/app-grants', { headers: bearer(B.token) })).body.data;
        const grantId = (await list()).grants.find((g: any) => g.app === target)?.grant_id;
        const end = await api(`/v1/app-grants/${grantId}`, { method: 'DELETE', headers: bearer(B.token) });
        assert(end.status === 200, `revoke: ${end.status}`);

        const asked = await silent(origin, 'memory:read', B.rt);
        assert(asked.ok === false && asked.error === 'consent_required' && asked.why === 'owner_revoked', `after the end: ${shownSilent(asked)}`);
        assert(asked.reason === undefined, `the app is not reported as updated: ${asked.reason}`);
        const waiting = await list();
        assert(!waiting.grants.some((g: any) => g.app === target), 'the question made no grant');
        assert(waiting.ended_by_owner.some((e: any) => e.app === target), `the list names the end: ${JSON.stringify(waiting.ended_by_owner)}`);
        const beside = await silent(`https://pbbeside.${APP_HOST}`, 'memory:read', B.rt);
        assert(beside.ok === true, `another app of the same owner: ${shownSilent(beside)}`);

        const yes = await grantThroughConsent(target, 'memory:read', `${origin}/callback`, B.token);
        const read = await api('/v1/memory?limit=1', { headers: bearer(yes.access_token) });
        assert(read.status === 200, `the new grant reads: ${read.status}`);
        const again = await silent(origin, 'memory:read', B.rt);
        assert(again.ok === true, `silent again after the yes: ${shownSilent(again)}`);
        assert(!(await list()).ended_by_owner.some((e: any) => e.app === target), 'the list names no end after the yes');
    });
} finally {
    server.kill('SIGTERM');
    setTimeout(() => { if (!server.killed) server.kill('SIGKILL'); }, 3000);
    await new Promise(r => setTimeout(r, 500));
    cleanupDb();
}

finish();

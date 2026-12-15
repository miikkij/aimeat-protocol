/**
 * @file e2e-app-silent.ts
 * @description E2E for the seamless secure app SSO (H-2). Self-spawns a flag-on server and proves
 *   the silent bridge GET /v1/auth/app-grant-silent: the owner's OWN app (bound by its per-app
 *   subdomain origin) gets a scoped grant token from just the session cookie — no separate login —
 *   while another owner's app gets consent_required (no session leak), bad/non-subdomain origins are
 *   rejected, and a missing cookie yields login_required. Also checks the shim is injected into
 *   subdomain-served app HTML and the bridge page is framable only by app origins.
 * @usage cd aimeat && pnpm exec node --import tsx test/e2e-app-silent.ts
 * @version-history
 *   2026-12-15 — Phase 11: an app's sign-in leaves a session the browser holds on the node in place and
 *     answers with its own session; with no session, or one the node refuses, it sets the cookie and
 *     the bridge reads it; the node's own sign-in replaces the session as before (F-231e46f9b2).
 *   2026-12-08 — The erased-author cases choose delete: an app with a grant goes to custody by default.
 *   2026-11-28 — The rollback step below moved to test/e2e-app-silent-rollback.ts, so this suite stays
 *     under its line baseline (secaudit2026nov26).
 *   2026-11-28 — A rollback through another author's app grant asks once for the restored words and the
 *     owner is told; the owner's own rollback to that version stays silent (secaudit2026nov26).
 *   2026-11-15 — Audit L028: the own-origin test asserts A's token names app-a and B's session on the
 *     same origin gets consent_required for app-a; it repeated the test above it.
 *   2026-11-02 — Phase 8: a never-published app's draft signs in from its draft origin (it answered 404
 *     APP_NOT_FOUND), and its own origin and the shared host still answer 404.
 *   2026-10-27 — An access token minted from a consent to an erased author's app stops working once the
 *     name is registered again; the same author's republish keeps it. A version another author's app
 *     published through the owner's grant asks once for its new words and the owner is told; the
 *     owner's own app publishing through its own grant signs in as before (secaudit2026oct26).
 *   2026-10-25 — A consent to an erased author's app does not pass to the next holder of the name (the
 *     silent bridge, the refresh and the grant list); the same author's republish keeps it
 *     (secaudit2026oct22, app-grants:grants-to-erased-authors-apps-rebind-on-name-reuse).
 *   2026-10-25 — Phase 4: a bare app-host redirect is the app's own path-form address, or the host's root in
 *     web_message mode; another app's address and an arbitrary path answer 400 INVALID_REDIRECT_URI. The
 *     test that accepted `/apps/a/callback` now expects 400 (Jouni, 2026-10-25; secaudit2026oct22).
 *   2026-10-16 — The node(s) this suite starts follow the run's backend (test/helpers/own-node-db.ts); they were SQLite on both runs (QA audit P1-02).
 *   v1.0.0 — 2026-06-20 — Initial (H-2 seamless secure app SSO).
 *   v1.1.0 — 2026-07-19 — Phase 4 (scope-upgrade + own-app visible flow, Band Jam findings):
 *     silent re-request with MORE scopes upgrades the own-app grant in place (refresh follows);
 *     refresh_token never expands scopes on its own; the visible authorize flow rejects a
 *     redirect_uri on ANOTHER app's subdomain, exposes app_owner/origin_bound on the pending
 *     request, and the code exchange reports own=true only for the app's own origin-bound owner.
 *   v1.3.0 — 2026-09-13 — invalid_scope names the app and the ungrantable words, is answered before
 *     the session is read, and a plain-object property name (`constructor`) is not a scope word.
 *   v1.4.0 — 2026-09-26 — Phase 5: connections:read-through added by the owner's own hand survives a
 *     silent sign-in and a refresh that follow the app's declaration down, goes when the owner takes
 *     it away on the grants page, and an app that declares the word is sent to the consent window.
 *   v1.5.0 — 2026-09-26 — Phase 6: a page of the node asks by name (`?app=`), as the App Catalog's
 *     preview now does on every node: the owner's own app gets a grant scoped to it, another
 *     person's app nothing, an app origin is refused, and the app's own path is a bound redirect.
 *   v1.7.0 — 2026-10-04 — Phase 6: installing the owner's own package approves its app (Jouni: installing
 *     it is approving it), so the T2 check installs with grant_apps:false, and a second check proves the
 *     default: the app signs in at once, and still not as the owner's own.
 *   v1.6.0 — 2026-10-02 — Phase 6: an app a package installed for the owner asks for consent instead of
 *     approving itself (package sale design, T2).
 *   v1.7.0 — 2026-10-04 — Phase 6: the grant made by name carries the app's own name, not its file name.
 *   v1.9.0 — 2026-10-06 — Phase 9: on an app's own origin GET /v1/apps/... runs that app and no
 *     other. A draft preview through it answers 404, another app and the draft origin are redirected
 *     to the app's own origin. Three of the four failed before the fix (200) (audit of the secaudit
 *     last items, findings 1 and 2).
 *   v1.8.0 — 2026-10-06 — Phase 8: an app's draft runs at `<sub>--draft.<appHost>`. The preview link
 *     names it, the app's own origin redirects a preview there, the owner's silent sign-in there asks
 *     for anything wider than the grant, its authorize request is not bound, and a `--draft` subdomain
 *     cannot be registered (secaudit 2026-10 follow-up, A2).
 *   v1.2.0 — 2026-08-11 — The subdomain-serve check addresses a real Host in the app family
 *     (helpers/host-request.ts). `x-app-origin` on its own stopped being an app origin when
 *     subdomain.ts v1.5.0 began requiring the Host to belong to the family it claims.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { existsSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { hostRequest } from './helpers/host-request.js';
import { waitForServer } from './helpers/wait-for-server.js';

const PORT = process.env.E2E_SILENT_PORT ?? '28264';
const BASE = `http://localhost:${PORT}`;
const APP_HOST = 'apps.aimeat.test';
const NODE_ID = 'aimeat-local-001-dev';
const DB_PATH = resolve(process.cwd(), 'test/.test-app-silent.db');

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }

function setCookieHeaders(res: Response): string[] {
    const h: any = res.headers;
    return typeof h.getSetCookie === 'function' ? h.getSetCookie() : [res.headers.get('set-cookie')].filter(Boolean) as string[];
}
function extractRt(res: Response): string | null {
    for (const c of setCookieHeaders(res)) { const m = /(?:^|;\s*)aimeat_rt=([^;]*)/.exec(c); if (m) return decodeURIComponent(m[1]); }
    return null;
}
async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    return { status: res.status, body, headers: res.headers, rt: extractRt(res) };
}
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

function cleanupDb() { for (const f of [DB_PATH, DB_PATH + '-wal', DB_PATH + '-shm']) { try { if (existsSync(f)) unlinkSync(f); } catch { /* */ } } }

async function startServer(): Promise<ChildProcess> {
    cleanupDb();
    const db = await ownNodeDb(PORT, { sqlitePath: DB_PATH });
    const env = {
        ...process.env, ...db.env, AIMEAT_PORT: PORT, AIMEAT_BASE_URL: BASE, AIMEAT_NODE_ID: NODE_ID,
        AIMEAT_APP_HOST: APP_HOST, AIMEAT_APP_ORIGIN_ENABLED: 'true',
        AIMEAT_RL_GLOBAL: '10000', AIMEAT_RL_AUTH: '1000', AIMEAT_DEFAULT_AGENT_SCOPES: '*',
        // Phase 11 signs in five more times; the runner's own node raises the same limit.
        AIMEAT_LOGIN_RATE_LIMIT_MAX: '1000',
        // A short refresh grace, so a replayed previous token can be tested without a minute's wait.
        AIMEAT_REFRESH_GRACE_MS: '1500',
    };
    const child = spawn('node', [...nodeEntryArgs(), 'start', ...db.args],
        { env, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
    return waitForServer(child, BASE, { label: 'the silent-app node' });
}

async function register(username: string): Promise<{ rt: string; token: string }> {
    const pw = 'SilentPw#2026';
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username, display_name: username, password: pw }) });
    assert(reg.status === 201, `register ${username}: ${reg.status} ${JSON.stringify(reg.body)}`);
    const login = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username, password: pw }) });
    assert(login.status === 200 && !!login.rt, `login ${username}: ${login.status}`);
    return { rt: login.rt!, token: login.body.data.token };
}
async function publish(token: string, filename: string, declaredScopes?: string): Promise<void> {
    // `declaredScopes` writes the app's own `<meta name="aimeat-scopes">`. That tag is what the node
    // reads when it decides whether a live grant still matches the app, so a test about drift needs
    // an app that actually declares something.
    const meta = declaredScopes ? `<meta name="aimeat-scopes" content="${declaredScopes}">` : '';
    const html = `<!DOCTYPE html><html><head>${meta}</head><body>app</body></html>`;
    const r = await json('/v1/apps', { method: 'POST', headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({ filename, content: b64(html), name: filename, description: 'd', category: 'utility' }) });
    assert(r.status === 201, `publish ${filename}: ${r.status} ${JSON.stringify(r.body)}`);
}
async function assignSub(operatorToken: string, sub: string, target: string): Promise<void> {
    const r = await json('/v1/admin/subdomains', { method: 'POST', headers: { Authorization: `Bearer ${operatorToken}` },
        body: JSON.stringify({ subdomain: sub, kind: 'app', target }) });
    assert(r.status === 201, `assign ${sub}: ${r.status} ${JSON.stringify(r.body)}`);
}
/** Call the silent bridge endpoint as the apex bridge would: with the session cookie + app origin. */
async function silent(origin: string, scope: string, cookie: string | null, extraHeaders: Record<string, string> = {}) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', ...extraHeaders };
    if (cookie) headers['Cookie'] = `aimeat_rt=${encodeURIComponent(cookie)}`;
    const res = await fetch(`${BASE}/v1/auth/app-grant-silent?origin=${encodeURIComponent(origin)}&scope=${encodeURIComponent(scope)}`, { headers });
    const body = await res.json() as any;
    return body.data as { ok: boolean; error?: string; access_token?: string; scope?: string; refresh_token?: string; own?: boolean };
}
/** Start the VISIBLE authorize flow (PKCE) and return { status, requestId, body, verifier, redirect }. */
async function authorize(app: string, scope: string, redirectUri: string, extra: Record<string, string> = {}) {
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const q = new URLSearchParams({
        app, response_type: 'code', scope, redirect_uri: redirectUri,
        code_challenge: challenge, code_challenge_method: 'S256', ...extra,
    });
    const res = await fetch(`${BASE}/v1/app-grants/authorize?${q}`, { redirect: 'manual' });
    const loc = res.headers.get('location') ?? '';
    const m = /req=([^&]+)/.exec(loc);
    const body = res.status === 302 ? null : await res.json().catch(() => null) as any;
    return { status: res.status, requestId: m ? decodeURIComponent(m[1]) : null, body, verifier, redirect: redirectUri };
}
/** Approve a pending request as `token`'s owner and exchange the code (PKCE) for the token response. */
async function consentAndExchange(requestId: string, verifier: string, redirectUri: string, token: string) {
    const con = await json('/v1/app-grants/authorize-consent', {
        method: 'POST', headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({ request_id: requestId }),
    });
    assert(con.status === 200, `consent: ${con.status} ${JSON.stringify(con.body)}`);
    const code = new URL(con.body.data.redirect_url).searchParams.get('code') ?? '';
    const tok = await json('/v1/app-grants/token', {
        method: 'POST', body: JSON.stringify({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri }),
    });
    assert(tok.status === 200, `token: ${tok.status} ${JSON.stringify(tok.body)}`);
    return tok.body.data as { access_token: string; scope: string; app?: string; own?: boolean; refresh_token: string };
}

async function main() {
    const server = await startServer();
    try {
        const a = `silenta${Date.now() % 100000}`;   // owner A — also operator (first owner)
        const bn = `silentb${(Date.now() + 1) % 100000}`; // owner B
        console.log('\n=== H-2 Seamless Secure App SSO E2E ===\n');
        console.log('Phase 0: Setup (two owners, two apps, two subdomains)');

        const A = await register(a);
        const B = await register(bn);
        await publish(A.token, 'app-a.html');
        await publish(B.token, 'app-b.html');
        await assignSub(A.token, 'aaa', `${a}/app-a.html`); // A operator assigns both
        await assignSub(A.token, 'bbb', `${bn}/app-b.html`);
        // A third app of B's, used ONLY by the re-consent case below. That case has to leave a live
        // grant behind to have something to widen, and Phase 2 asserts that A holds no grant on B's
        // app at all — so the two cannot share a fixture.
        // …and it DECLARES one permission, which is the fact the drift tests turn on: a grant that
        // carries more than this is a grant the app itself no longer asks for.
        await publish(B.token, 'app-c.html', 'memory:read');
        await assignSub(A.token, 'ccc', `${bn}/app-c.html`);
        const ORIGIN_A = `https://aaa.${APP_HOST}`;
        const ORIGIN_B = `https://bbb.${APP_HOST}`;
        const ORIGIN_C = `https://ccc.${APP_HOST}`;

        console.log('\nPhase 1: Owner gets their OWN app token silently (no separate login)');
        await test('logged-in owner A → own app (aaa) issues a scoped token from the cookie alone', async () => {
            const r = await silent(ORIGIN_A, 'memory:read', A.rt);
            assert(r.ok === true, `expected ok, got ${JSON.stringify(r)}`);
            assert(!!r.access_token, 'access_token present');
            assert(r.scope === 'memory:read', `scope, got ${r.scope}`);
        });
        await test('that app token actually works (reads owner A memory namespace)', async () => {
            const r0 = await silent(ORIGIN_A, 'memory:read', A.rt);
            const v = await json('/v1/memory?limit=1', { headers: { Authorization: `Bearer ${r0.access_token}` } });
            assert(v.status === 200, `memory read with app token should pass, got ${v.status}`);
        });
        await test('app token with storage:write can POST /v1/storage (H-2: app role, not just agent)', async () => {
            const r0 = await silent(ORIGIN_A, 'storage:write', A.rt);
            assert(r0.ok && !!r0.access_token, `expected a storage token, got ${JSON.stringify(r0)}`);
            const up = await json('/v1/storage', {
                method: 'POST', headers: { Authorization: `Bearer ${r0.access_token}` },
                body: JSON.stringify({ key: 'shot.png', mime_type: 'image/png', visibility: 'private', data: b64('PNGBYTES') }),
            });
            assert(up.status === 200 || up.status === 201, `app token storage write should pass, got ${up.status} ${JSON.stringify(up.body)}`);
        });
        await test('app token WITHOUT storage scope is refused at /v1/storage (scope still enforced)', async () => {
            const r0 = await silent(ORIGIN_A, 'memory:read', A.rt); // memory-only token
            const up = await json('/v1/storage', {
                method: 'POST', headers: { Authorization: `Bearer ${r0.access_token}` },
                body: JSON.stringify({ key: 'nope.png', mime_type: 'image/png', visibility: 'private', data: b64('X') }),
            });
            assert(up.status === 403, `memory-only token must be denied storage write, got ${up.status}`);
        });

        /**
         * A grant used to be a SNAPSHOT of what the app declared the day it was made. Every later
         * refresh minted from that stored list without re-reading the app, so an app could narrow
         * its `<meta name="aimeat-scopes">` and keep the wider grant for as long as it kept
         * refreshing. Measured on aimeat.io on 2026-08-18: of 108 live grants, 2 matched the app's
         * current declaration and 106 carried permissions the app no longer asks for.
         *
         * Two directions, two answers, and the difference is the whole point: taking a permission
         * away needs nobody's approval, and gaining one needs the person's.
         */
        console.log('\nPhase 1b: A grant follows the app, and widening asks again');

        await test('a stranger\'s app that asks for LESS has its live grant narrowed, with no prompt', async () => {
            // A approves two permissions for B's app through the visible screen.
            const r0 = await authorize(`${bn}/app-c.html`, 'memory:read memory:write', `${ORIGIN_C}/callback`);
            assert(r0.status === 302 && !!r0.requestId, `authorize: ${r0.status}`);
            const granted = await consentAndExchange(r0.requestId!, r0.verifier, `${ORIGIN_C}/callback`, A.token);
            assert(granted.scope === 'memory:read memory:write', `approved scope, got ${granted.scope}`);

            // The app is updated and now asks for one. No consent screen: nobody has to approve
            // losing a permission, and a prompt here would train people to click through the one
            // that matters.
            const narrow = await silent(ORIGIN_C, 'memory:read', A.rt);
            assert(narrow.ok === true, `narrowing should be silent, got ${JSON.stringify(narrow)}`);
            assert(narrow.scope === 'memory:read', `the grant must follow the app down, got ${narrow.scope}`);

            // …and it is the stored grant that moved, not just this one token.
            const refreshed = await json('/v1/app-grants/token', {
                method: 'POST',
                body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: narrow.refresh_token }),
            });
            assert(refreshed.status === 200, `refresh: ${refreshed.status} ${JSON.stringify(refreshed.body)}`);
            assert(refreshed.body.data.scope === 'memory:read',
                `a refresh must not resurrect the wider grant, got ${refreshed.body.data.scope}`);
        });

        await test('a refresh alone brings a stale grant down to what the app declares', async () => {
            // The case the silent bridge cannot reach: an app that lives on refresh tokens and never
            // does another handshake. Its grant used to keep the old snapshot for as long as it kept
            // refreshing. app-c declares memory:read; this grant is approved for two.
            const r0 = await authorize(`${bn}/app-c.html`, 'memory:read memory:write', `${ORIGIN_C}/callback`);
            assert(r0.status === 302 && !!r0.requestId, `authorize: ${r0.status}`);
            const granted = await consentAndExchange(r0.requestId!, r0.verifier, `${ORIGIN_C}/callback`, A.token);
            assert(granted.scope === 'memory:read memory:write', `approved scope, got ${granted.scope}`);

            const refreshed = await json('/v1/app-grants/token', {
                method: 'POST',
                body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: granted.refresh_token }),
            });
            assert(refreshed.status === 200, `refresh: ${refreshed.status} ${JSON.stringify(refreshed.body)}`);
            assert(refreshed.body.data.scope === 'memory:read',
                `the refresh must follow the app's declaration, got ${refreshed.body.data.scope}`);
        });

        await test('a STRANGER\'s app that asks for MORE is sent back to consent, and the reply says why', async () => {
            // Owner A approves owner B's app once, through the visible screen, for one permission.
            const first = await authorize(`${bn}/app-c.html`, 'memory:read', `${ORIGIN_C}/callback`);
            assert(first.status === 302 && !!first.requestId, `authorize: ${first.status}`);
            await consentAndExchange(first.requestId!, first.verifier, `${ORIGIN_C}/callback`, A.token);

            // The same permission afterwards is silent — the approval is remembered.
            const same = await silent(ORIGIN_C, 'memory:read', A.rt);
            assert(same.ok === true, `a remembered approval must stay silent, got ${JSON.stringify(same)}`);

            // The app is updated and now wants one more. That is the moment the person has to be
            // asked again, and told which permission is the new one.
            const wider = await silent(ORIGIN_C, 'memory:read memory:write', A.rt);
            assert(wider.ok === false, `widening must not be silent, got ${JSON.stringify(wider)}`);
            assert(wider.error === 'consent_required', `expected consent_required, got ${wider.error}`);
            assert((wider as any).reason === 'app_updated', `expected reason app_updated, got ${(wider as any).reason}`);
            assert((wider as any).added === 'memory:write', `the new permission must be named, got ${(wider as any).added}`);

            // Refused means refused: the grant still carries only what was approved.
            const still = await silent(ORIGIN_C, 'memory:read', A.rt);
            assert(still.ok === true && still.scope === 'memory:read',
                `the refused widening must not have been written, got ${JSON.stringify(still)}`);
        });

        console.log('\nPhase 2: Security — no cross-user / cross-app leakage');
        await test('a NON-OPERATOR owner cannot point a subdomain at anybody\'s app', async () => {
            // The premise of everything above: an app origin is bound to the app whose owner controls
            // it. That binding is what the silent grant trusts when it decides whose session may be
            // turned into a scoped token — and both mappings here are assigned with A's token, where
            // A is the first owner on this suite's own fresh database and therefore the auto-promoted
            // operator. So replacing `...operatorOnly` with `requireAuth()` on POST
            // /v1/admin/subdomains leaves the whole suite green while any owner points a subdomain at
            // another owner's app.
            //
            // B is a plain owner. Their own app is not the point — the point is that the mapping is
            // not theirs to make.
            const own = await json('/v1/admin/subdomains', {
                method: 'POST', headers: { Authorization: `Bearer ${B.token}` },
                body: JSON.stringify({ subdomain: 'ccc', kind: 'app', target: `${bn}/app-b.html` }),
            });
            assert(own.status === 403, `a plain owner mapped a subdomain to their own app: ${own.status} ${JSON.stringify(own.body?.error)}`);

            const theirs = await json('/v1/admin/subdomains', {
                method: 'POST', headers: { Authorization: `Bearer ${B.token}` },
                body: JSON.stringify({ subdomain: 'ddd', kind: 'app', target: `${a}/app-a.html` }),
            });
            assert(theirs.status === 403, `a plain owner pointed a subdomain at ANOTHER owner's app: ${theirs.status}`);

            // And nothing was created, so no origin now resolves to a binding nobody approved.
            const ddd = await silent(`https://ddd.${APP_HOST}`, 'memory:read', B.rt);
            assert(ddd.ok === false, `the refused mapping still produced a working origin: ${JSON.stringify(ddd)}`);
        });
        await test('owner A on ANOTHER owner\'s app (bbb) → consent_required (session NOT leaked)', async () => {
            const r = await silent(ORIGIN_B, 'memory:read', A.rt);
            assert(r.ok === false && r.error === 'consent_required', `expected consent_required, got ${JSON.stringify(r)}`);
        });
        await test('an app is bound to its OWN subdomain origin — cannot request another app', async () => {
            // origin aaa resolves to A's app and only A's: A's token names it, and B's session gets
            // the consent screen for that same app, not a token (audit L028; the body used to repeat test above).
            const own = await silent(ORIGIN_A, 'memory:read', A.rt);
            assert(own.ok === true && (own as any).app === `${a}/app-a.html` && own.own === true, `aaa for A: ${JSON.stringify(own)}`);
            const other = await silent(ORIGIN_A, 'memory:read', B.rt) as any;
            assert(other.ok === false && other.error === 'consent_required' && other.app === `${a}/app-a.html` && !other.access_token,
                `aaa for B: ${JSON.stringify(other)}`);
        });
        await test('no session cookie → login_required (cannot authenticate silently)', async () => {
            const r = await silent(ORIGIN_A, 'memory:read', null);
            assert(r.ok === false && r.error === 'login_required', `expected login_required, got ${JSON.stringify(r)}`);
        });
        // Secaudit 2026-10, AUTH-1: the bridge had its own session check, which knew revocation and
        // expiry and nothing else. A previous refresh token replayed after its grace window is theft
        // to the refresh, and approved apps here.
        await test('a refresh token replayed after its grace window → login_required, as the refresh says', async () => {
            const login = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: a, password: 'SilentPw#2026' }) });
            assert(login.status === 200 && !!login.rt, `login: ${login.status}`);
            const rotated = await fetch(`${BASE}/v1/auth/refresh`, { method: 'POST', headers: { Cookie: `aimeat_rt=${encodeURIComponent(login.rt!)}`, 'X-AIMEAT-Refresh': '1' } });
            assert(rotated.status === 200, `refresh: ${rotated.status}`);
            await new Promise(r => setTimeout(r, 1800));
            const r = await silent(ORIGIN_A, 'memory:read', login.rt!);
            assert(r.ok === false && r.error === 'login_required', `a replayed token: ${JSON.stringify(r)}`);
        });
        await test('non-subdomain origin (bare app host) → bad_origin', async () => {
            const r = await silent(`https://${APP_HOST}`, 'memory:read', A.rt);
            assert(r.ok === false && r.error === 'bad_origin', `expected bad_origin, got ${JSON.stringify(r)}`);
        });
        await test('apex origin → bad_origin (the apex itself is never an app origin)', async () => {
            const r = await silent(BASE, 'memory:read', A.rt);
            assert(r.ok === false && r.error === 'bad_origin', `expected bad_origin, got ${JSON.stringify(r)}`);
        });
        await test('ungrantable scope → invalid_scope', async () => {
            const r = await silent(ORIGIN_A, 'operator:all', A.rt);
            assert(r.ok === false && r.error === 'invalid_scope', `expected invalid_scope, got ${JSON.stringify(r)}`);
        });
        // 2026-09-13, appdev pitfall declare-aimeat-scopes-or-get-the-silent-four. The bare
        // invalid_scope left the SDK nothing to say, so Sign In did nothing and said nothing.
        await test('invalid_scope names the app and ONLY the words the node cannot grant', async () => {
            const r = await silent(ORIGIN_A, 'memory:read bogus:word storage:delete', A.rt) as any;
            assert(r.ok === false && r.error === 'invalid_scope', `expected invalid_scope, got ${JSON.stringify(r)}`);
            assert(r.app === `${a}/app-a.html`, `the reply must name the app, got ${JSON.stringify(r.app)}`);
            assert(typeof r.app_name === 'string' && r.app_name.length > 0, `app_name, got ${JSON.stringify(r.app_name)}`);
            const words = String(r.unknown ?? '').split(' ');
            assert(words.includes('bogus:word') && words.includes('storage:delete'), `unknown words, got ${JSON.stringify(r.unknown)}`);
            assert(!words.includes('memory:read'), `a grantable word must not be named, got ${JSON.stringify(r.unknown)}`);
            assert(!r.access_token, 'no token may come with an invalid_scope answer');
        });
        await test('an ungrantable word is answered before the session: no cookie → invalid_scope, not login_required', async () => {
            const r = await silent(ORIGIN_A, 'memory:read bogus:word', null) as any;
            assert(r.ok === false && r.error === 'invalid_scope', `expected invalid_scope, got ${JSON.stringify(r)}`);
            assert(r.app === `${a}/app-a.html` && r.unknown === 'bogus:word', `app and word named, got ${JSON.stringify(r)}`);
        });
        await test('a property name of a plain object is not a scope word → invalid_scope, no token', async () => {
            const r = await silent(ORIGIN_A, 'memory:read constructor', A.rt) as any;
            assert(r.ok === false && r.error === 'invalid_scope' && r.unknown === 'constructor', `expected invalid_scope naming constructor, got ${JSON.stringify(r)}`);
            assert(!r.access_token, 'no token may carry a scope outside the vocabulary');
        });
        await test('unknown subdomain → unknown_app', async () => {
            const r = await silent(`https://nope.${APP_HOST}`, 'memory:read', A.rt);
            assert(r.ok === false && r.error === 'unknown_app', `expected unknown_app, got ${JSON.stringify(r)}`);
        });

        // SECURITY (C-1, 2026-08 audit): the app identity comes from `?origin=`, a value the caller
        // writes, and the endpoint reads the session cookie. App origins are SAME-SITE with the apex,
        // so SameSite=Strict sends the cookie: without a caller check, owner B's app could name an app
        // owner A owns and read back a token minted for A. `Sec-Fetch-Site` separates the apex bridge
        // (same-origin) from an app origin (same-site), and neither header can be set from script.
        await test('an app origin calling the bridge directly → bad_caller, no token (C-1)', async () => {
            const r = await silent(ORIGIN_A, 'memory:read memory:write', A.rt, {
                'Sec-Fetch-Site': 'same-site',
                'Origin': `https://evil.${APP_HOST}`,
            });
            assert(r.ok === false && r.error === 'bad_caller', `expected bad_caller, got ${JSON.stringify(r)}`);
            assert(!r.access_token, 'no token may be issued to a non-apex caller');
        });
        await test('a cross-site page calling the bridge → bad_caller (C-1)', async () => {
            const r = await silent(ORIGIN_A, 'memory:read', A.rt, { 'Sec-Fetch-Site': 'cross-site' });
            assert(r.ok === false && r.error === 'bad_caller', `expected bad_caller, got ${JSON.stringify(r)}`);
        });
        await test('an Origin header that is not the apex → bad_caller (C-1)', async () => {
            const r = await silent(ORIGIN_A, 'memory:read', A.rt, { 'Origin': `https://evil.${APP_HOST}` });
            assert(r.ok === false && r.error === 'bad_caller', `expected bad_caller, got ${JSON.stringify(r)}`);
        });
        await test('the apex bridge page itself still gets its token (C-1 does not break the flow)', async () => {
            const r = await silent(ORIGIN_A, 'memory:read', A.rt, { 'Sec-Fetch-Site': 'same-origin', 'Origin': BASE });
            assert(r.ok === true && !!r.access_token, `apex bridge must still work, got ${JSON.stringify(r)}`);
        });

        console.log('\nPhase 3: Wiring — shim injected, bridge framable only by app origins');
        await test('app HTML on the per-app subdomain is served (the SDK does the SSO itself)', async () => {
            // A real Host in the app family, not just the marker: since subdomain.ts v1.5.0 the
            // marker is only honoured on a Host that belongs to the family it claims.
            const res = await hostRequest(BASE, '/', `aaa.${APP_HOST}:${PORT}`, {
                headers: { 'x-app-origin': '1', 'x-subdomain': 'aaa' },
            });
            assert(res.status === 200, `subdomain serve: ${res.status}`);
        });
        await test('GET /app-silent.html is framable only by *.appHost (frame-ancestors, no X-Frame-Options)', async () => {
            const res = await fetch(`${BASE}/app-silent.html`);
            assert(res.status === 200, `bridge page: ${res.status}`);
            const csp = res.headers.get('content-security-policy') || '';
            assert(/frame-ancestors[^;]*\*\.apps\.aimeat\.test/.test(csp), `frame-ancestors should allow *.appHost, got: ${csp}`);
            assert(!res.headers.get('x-frame-options'), 'X-Frame-Options must be removed so app origins can frame it');
        });
        await test('GET /app-login.js and /app-silent.js serve', async () => {
            const a1 = await fetch(`${BASE}/app-login.js`); assert(a1.status === 200, `app-login.js: ${a1.status}`);
            const a2 = await fetch(`${BASE}/app-silent.js`); assert(a2.status === 200, `app-silent.js: ${a2.status}`);
        });

        console.log('\nPhase 4: Scope upgrades + own-app visible flow (Band Jam findings)');
        await test('own-app silent re-request with MORE scopes upgrades the grant in place', async () => {
            const r1 = await silent(ORIGIN_A, 'memory:read', A.rt);
            assert(r1.ok && r1.scope === 'memory:read', `initial narrow grant, got ${JSON.stringify(r1)}`);
            const r2 = await silent(ORIGIN_A, 'memory:read memory:write ai:use', A.rt);
            assert(r2.ok === true, `upgrade should auto-approve for the own app, got ${JSON.stringify(r2)}`);
            const s2 = (r2.scope || '').split(' ');
            assert(s2.includes('memory:write') && s2.includes('ai:use'), `upgraded scopes, got ${r2.scope}`);
            // The GRANT RECORD (not just the token) carries the new scopes: a refresh follows it.
            const ref = await json('/v1/app-grants/token', {
                method: 'POST', body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: r2.refresh_token }),
            });
            assert(ref.status === 200, `refresh: ${ref.status}`);
            const rs = (ref.body.data.scope || '').split(' ');
            assert(rs.includes('memory:write') && rs.includes('ai:use'), `refresh reflects upgraded grant, got ${ref.body.data.scope}`);
        });
        await test('refresh_token never expands scopes on its own (follows the stored grant only)', async () => {
            const r1 = await silent(ORIGIN_B, 'memory:read', B.rt); // B's own app, narrow grant
            assert(r1.ok && !!r1.refresh_token, `B own-app grant, got ${JSON.stringify(r1)}`);
            const ref = await json('/v1/app-grants/token', {
                method: 'POST', body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: r1.refresh_token }),
            });
            assert(ref.status === 200, `refresh: ${ref.status}`);
            assert(ref.body.data.scope === 'memory:read', `refresh must not widen, got ${ref.body.data.scope}`);
        });
        await test('visible authorize REJECTS a redirect_uri on another app\'s subdomain', async () => {
            const r = await authorize(`${a}/app-a.html`, 'memory:read', `${ORIGIN_B}/callback`);
            assert(r.status === 400, `expected 400, got ${r.status}`);
            assert(r.body?.error?.code === 'INVALID_REDIRECT_URI', `expected INVALID_REDIRECT_URI, got ${JSON.stringify(r.body?.error)}`);
        });
        await test('visible authorize on the app\'s OWN subdomain → request is origin_bound with app_owner', async () => {
            const r = await authorize(`${a}/app-a.html`, 'memory:read', `${ORIGIN_A}/callback`);
            assert(r.status === 302 && !!r.requestId, `authorize: ${r.status}`);
            const det = await json(`/v1/app-grants/request/${r.requestId}`);
            assert(det.status === 200, `request: ${det.status}`);
            assert(det.body.data.app_owner === a, `app_owner, got ${det.body.data.app_owner}`);
            assert(det.body.data.origin_bound === true, `origin_bound, got ${det.body.data.origin_bound}`);
        });
        await test('code exchange reports own=true when the app\'s own owner approves a bound request', async () => {
            const r = await authorize(`${a}/app-a.html`, 'memory:read', `${ORIGIN_A}/callback`);
            assert(r.status === 302 && !!r.requestId, `authorize: ${r.status}`);
            const tok = await consentAndExchange(r.requestId!, r.verifier, r.redirect, A.token);
            assert(tok.own === true, `own should be true, got ${JSON.stringify(tok.own)}`);
            assert(tok.app === `${a}/app-a.html`, `app echoed, got ${tok.app}`);
        });
        await test('code exchange reports own=false when ANOTHER owner approves the same app', async () => {
            const r = await authorize(`${a}/app-a.html`, 'memory:read', `${ORIGIN_A}/callback`);
            assert(r.status === 302 && !!r.requestId, `authorize: ${r.status}`);
            const tok = await consentAndExchange(r.requestId!, r.verifier, `${ORIGIN_A}/callback`, B.token);
            assert(tok.own === false, `own should be false for a non-owner, got ${JSON.stringify(tok.own)}`);
        });
        // A bare app-host redirect in query mode carries the code in the URL to the page it names, and
        // that host forwards /<owner>/<file> to that app's own origin with the query. So it is the
        // requesting app's own path-form address or nothing (secaudit2026oct22; Jouni, 2026-10-25).
        await test('bare app-host redirect naming ANOTHER app\'s path-form address → 400 INVALID_REDIRECT_URI', async () => {
            const r = await authorize(`${a}/app-a.html`, 'memory:read', `https://${APP_HOST}/${bn}/app-b.html`);
            assert(r.status === 400, `expected 400, got ${r.status}`);
            assert(r.body?.error?.code === 'INVALID_REDIRECT_URI', `expected INVALID_REDIRECT_URI, got ${JSON.stringify(r.body?.error)}`);
        });
        // Until 2026-10-25 this asserted that an arbitrary bare-host path was accepted (Jouni, 2026-10-25).
        await test('bare app-host redirect on an arbitrary path → 400 INVALID_REDIRECT_URI', async () => {
            const r = await authorize(`${a}/app-a.html`, 'memory:read', `https://${APP_HOST}/apps/a/callback`);
            assert(r.status === 400, `expected 400, got ${r.status}`);
            assert(r.body?.error?.code === 'INVALID_REDIRECT_URI', `expected INVALID_REDIRECT_URI, got ${JSON.stringify(r.body?.error)}`);
        });
        await test('bare app-host redirect on the app\'s OWN path-form address stays allowed but NOT origin_bound', async () => {
            const own = `https://${APP_HOST}/${a}/app-a.html`;
            const r = await authorize(`${a}/app-a.html`, 'memory:read', own);
            assert(r.status === 302 && !!r.requestId, `authorize: ${r.status} ${JSON.stringify(r.body?.error)}`);
            const det = await json(`/v1/app-grants/request/${r.requestId}`);
            assert(det.body.data.origin_bound === false, `origin_bound must be false, got ${det.body.data.origin_bound}`);
            const tok = await consentAndExchange(r.requestId!, r.verifier, own, A.token);
            assert(tok.own === false, `unbound request never earns own even for the owner, got ${JSON.stringify(tok.own)}`);
        });
        await test('web_message mode with the bare app host\'s root (what the SDK popup sends) stays allowed', async () => {
            const r = await authorize(`${a}/app-a.html`, 'memory:read', `https://${APP_HOST}/`, { response_mode: 'web_message' });
            assert(r.status === 302 && !!r.requestId, `authorize: ${r.status} ${JSON.stringify(r.body?.error)}`);
            const det = await json(`/v1/app-grants/request/${r.requestId}`);
            assert(det.body.data.response_mode === 'web_message' && det.body.data.origin_bound === false, `web_message, unbound: ${JSON.stringify(det.body.data)}`);
        });

        // Reading a connected mailbox took its own word on 2026-09-24, and an app granted before
        // then holds connections:use without it. The owner can add connections:read-through to one
        // such grant by hand. The grant follows the app's declaration down on every sign-in and
        // refresh, so a word the owner added by hand has to be kept there, and go only when the
        // owner takes it away.
        console.log('\nPhase 5: A word the owner adds by hand holds until the owner takes it away');
        const READ_WORD = 'connections:read-through';
        await publish(B.token, 'app-mail.html', 'memory:read connections:use');
        await assignSub(A.token, 'mmm', `${bn}/app-mail.html`);
        await publish(B.token, 'app-mail2.html', `memory:read connections:use ${READ_WORD}`);
        await assignSub(A.token, 'mm2', `${bn}/app-mail2.html`);
        const ORIGIN_M = `https://mmm.${APP_HOST}`;
        const ORIGIN_M2 = `https://mm2.${APP_HOST}`;
        const scopesOf = (s: string | undefined) => String(s ?? '').split(' ').filter(Boolean);
        const refresh = (rt: string | undefined) => json('/v1/app-grants/token', {
            method: 'POST', body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: rt }),
        });
        let mailGrant = '';

        await test('the owner adds connections:read-through by hand, and a silent sign-in and a refresh keep it', async () => {
            const r0 = await authorize(`${bn}/app-mail.html`, 'memory:read connections:use', `${ORIGIN_M}/callback`);
            assert(r0.status === 302 && !!r0.requestId, `authorize: ${r0.status}`);
            const granted = await consentAndExchange(r0.requestId!, r0.verifier, `${ORIGIN_M}/callback`, A.token) as any;
            mailGrant = granted.grant_id;
            assert(!!mailGrant, `grant id from the exchange: ${JSON.stringify(granted)}`);

            const add = await json(`/v1/app-grants/${encodeURIComponent(mailGrant)}/read-through`, { method: 'POST', headers: { Authorization: `Bearer ${A.token}` } });
            assert(add.status === 200 && add.body.data.added === true, `add by hand: ${add.status} ${JSON.stringify(add.body.error ?? add.body.data)}`);

            // The app declares memory:read connections:use and nothing more, so a sign-in that
            // follows the declaration would take the word away again.
            const s = await silent(ORIGIN_M, 'memory:read connections:use', A.rt);
            assert(s.ok === true, `silent sign-in: ${JSON.stringify(s)}`);
            assert(scopesOf(s.scope).includes(READ_WORD), `the silent sign-in dropped the owner's word: ${s.scope}`);
            const ref = await refresh(s.refresh_token);
            assert(ref.status === 200, `refresh: ${ref.status} ${JSON.stringify(ref.body.error)}`);
            assert(scopesOf(ref.body.data.scope).includes(READ_WORD), `the refresh dropped the owner's word: ${ref.body.data.scope}`);
        });

        await test('the owner takes it away on the grants page, and neither a sign-in nor a refresh brings it back', async () => {
            const list = await json('/v1/app-grants', { headers: { Authorization: `Bearer ${A.token}` } });
            const row = (list.body.data.grants as any[]).find(g => g.grant_id === mailGrant);
            assert(row && row.scopes.includes(READ_WORD), `the grant holds the word: ${JSON.stringify(row?.scopes)}`);
            const keep = (row.scopes as string[]).filter(w => w !== READ_WORD);
            const narrow = await json(`/v1/app-grants/${encodeURIComponent(mailGrant)}`, {
                method: 'PATCH', headers: { Authorization: `Bearer ${A.token}` }, body: JSON.stringify({ scopes: keep }),
            });
            assert(narrow.status === 200, `take away: ${narrow.status} ${JSON.stringify(narrow.body.error)}`);
            const s = await silent(ORIGIN_M, 'memory:read connections:use', A.rt);
            assert(s.ok === true && !scopesOf(s.scope).includes(READ_WORD), `the sign-in brought the word back: ${JSON.stringify(s)}`);
            const ref = await refresh(s.refresh_token);
            assert(ref.status === 200 && !scopesOf(ref.body.data.scope).includes(READ_WORD), `the refresh brought the word back: ${ref.body.data?.scope}`);
        });

        await test('an app that declares connections:read-through is sent to the consent window for it, and approving it there works', async () => {
            const r0 = await authorize(`${bn}/app-mail2.html`, 'memory:read connections:use', `${ORIGIN_M2}/callback`);
            assert(r0.status === 302 && !!r0.requestId, `authorize: ${r0.status}`);
            await consentAndExchange(r0.requestId!, r0.verifier, `${ORIGIN_M2}/callback`, A.token);
            const s = await silent(ORIGIN_M2, `memory:read connections:use ${READ_WORD}`, A.rt) as any;
            assert(s.ok === false && s.error === 'consent_required' && s.reason === 'app_updated', `expected consent_required app_updated: ${JSON.stringify(s)}`);
            assert(s.added === READ_WORD, `the word the app asks for is named: ${JSON.stringify(s.added)}`);
            const r1 = await authorize(`${bn}/app-mail2.html`, `memory:read connections:use ${READ_WORD}`, `${ORIGIN_M2}/callback`);
            assert(r1.status === 302 && !!r1.requestId, `the consent window takes the word: ${r1.status} ${JSON.stringify(r1.body)}`);
            const tok = await consentAndExchange(r1.requestId!, r1.verifier, `${ORIGIN_M2}/callback`, A.token);
            assert(scopesOf(tok.scope).includes(READ_WORD), `approved in the consent window: ${tok.scope}`);
        });

        /**
         * The App Catalog previews code nobody has published yet in a frame of its own, on this node
         * too, and asks for the app's own grant by name. Until 2026-09-26 it handed that code the
         * owner's session token instead.
         */
        console.log('\nPhase 6: a page of the node asking by name (the App Catalog\'s preview)');
        const byName = async (app: string, cookie: string, headers: Record<string, string> = { 'Sec-Fetch-Site': 'same-origin' }) => {
            const res = await fetch(`${BASE}/v1/auth/app-grant-silent?app=${encodeURIComponent(app)}&scope=memory:read`,
                { headers: { ...headers, Cookie: `aimeat_rt=${encodeURIComponent(cookie)}` } });
            return ((await res.json()) as any).data as { ok: boolean; error?: string; access_token?: string; own?: boolean; app?: string };
        };
        await test('the owner\'s own app gets its own grant, scoped to that app', async () => {
            const r = await byName(`${a}/app-a.html`, A.rt);
            assert(r.ok === true && r.own === true && r.app === `${a}/app-a.html`, `expected the app's grant, got ${JSON.stringify(r)}`);
            const claims = JSON.parse(Buffer.from(r.access_token!.split('.')[1], 'base64url').toString('utf8'));
            assert(JSON.stringify(claims.roles) === '["app"]', `an app grant, not the session, got ${JSON.stringify(claims.roles)}`);
        });
        await test('the grant made by name carries the app\'s own name, not its file name', async () => {
            const html = '<!DOCTYPE html><html><head></head><body>named</body></html>';
            const pub = await json('/v1/apps', { method: 'POST', headers: { Authorization: `Bearer ${A.token}` },
                body: JSON.stringify({ filename: 'named-app.html', content: b64(html), name: 'Named App', description: 'd', category: 'utility' }) });
            assert(pub.status === 201, `publish: ${pub.status} ${JSON.stringify(pub.body)}`);
            const r = await byName(`${a}/named-app.html`, A.rt);
            assert(r.ok === true && r.own === true, `expected the app's grant, got ${JSON.stringify(r)}`);
            const list = await json('/v1/app-grants', { headers: { Authorization: `Bearer ${A.token}` } });
            const g = (list.body.data.grants as any[]).find(x => x.app === `${a}/named-app.html`);
            assert(g && g.app_name === 'Named App', `app_name, got ${JSON.stringify(g && g.app_name)}`);
        });
        await test('an app a package installed for the owner is not their own: it asks for consent (package sale design, T2)', async () => {
            const pkg = await json('/v1/packages', {
                method: 'POST', headers: { Authorization: `Bearer ${A.token}` },
                body: JSON.stringify({
                    name: 'silentpkg', description: 'A package with an app', category: 'utility', visibility: 'private',
                    components: [{ id: 'pkg-app.html', type: 'app', label: 'Packaged', dependencies: [], content: '<!DOCTYPE html><html><head><title>P</title></head><body><h1>P</h1></body></html>' }],
                }),
            });
            assert(pkg.status === 201, `publish package: ${pkg.status} ${JSON.stringify(pkg.body)}`);
            // grant_apps:false: the owner chose not to approve the apps at install, so the bridge's own
            // rule shows. Left out, the owner's own package approves them (the next test).
            const inst = await json(`/v1/packages/${encodeURIComponent(pkg.body.data.packageGroupId)}/install`, {
                method: 'POST', headers: { Authorization: `Bearer ${A.token}` }, body: JSON.stringify({ label: 'silent', grant_apps: false }),
            });
            assert(inst.status === 201, `install: ${inst.status} ${JSON.stringify(inst.body)}`);
            const filename = (inst.body.data.installedComponents as any[]).find(c => c.type === 'app').registeredAs;
            const r = await byName(`${a}/${filename}`, A.rt);
            assert(r.ok === false && r.error === 'consent_required' && !r.access_token, `expected consent_required, got ${JSON.stringify(r)}`);
        });
        await test('the owner\'s own package installed with no choice approves its app: it signs in at once, not as own', async () => {
            const pkg = await json('/v1/packages', {
                method: 'POST', headers: { Authorization: `Bearer ${A.token}` },
                body: JSON.stringify({
                    name: 'silentpkg2', description: 'A package with an app', category: 'utility', visibility: 'private',
                    components: [{ id: 'pkg-app2.html', type: 'app', label: 'Packaged', dependencies: [], content: '<!DOCTYPE html><html><head><title>P</title></head><body><h1>P</h1></body></html>' }],
                }),
            });
            assert(pkg.status === 201, `publish package: ${pkg.status} ${JSON.stringify(pkg.body)}`);
            const inst = await json(`/v1/packages/${encodeURIComponent(pkg.body.data.packageGroupId)}/install`, {
                method: 'POST', headers: { Authorization: `Bearer ${A.token}` }, body: JSON.stringify({ label: 'silent2' }),
            });
            assert(inst.status === 201, `install: ${inst.status} ${JSON.stringify(inst.body)}`);
            const filename = (inst.body.data.installedComponents as any[]).find(c => c.type === 'app').registeredAs;
            const r = await byName(`${a}/${filename}`, A.rt);
            assert(r.ok === true && !!r.access_token && r.own === false, `expected a grant, not own: ${JSON.stringify({ ...r, access_token: !!r.access_token })}`);
        });
        await test('another person\'s app gets nothing until they agree', async () => {
            const r = await byName(`${bn}/app-b.html`, A.rt);
            assert(r.ok === false && r.error === 'consent_required' && !r.access_token, `expected consent_required, got ${JSON.stringify(r)}`);
        });
        await test('an app origin cannot ask by name (bad_caller)', async () => {
            const r = await byName(`${a}/app-a.html`, A.rt, { 'Sec-Fetch-Site': 'same-site', Origin: ORIGIN_B });
            assert(r.ok === false && r.error === 'bad_caller', `expected bad_caller, got ${JSON.stringify(r)}`);
        });
        await test('the app\'s own path on the node is a redirect bound to that app, and to no other', async () => {
            const own = await authorize(`${a}/app-a.html`, 'memory:read', `${BASE}/v1/apps/${a}/app-a.html`);
            assert(own.status === 302 && !!own.requestId, `authorize own path: ${own.status} ${JSON.stringify(own.body)}`);
            const det = await json(`/v1/app-grants/request/${own.requestId}`);
            assert(det.body.data.origin_bound === true, `bound, got ${det.body.data.origin_bound}`);
            const other = await authorize(`${bn}/app-b.html`, 'memory:read', `${BASE}/v1/apps/${a}/app-a.html`);
            assert(other.status === 400 && other.body?.error?.code === 'INVALID_REDIRECT_URI', `another app's path: ${other.status}`);
        });

        // A draft's code may be somebody else's and the owner has not published it. On the app's own
        // origin it reached the silent sign-in the published app gets, with no page between (secaudit
        // 2026-10 follow-up, A2). It runs at `<sub>--draft.<appHost>` now, and its sign-in asks.
        console.log('\nPhase 8: An app\'s draft runs at a draft origin of its own, and its sign-in asks');
        const ORIGIN_A_DRAFT = `https://aaa--draft.${APP_HOST}`;
        let previewUrl = '';
        await test('the preview link names the draft origin', async () => {
            const html = '<!doctype html><title>draft</title><p>DRAFT-MARKER';
            const save = await json(`/v1/apps/${a}/app-a.html/draft`, {
                method: 'PUT', headers: { Authorization: `Bearer ${A.token}` },
                body: JSON.stringify({ content: Buffer.from(html, 'utf8').toString('base64') }),
            });
            assert(save.status === 200 || save.status === 201, `draft save: ${save.status} ${JSON.stringify(save.body?.error)}`);
            const tok = await json(`/v1/apps/${a}/app-a.html/draft/preview-token`, { method: 'POST', headers: { Authorization: `Bearer ${A.token}` }, body: '{}' });
            assert(tok.status === 200, `preview token: ${tok.status} ${JSON.stringify(tok.body?.error)}`);
            previewUrl = tok.body.data.preview_url as string;
            assert(new URL(previewUrl).hostname === `aaa--draft.${APP_HOST}`, `the preview link is not on the draft origin: ${previewUrl}`);
        });
        await test('a preview on the app\'s own origin moves to the draft origin; the draft origin serves only the draft', async () => {
            const q = new URL(previewUrl).search;
            const onApp = await hostRequest(BASE, `/${q}`, `aaa.${APP_HOST}:${PORT}`, { headers: { 'x-app-origin': '1', 'x-subdomain': 'aaa' } });
            assert(onApp.status === 302, `the app's own origin served the draft: ${onApp.status}`);
            assert(String(onApp.header('location')).includes(`//aaa--draft.${APP_HOST}`), `redirected elsewhere: ${onApp.header('location')}`);
            const draft = await hostRequest(BASE, `/${q}`, `aaa--draft.${APP_HOST}:${PORT}`, { headers: { 'x-app-origin': '1', 'x-subdomain': 'aaa--draft' } });
            assert(draft.status === 200 && draft.body.includes('DRAFT-MARKER'), `the draft origin did not serve the draft: ${draft.status}`);
            const live = await hostRequest(BASE, '/', `aaa--draft.${APP_HOST}:${PORT}`, { headers: { 'x-app-origin': '1', 'x-subdomain': 'aaa--draft' } });
            assert(live.status === 404, `the draft origin served something without a preview token: ${live.status}`);
        });
        await test('the owner\'s silent sign-in at the draft origin keeps what the grant holds and asks for more', async () => {
            // On the app's own origin the owner gets any scope silently (Phase 1). At the draft origin
            // the code is unpublished: the grant the owner holds stays, anything wider asks.
            const held = await silent(ORIGIN_A, 'memory:read', A.rt);
            assert(held.ok === true, `own-app grant: ${JSON.stringify(held)}`);
            const wider = await silent(ORIGIN_A_DRAFT, 'memory:read memory:delete', A.rt);
            assert(wider.ok === false && wider.error === 'consent_required' && !wider.access_token, `the draft got a wider grant silently: ${JSON.stringify({ ...wider, access_token: !!wider.access_token })}`);
            assert(wider.app === `${a}/app-a.html`, `the draft is named as its app: ${wider.app}`);
        });
        await test('another owner at the draft origin gets nothing beyond their grant, and the authorize request is not bound', async () => {
            // B approved app-a for memory:read in Phase 4: that grant holds, a wider one asks.
            const r = await silent(ORIGIN_A_DRAFT, 'memory:read memory:delete', B.rt);
            assert(r.ok === false && r.error === 'consent_required', `expected consent_required, got ${JSON.stringify({ ...r, access_token: !!r.access_token })}`);
            const auth = await authorize(`${a}/app-a.html`, 'memory:read', `${ORIGIN_A_DRAFT}/callback`);
            assert(auth.status === 302 && !!auth.requestId, `authorize from the draft origin: ${auth.status} ${JSON.stringify(auth.body)}`);
            const det = await json(`/v1/app-grants/request/${auth.requestId}`);
            assert(det.body.data.origin_bound === false, `a draft's request is bound, so the owner's consent screen is skipped: ${det.body.data.origin_bound}`);
            const otherApp = await authorize(`${bn}/app-b.html`, 'memory:read', `${ORIGIN_A_DRAFT}/callback`);
            assert(otherApp.status === 400, `another app's flow accepted a draft origin it does not own: ${otherApp.status}`);
        });
        // An app with a draft and no published version runs only at its draft origin. Its sign-in
        // answered 404 APP_NOT_FOUND there, because authorize read the published record alone (Jouni,
        // 2026-11-02, a draft preview on orgnode.example). Red before the fix: the source was broken.
        await test('a never-published app\'s draft signs in from its draft origin, and from nowhere else', async () => {
            const html = '<!doctype html><title>Only a draft</title><p>DRAFT-ONLY';
            const save = await json(`/v1/apps/${a}/draft-only.html/draft`, {
                method: 'PUT', headers: { Authorization: `Bearer ${A.token}` },
                body: JSON.stringify({ content: b64(html), name: 'Only a draft' }),
            });
            assert(save.status === 200, `draft save: ${save.status} ${JSON.stringify(save.body?.error)}`);
            const tok = await json(`/v1/apps/${a}/draft-only.html/draft/preview-token`, { method: 'POST', headers: { Authorization: `Bearer ${A.token}` }, body: '{}' });
            assert(tok.status === 200, `preview token: ${tok.status} ${JSON.stringify(tok.body?.error)}`);
            const draftHost = new URL(tok.body.data.preview_url as string).hostname;
            assert(draftHost.endsWith(`--draft.${APP_HOST}`), `the preview link is not on a draft origin: ${draftHost}`);
            const redirect = `https://${draftHost}/callback`;
            const r = await authorize(`${a}/draft-only.html`, 'memory:read', redirect);
            assert(r.status === 302 && !!r.requestId, `authorize from the draft origin: ${r.status} ${JSON.stringify(r.body)}`);
            const det = await json(`/v1/app-grants/request/${r.requestId}`);
            assert(det.body.data.origin_bound === false, `a draft's request is bound: ${det.body.data.origin_bound}`);
            await consentAndExchange(r.requestId!, r.verifier, redirect, A.token);
            // The app's own origin serves nothing until it is published, and neither does the shared host.
            const own = await authorize(`${a}/draft-only.html`, 'memory:read', `https://${draftHost.replace('--draft.', '.')}/callback`);
            assert(own.status === 404 && own.body?.error?.code === 'APP_NOT_FOUND', `the app's own origin: ${own.status} ${JSON.stringify(own.body)}`);
            const path = await authorize(`${a}/draft-only.html`, 'memory:read', `https://${APP_HOST}/${a}/draft-only.html`);
            assert(path.status === 404 && path.body?.error?.code === 'APP_NOT_FOUND', `the shared host: ${path.status} ${JSON.stringify(path.body)}`);
        });
        // GET /v1/apps/:owner/:filename answers on every host. On an app's own origin it served the
        // draft by its preview token, and any other published app inline, so code that was not the
        // origin's own app ran where that app's silent sign-in answers (audit of the secaudit last
        // items, findings 1 and 2).
        console.log('\nPhase 9: on an app\'s own origin, /v1/apps/... runs that app and no other');
        const onOrigin = (sub: string, path: string) =>
            hostRequest(BASE, path, `${sub}.${APP_HOST}:${PORT}`, { headers: { 'x-app-origin': '1', 'x-subdomain': sub } });
        await test('a draft preview through /v1/apps/... is refused on the app\'s own origin', async () => {
            const tok = new URL(previewUrl).searchParams.get('preview') ?? '';
            const r = await onOrigin('aaa', `/v1/apps/${a}/app-a.html?preview=${encodeURIComponent(tok)}`);
            assert(r.status === 404, `the app's own origin served the draft through /v1/apps: ${r.status}`);
            assert(!r.body.includes('DRAFT-MARKER'), 'the draft bytes were sent');
        });
        await test('another app\'s inline HTML is not served on this app\'s origin, it moves to its own', async () => {
            const r = await onOrigin('aaa', `/v1/apps/${bn}/app-b.html?mode=inline`);
            assert(r.status === 301 || r.status === 302, `app-b ran on app-a's origin: ${r.status}`);
            // app-b's own origin, whichever of its labels appOriginUrl names; never app-a's.
            const host = new URL(String(r.header('location'))).hostname;
            assert(host.endsWith(`.${APP_HOST}`) && !host.startsWith('aaa'), `moved elsewhere: ${r.header('location')}`);
        });
        await test('the draft origin serves no published app through /v1/apps/...', async () => {
            const r = await onOrigin('aaa--draft', `/v1/apps/${a}/app-a.html?mode=inline`);
            assert(r.status === 301 || r.status === 302, `a published app ran on the draft origin: ${r.status}`);
            assert(String(r.header('location')).includes(`//aaa.${APP_HOST}`), `moved elsewhere: ${r.header('location')}`);
        });
        await test('the origin\'s own app is still served inline through /v1/apps/...', async () => {
            const r = await onOrigin('aaa', `/v1/apps/${a}/app-a.html?mode=inline`);
            assert(r.status === 200, `the origin's own app: ${r.status}`);
        });

        // secaudit2026oct22 (app-grants:grants-to-erased-authors-apps-rebind-on-name-reuse). A consent
        // covers the app of the author the person consented to. A republish by the same author keeps
        // it; after the author is erased and another person registers the name and publishes the same
        // file at the same origin, the earlier consent mints nothing for the new code.
        await test('a consent to an erased author\'s app does not pass to the next holder of the name; the same author\'s republish keeps it', async () => {
            const dn = `silentd${(Date.now() + 2) % 100000}`;
            const D1 = await register(dn);
            await publish(D1.token, 'app-d.html', 'memory:read');
            await assignSub(A.token, 'ddd', `${dn}/app-d.html`);
            const ORIGIN_D = `https://ddd.${APP_HOST}`;
            const r0 = await authorize(`${dn}/app-d.html`, 'memory:read', `${ORIGIN_D}/callback`);
            const granted = await consentAndExchange(r0.requestId!, r0.verifier, `${ORIGIN_D}/callback`, B.token);
            await publish(D1.token, 'app-d.html', 'memory:read');
            const kept = await silent(ORIGIN_D, 'memory:read', B.rt);
            assert(kept.ok === true, `the same author's republish dropped the consent: ${JSON.stringify(kept)}`);

            const del = await json(`/v1/owners/${dn}`, { method: 'DELETE', headers: { Authorization: `Bearer ${D1.token}` }, body: JSON.stringify({ apps: { 'app-d.html': 'delete' } }) });
            assert(del.status === 200, `erase the author: ${del.status} ${JSON.stringify(del.body?.error)}`);
            await publish((await register(dn)).token, 'app-d.html', 'memory:read');
            const s = await silent(ORIGIN_D, 'memory:read', B.rt);
            assert(s.ok === false && s.error === 'consent_required', `the new holder's app got a token on the earlier consent: ${JSON.stringify({ ok: s.ok, error: s.error })}`);
            const ref = await json('/v1/app-grants/token', { method: 'POST', body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: granted.refresh_token }) });
            assert(ref.status === 401, `the earlier refresh token minted for the new holder's app: ${ref.status}`);
            const list = await json('/v1/app-grants', { headers: { Authorization: `Bearer ${B.token}` } });
            assert(!(list.body.data.grants as any[]).some(g => g.app === `${dn}/app-d.html`), `the grant to the erased author's app is still listed as live`);
            // A new consent to the new holder's app works.
            const r1 = await authorize(`${dn}/app-d.html`, 'memory:read', `${ORIGIN_D}/callback`);
            await consentAndExchange(r1.requestId!, r1.verifier, `${ORIGIN_D}/callback`, B.token);
            const again = await silent(ORIGIN_D, 'memory:read', B.rt);
            assert(again.ok === true, `a consent to the new holder's app does not sign in: ${JSON.stringify({ ok: again.ok, error: again.error })}`);
        });

        // secaudit2026oct26 (credential-revoked:app-grant-token-ignores-earlier-author). The ACCESS token
        // minted from a consent to an erased author's app kept working until it expired, after the name
        // was registered again and the same file published at the same origin. It now ends with the
        // grant; the same author's republish keeps it working.
        await test('an access token minted for an erased author\'s app stops working once the name is registered again', async () => {
            const en = `silente${(Date.now() + 3) % 100000}`;
            const E1 = await register(en);
            await publish(E1.token, 'app-e.html', 'memory:read');
            await assignSub(A.token, 'eee', `${en}/app-e.html`);
            const ORIGIN_E = `https://eee.${APP_HOST}`;
            const r0 = await authorize(`${en}/app-e.html`, 'memory:read', `${ORIGIN_E}/callback`);
            const granted = await consentAndExchange(r0.requestId!, r0.verifier, `${ORIGIN_E}/callback`, B.token);
            const read = () => json('/v1/memory?limit=1', { headers: { Authorization: `Bearer ${granted.access_token}` } });
            const before = await read();
            assert(before.status === 200, `the app's token reads before anything changed: ${before.status} ${JSON.stringify(before.body?.error)}`);
            await publish(E1.token, 'app-e.html', 'memory:read');
            const kept = await read();
            assert(kept.status === 200, `the same author's republish ended the token: ${kept.status}`);

            const del = await json(`/v1/owners/${en}`, { method: 'DELETE', headers: { Authorization: `Bearer ${E1.token}` }, body: JSON.stringify({ apps: { 'app-e.html': 'delete' } }) });
            assert(del.status === 200, `erase the author: ${del.status} ${JSON.stringify(del.body?.error)}`);
            const E2 = await register(en);
            await publish(E2.token, 'app-e.html', 'memory:read');
            const after = await read();
            assert(after.status === 401, `the earlier access token works for the new holder's app: ${after.status}`);
        });

        // secaudit2026oct26 (own-app-consent:app-grant-publisher-reads-as-owner), the developer's decision
        // of 2026-10-27. A version another author's app published through the owner's grant read as the
        // owner's own, so the owner's own-app silent sign-in gave its new words without asking. The
        // version now names that app, the owner hears of it, and the new words are asked once.
        await test('a version another author\'s app published through the owner\'s grant asks once for its new words, and the owner is told', async () => {
            const tn = `silentt${(Date.now() + 4) % 100000}`;
            const T = await register(tn);
            await publish(T.token, 'tool.html', 'app:write');
            await assignSub(A.token, 'pbtool', `${tn}/tool.html`);
            const ORIGIN_T = `https://pbtool.${APP_HOST}`;
            const r0 = await authorize(`${tn}/tool.html`, 'app:write', `${ORIGIN_T}/callback`);
            const tool = await consentAndExchange(r0.requestId!, r0.verifier, `${ORIGIN_T}/callback`, B.token);
            await publish(tool.access_token, 'made.html', 'memory:read contacts:read');
            await assignSub(A.token, 'pbmade', `${bn}/made.html`);
            const ORIGIN_M = `https://pbmade.${APP_HOST}`;
            const s = await silent(ORIGIN_M, 'memory:read contacts:read', B.rt) as Record<string, any>;
            assert(s.ok === false && s.error === 'consent_required' && s.why === 'publisher_version',
                `the version the other author's app published signed in silently: ${JSON.stringify({ ...s, access_token: !!s.access_token })}`);
            assert(s.published_by_app === `${tn}/tool.html`, `the publishing app is not named: ${JSON.stringify(s.published_by_app)}`);
            const n = await json('/v1/notifications?limit=50', { headers: { Authorization: `Bearer ${B.token}` } });
            assert(JSON.stringify(n.body).includes('app_published_by_app') && JSON.stringify(n.body).includes(`${tn}/tool.html`), 'the owner was not told');
            // The owner's own publish of the same app signs in silently, its new words included.
            await publish(B.token, 'made.html', 'memory:read contacts:read');
            const own = await silent(ORIGIN_M, 'memory:read contacts:read', B.rt);
            assert(own.ok === true, `the owner's own version asks: ${JSON.stringify({ ...own, access_token: !!own.access_token })}`);
        });

        await test('the owner\'s own app publishing through its own grant signs in silently as before', async () => {
            await publish(B.token, 'bself.html', 'app:write');
            await assignSub(A.token, 'pbself', `${bn}/bself.html`);
            const self = await silent(`https://pbself.${APP_HOST}`, 'app:write', B.rt);
            assert(self.ok === true && !!self.access_token, `the owner's own app: ${JSON.stringify({ ...self, access_token: !!self.access_token })}`);
            await publish(self.access_token!, 'bmade.html', 'memory:read storage:read');
            await assignSub(A.token, 'pbownmade', `${bn}/bmade.html`);
            const s = await silent(`https://pbownmade.${APP_HOST}`, 'memory:read storage:read', B.rt);
            assert(s.ok === true, `the version the owner's own app published asks: ${JSON.stringify({ ...s, access_token: !!s.access_token })}`);
        });

        // secaudit2026oct26 (held-app-labels.ts:sweepHeldAppLabels/released-label-reassigned-to-other-owner),
        // the coordinator's decision of 2026-10-27. A label released after its hold can pass to another
        // owner's app, and the visitors' browsers still hold the old app's storage on that origin. The
        // first page load after the label changed owner clears it once; nothing else changes.
        const visitLabel = async (sub: string, cookie?: string) => {
            const r = await hostRequest(BASE, '/', `${sub}.${APP_HOST}:${PORT}`, { headers: {
                'x-app-origin': '1', 'x-subdomain': sub, Accept: 'text/html', ...(cookie ? { Cookie: cookie } : {}) } });
            const set = /aimeat_origin_owner=[^;]*/.exec(r.header('set-cookie') ?? '')?.[0];
            return { status: r.status, clear: r.header('clear-site-data'), cookie: set ?? cookie };
        };
        await test('an origin that keeps its owner keeps its visitors\' storage across visits', async () => {
            await publish(A.token, 'keep-a.html');
            await assignSub(A.token, 'pbkeep', `${a}/keep-a.html`);
            const first = await visitLabel('pbkeep');
            const second = await visitLabel('pbkeep', first.cookie);
            const third = await visitLabel('pbkeep', second.cookie);
            assert(first.status === 200 && second.status === 200 && third.status === 200, `served: ${first.status} ${second.status} ${third.status}`);
            assert(!first.clear && !second.clear && !third.clear, `an unchanged origin cleared its storage: ${first.clear} ${second.clear} ${third.clear}`);
        });

        await test('the first visit after a label passed to another owner\'s app clears the old app\'s storage, once', async () => {
            await publish(A.token, 'lbl-a.html');
            await publish(B.token, 'lbl-b.html');
            await assignSub(A.token, 'pbrecyc', `${a}/lbl-a.html`);
            const before = await visitLabel('pbrecyc');
            assert(before.status === 200 && !before.clear && !!before.cookie, `the first visit marks the origin's owner: ${JSON.stringify(before)}`);
            const del = await json('/v1/admin/subdomains/pbrecyc', { method: 'DELETE', headers: { Authorization: `Bearer ${A.token}` } });
            assert(del.status === 200, `release the label: ${del.status} ${JSON.stringify(del.body?.error)}`);
            await assignSub(A.token, 'pbrecyc', `${bn}/lbl-b.html`);
            const after = await visitLabel('pbrecyc', before.cookie);
            assert(after.status === 200 && /"storage"/.test(after.clear ?? ''), `the old app's storage stays readable to the new owner's app: ${JSON.stringify(after)}`);
            const again = await visitLabel('pbrecyc', after.cookie);
            assert(!again.clear, `cleared again on the next visit: ${again.clear}`);
        });

        await test('a subdomain ending in --draft cannot be registered', async () => {
            const r = await json('/v1/admin/subdomains', { method: 'POST', headers: { Authorization: `Bearer ${A.token}` },
                body: JSON.stringify({ subdomain: 'bbb--draft', kind: 'app', target: `${a}/app-a.html` }) });
            assert(r.status === 400 && r.body?.error?.code === 'RESERVED_SUBDOMAIN', `registered a draft label: ${r.status} ${JSON.stringify(r.body?.error)}`);
        });

        // F-231e46f9b2 (2026-12-15): a sign-in an app composed sets the node's session cookie only when
        // the browser holds no session the node's own check accepts. A browser sends the app's request
        // with Origin and Sec-Fetch-Site: same-site; X-Forwarded-Proto: https makes the node answer as
        // behind nginx, with the __Host- cookie (Path=/), which is the one a browser sends to the sign-in.
        // On the old source the first test failed at "the app's sign-in set the node's cookie".
        console.log('\nPhase 11: An app\'s sign-in leaves the browser\'s session on the node in place');
        const PW = 'SilentPw#2026';
        const hostCookie = (res: Response): string | null => {
            for (const c of setCookieHeaders(res)) { const m = /^__Host-aimeat_rt=([^;]*)/.exec(c); if (m && m[1]) return decodeURIComponent(m[1]); }
            return null;
        };
        /** POST /v1/ghii/login over https, from `origin` (null: the node's own page) with `cookie` in the jar. */
        const httpsLogin = async (username: string, origin: string | null, cookie: string | null) => {
            const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https' };
            if (origin) { headers.Origin = origin; headers['Sec-Fetch-Site'] = 'same-site'; } else headers['Sec-Fetch-Site'] = 'same-origin';
            if (cookie) headers.Cookie = `__Host-aimeat_rt=${encodeURIComponent(cookie)}`;
            const res = await fetch(`${BASE}/v1/ghii/login`, { method: 'POST', headers, body: JSON.stringify({ username, password: PW }) });
            const body = await res.json() as any;
            return { status: res.status, body, cookie: hostCookie(res), setCookies: setCookieHeaders(res) };
        };
        /** Who the node's refresh says the cookie signs in. */
        const refreshOwner = async (cookie: string): Promise<string | null> => {
            const res = await fetch(`${BASE}/v1/auth/refresh`, { method: 'POST', headers: {
                'X-Forwarded-Proto': 'https', 'X-AIMEAT-Refresh': '1', Cookie: `__Host-aimeat_rt=${encodeURIComponent(cookie)}` } });
            const body = await res.json() as any;
            return res.status === 200 ? (JSON.parse(Buffer.from(String(body.data.token).split('.')[1], 'base64url').toString('utf8')).owner as string) : null;
        };
        const tokenOwner = (t: string) => JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString('utf8')).owner as string;

        await test('with A signed in on the node, an app\'s sign-in as B answers with B\'s session and leaves A\'s cookie', async () => {
            const own = await httpsLogin(a, null, null);
            assert(own.status === 200 && !!own.cookie, `A's sign-in on the node: ${own.status} ${JSON.stringify(own.setCookies)}`);
            const fromApp = await httpsLogin(bn, ORIGIN_B, own.cookie);
            assert(fromApp.status === 200 && tokenOwner(fromApp.body.data.token) === bn, `the app gets B's session: ${fromApp.status} ${JSON.stringify(fromApp.body?.error)}`);
            assert(!fromApp.setCookies.some(c => /^(__Host-)?aimeat_rt=[^;]+/.test(c)), `the app's sign-in set the node's cookie: ${JSON.stringify(fromApp.setCookies)}`);
            // Read back: the browser's cookie still signs A in, and the silent bridge still answers for A.
            const bridge = await silent(ORIGIN_A, 'memory:read', null, { Cookie: `__Host-aimeat_rt=${encodeURIComponent(own.cookie!)}` });
            assert(bridge.ok === true && !!bridge.access_token && tokenOwner(bridge.access_token) === a, `the bridge after the app's sign-in: ${JSON.stringify({ ...bridge, access_token: !!bridge.access_token })}`);
            assert(await refreshOwner(own.cookie!) === a, 'the node\'s session is still A');
        });

        await test('with no session on the node, an app\'s sign-in sets the cookie as before, and the silent bridge reads it', async () => {
            const fromApp = await httpsLogin(a, ORIGIN_A, null);
            assert(fromApp.status === 200 && !!fromApp.cookie, `the app's sign-in sets the cookie: ${fromApp.status} ${JSON.stringify(fromApp.setCookies)}`);
            const bridge = await silent(ORIGIN_A, 'memory:read', null, { Cookie: `__Host-aimeat_rt=${encodeURIComponent(fromApp.cookie!)}` });
            assert(bridge.ok === true && !!bridge.access_token && tokenOwner(bridge.access_token) === a, `the bridge: ${JSON.stringify({ ...bridge, access_token: !!bridge.access_token })}`);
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

        console.log('\n─────────────────────────────────────');
        console.log(`Results: ${passed} passed, ${failed} failed, ${passed + failed} total`);
        if (failed === 0) console.log('✅ All tests passed!');
    } finally {
        server.kill('SIGTERM');
        setTimeout(() => { if (!server.killed) server.kill('SIGKILL'); }, 3000);
        await new Promise(r => setTimeout(r, 500));
        cleanupDb();
    }
    process.exit(failed > 0 ? 1 : 0);
}
main();

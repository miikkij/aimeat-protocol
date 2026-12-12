/**
 * @file e2e-app-origin.ts
 * @description E2E for H-2 app-origin isolation (Phases 1–2). Self-spawns a server with the
 *   app origin provisioned (AIMEAT_APP_ORIGIN_ENABLED=true, AIMEAT_APP_HOST=apps.aimeat.test)
 *   — the shared CI runner keeps the flag OFF, so this suite owns its server. Verifies:
 *     - apex inline (runnable) app request 301s to the app origin (path form, or the
 *       assigned per-app subdomain when one exists);
 *     - the raw download form (attachment, not executed) still serves on apex;
 *     - the app origin serves app HTML via the path form (x-app-origin header) and via the
 *       subdomain form (x-app-origin + x-subdomain).
 * @usage cd aimeat && pnpm exec node --import tsx test/e2e-app-origin.ts
 * @version-history
 *   2026-12-12 — An app with no icon image keeps its manifest icons and the node's /favicon.ico; after
 *     an upload the manifest lists the app's picture alone, for any and maskable, at the size read
 *     from its header, and /favicon.ico serves the picture.
 *   2026-11-15 — Audit L024, L025, L026: llms.txt names this app and not its sibling, scopes_supported is exactly the declared set, the gated app's mcp.json is checked on the raw body.
 *   2026-11-10 — An app origin serves /sw-offline.js, the worker of an app that opens with no
 *     connection, beside the unchanged /sw.js; the apex serves none; the library that registers it
 *     is served.
 *   2026-11-06 — Phase 10 switches search on with a text about the app in the same request: search
 *     needs 150 words of the app's own text (TARGET-093, Jouni 2026-11-06).
 *   2026-11-06 — The discovery block is one statement and four links (TARGET-092): the owner and the app
 *     id with its extension are asserted in the block's webmcp and skills addresses, not in text lines.
 *   2026-10-25 — Phases 13 and 14 address `<label>.localhost` with a real Host (onApexSub): X-Subdomain
 *     counts only when it equals the Host's label (secaudit2026oct22, subdomain-label-from-client-headers).
 *   2026-10-25 — Phase 2 (secaudit2026oct22): a runnable /v1/apps request on the bare app host 301s to
 *     the app's own origin instead of running on the shared host.
 *   2026-10-25 — Phase 14 (secaudit2026oct22): a publisher's auto-assigned label with an ordinary name
 *     serves at its app origin, and <label>.<apex> and <label>--draft.<apex> answer 302 there; the
 *     operator's own mapping still serves on the apex, and the operator decides a label's origin.
 *   2026-10-24 — Phase 13 (secaudit2026oct22): a publisher's login.html gets a per-app label other
 *     than `login` and login.<apex> does not serve it; the operator cannot map a node label to an
 *     app, a redirect there still works, and an ordinary operator site on the apex still serves.
 *   2026-10-19 — Phases 1 and 7: the apex inline redirect, open and gated, keeps the app's own query
 *     parameters and drops mode, code, access, unlock, frame and preview; the gated one carries exactly
 *     one grant, the fresh one (wish-the-apex-app-redirect-keeps-the-query-string).
 *   2026-10-18 — Phase 7: the origin answers the first request with a grant by a 302 to the address
 *     without it and sets the grant cookie; the app serves on the cookie. The access-code round trip
 *     ends on `/?unlock=1`, and its grant carries no viewer (plan doc-mvcn6c7e4e5q, V2).
 *   2026-10-17 — Phase 12: an operator-hidden app answers 404 on its subdomain, the path form and
 *     the markdown face, and its documents no longer describe it (plan doc-mvcn6c7e4e5q, V0.2). It
 *     failed before the fix: the subdomain served the hidden app with 200.
 *   2026-10-16 — The node(s) this suite starts follow the run's backend (test/helpers/own-node-db.ts); they were SQLite on both runs (QA audit P1-02).
 *   v1.8.0 — 2026-09-24 — Phase 5: a builder holding a development right, drafter or full, cannot
 *     mint a frame grant (A6-6). The owner's own session still can.
 *   v1.7.0 — 2026-09-18 — Phase 11: a page whose owner opted it in is counted when it is fetched on
 *     its own origin. The page-view counter was wired to the apex route alone, and with the app
 *     origin on the apex only redirects, so an opted-in page counted nothing where people land.
 *   v1.6.0 — 2026-09-13 — The tagless case no longer asserts the author's bytes START the served
 *     document: the app-ref block now leads a document with no head, so the app's first script can
 *     read it. The discovery case also parses that block as served and finds it in the head.
 *   v1.5.0 — 2026-08-15 — Phase 7 gains the way BACK to the code field: a browser meeting the
 *     code-gated app on its own origin with no usable grant is bounced to the apex unlock page and
 *     the round trip completes, while ?unlock=1 without a grant, and any non-browser Accept, keep
 *     the uniform 404. The app origin is the address people actually hold, and until now it
 *     answered them with NOT_FOUND JSON and no field to type into.
 *   v1.4.0 — 2026-08-11 — Phase 7 (audit H-19): a code-gated app is redirected like every other app,
 *     the apex hands out a one-app grant only once the code matches, and the app origin serves
 *     against that grant and nothing else — cross-app and cross-owner grants refused, and the app's
 *     unauthenticated discovery documents stay closed.
 *   v1.3.0 — 2026-08-11 — Phases 8–9: a forged origin marker. Every app-origin request now carries a
 *     real Host in the app family (helpers/host-request.ts), because the marker alone stopped being
 *     believed; two new tests send the marker from the apex Host and expect the apex answer. The
 *     apex-only guards on the node's discovery documents and robots.txt moved here from
 *     e2e-agent-readiness.ts, which runs on a server with no app host at all.
 *   v1.2.0 — 2026-07-30 — Phase 4: the app-origin CSP permits WebAssembly compilation
 *     ('wasm-unsafe-eval'), still refuses eval(), and COEP stays off (no cross-origin isolation).
 *   v1.1.0 — 2026-07-28 — Phase 6: the app origin answers as itself — RFC 9728 protected-resource
 *     metadata naming this origin + the app's declared scopes, the 401 discovery hint, the injected
 *     self-activating WebMCP bridge (and its opt-out), and a WebMCP listing that describes an app
 *     with no tool manifest instead of 404ing.
 *   v1.0.0 — 2026-06-20 — Initial (H-2 app-origin isolation, Phases 1–2).
 */
import { nodeEntryArgs } from './helpers/node-entry.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { deflateSync, crc32 as zlibCrc32 } from 'node:zlib';
import { hostRequest, type HostResponse } from './helpers/host-request.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { registerOwner } from './helpers/owner-login.js';

const PORT = process.env.E2E_APP_ORIGIN_PORT ?? '28262';
const BASE = `http://localhost:${PORT}`;
const APP_HOST = 'apps.aimeat.test';
const NODE_ID = 'aimeat-local-001-dev';
const DB_PATH = resolve(process.cwd(), 'test/.test-app-origin.db');

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }

async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    return { status: res.status, body, headers: res.headers };
}
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

/** A valid PNG of one colour, `size` pixels square: signature, IHDR, one IDAT, IEND. */
function solidPng(size: number): Buffer {
    const chunk = (type: string, data: Buffer): Buffer => {
        const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
        const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
        const crc = Buffer.alloc(4); crc.writeUInt32BE(zlibCrc32(body));
        return Buffer.concat([len, body, crc]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
    ihdr[8] = 8; ihdr[9] = 2; // 8 bits per channel, RGB
    const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(size * 3, 0xe8)]);
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', ihdr),
        chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: size }, () => row)))),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}
const ICON_PNG = solidPng(192);

/**
 * A GET the way an app origin actually receives it: a real Host in the app family, plus the family
 * marker nginx stamps. Both halves are load-bearing. `fetch` refuses to set Host, so nothing in it
 * can express this shape — and since subdomain.ts v1.5.0 the marker is only believed on a Host in
 * that family, so a fetch with the header alone is no longer an app origin at all.
 *
 * `sub` names the per-app subdomain, or null for the bare app host (the path form).
 * `label: 'header'` also sends `x-subdomain`, which most nginx locations do; `label: 'host'` leaves
 * it out, which is what `/.well-known/*` does, so the server has to read the label off the Host.
 */
function onAppOrigin(
    path: string,
    sub: string | null,
    label: 'header' | 'host' = 'header',
    extra: Record<string, string> = {},
): Promise<HostResponse> {
    const host = sub ? `${sub}.${APP_HOST}:${PORT}` : `${APP_HOST}:${PORT}`;
    const headers: Record<string, string> = { 'x-app-origin': '1', ...extra };
    if (sub && label === 'header') headers['x-subdomain'] = sub;
    return hostRequest(BASE, path, host, { headers });
}

/**
 * A GET on an operator subdomain of the apex, `<label>.localhost`, the way nginx delivers it: that
 * Host plus `x-subdomain` naming the same label. Since 2026-10-25 the node honours `x-subdomain` only
 * when it equals the Host's label (middleware/subdomain.ts; secaudit2026oct22), so a fetch from
 * `localhost` with the header alone is the apex.
 */
async function onApexSub(path: string, label: string) {
    const res = await hostRequest(BASE, path, `${label}.${new URL(BASE).hostname}:${PORT}`, { headers: { 'x-subdomain': label } });
    return { status: res.status, body: { _raw: res.body }, headers: { get: (name: string) => res.header(name) } };
}

/** The `name=value` of the grant cookie a response set, or '' when it set none. */
function grantCookie(res: HostResponse): string {
    for (let i = 0; i < res.rawHeaders.length; i += 2) {
        if (res.rawHeaders[i].toLowerCase() === 'set-cookie' && res.rawHeaders[i + 1].startsWith('aimeat_app_access=')) return res.rawHeaders[i + 1].split(';')[0];
    }
    return '';
}

function cleanupDb() {
    for (const f of [DB_PATH, DB_PATH + '-wal', DB_PATH + '-shm']) {
        try { if (existsSync(f)) unlinkSync(f); } catch { /* ignore */ }
    }
}

async function startServer(): Promise<ChildProcess> {
    cleanupDb();
    const db = await ownNodeDb(PORT, { sqlitePath: DB_PATH });
    const env = {
        ...process.env,
        ...db.env,
        AIMEAT_PORT: PORT,
        AIMEAT_BASE_URL: BASE,
        AIMEAT_NODE_ID: NODE_ID,
        AIMEAT_APP_HOST: APP_HOST,
        AIMEAT_APP_ORIGIN_ENABLED: 'true',
        AIMEAT_RL_GLOBAL: '10000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_WORK: '1000',
        // Phase 4 publishes 100 apps on purpose; the catalogue limiter must not be the thing
        // that stops it, or the scale assertion silently measures a smaller number.
        AIMEAT_RL_MEMORY: '1000', AIMEAT_RL_BOARDS: '1000', AIMEAT_RL_CATALOGUE: '10000',
        // The per-owner app quota defaults to 50, and production is already past that (76), so a
        // scale test capped at 50 would measure less than reality. 200 keeps the headroom honest.
        AIMEAT_MAX_APPS_PER_AGENT: '200',
        AIMEAT_DEFAULT_AGENT_SCOPES: '*',
    };
    const child = spawn('node', [...nodeEntryArgs(), 'start', ...db.args],
        { env, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
    return waitForServer(child, BASE, { label: 'the app-origin node' });
}

async function main() {
    const server = await startServer();
    try {
        const owner = `apporigin${Date.now() % 100000}`;
        const filename = 'origin-demo.html';
        const HTML = '<!DOCTYPE html><html><head><meta name="aimeat-scopes" content="memory:read ai:use"></head>'
            + '<body><h1>app origin demo</h1></body></html>';
        let token = '';

        console.log('\n=== H-2 App Origin Isolation E2E (Phases 1–2) ===\n');
        console.log('Phase 0: Setup (server flag ON, app host ' + APP_HOST + ')');

        await test('register owner', async () => {
            token = (await registerOwner(BASE, owner)).token;
        });

        await test('publish an app', async () => {
            const { status, body } = await json('/v1/apps', {
                method: 'POST', headers: { Authorization: `Bearer ${token}` },
                body: JSON.stringify({ filename, content: b64(HTML), name: 'Origin Demo', description: 'd', category: 'utility', tags: ['demo'] }),
            });
            assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
        });

        // The app auto-gets a per-app subdomain derived from its filename ("origin-demo.html").
        const SUB = 'origin-demo';
        const sibFile = 'origin-sibling.html';
        const SUB2 = 'origin-sibling';

        await test('publish a second app for the same owner (the framer in Phase 5)', async () => {
            const r = await json('/v1/apps', {
                method: 'POST', headers: { Authorization: `Bearer ${token}` },
                body: JSON.stringify({ filename: sibFile, content: b64(HTML), name: 'Sibling', description: 'd', category: 'utility', tags: [] }),
            });
            assert(r.status === 201, `sibling publish: ${r.status}`);
            await fetch(`${BASE}/v1/apps/${owner}/${sibFile}?mode=inline`, { redirect: 'manual' });
        });

        console.log('\nPhase 1: apex inline → 301 to the AUTO-ASSIGNED per-app subdomain (no manual step)');
        await test('apex GET ?mode=inline 301s to <auto-sub>.appHost', async () => {
            const res = await fetch(`${BASE}/v1/apps/${owner}/${filename}?mode=inline`, { redirect: 'manual' });
            assert(res.status === 301, `expected 301, got ${res.status}`);
            assert((res.headers.get('location') ?? '') === `http://${SUB}.${APP_HOST}:${PORT}/`, `unexpected Location: ${res.headers.get('location')}`);
        });

        await test('the apex redirect keeps the app\'s own query and drops mode and the apex\'s credentials', async () => {
            // `preview` is not in the list: a request carrying it takes the draft-preview branch above the redirect.
            const q = 'mode=inline&level=3&utm_source=news&name=J%C3%A4rvi+x&code=k1&access=stale&frame=f&unlock=1';
            const res = await fetch(`${BASE}/v1/apps/${owner}/${filename}?${q}`, { redirect: 'manual' });
            assert(res.status === 301, `expected 301, got ${res.status}`);
            const loc = res.headers.get('location') ?? '';
            assert(loc === `http://${SUB}.${APP_HOST}:${PORT}/?level=3&utm_source=news&name=J%C3%A4rvi+x`, `unexpected Location: ${loc}`);
        });

        await test('apex raw download (no mode) still serves on apex (attachment, not executed)', async () => {
            const res = await fetch(`${BASE}/v1/apps/${owner}/${filename}`, { redirect: 'manual' });
            assert(res.status === 200, `expected 200, got ${res.status}`);
            assert((res.headers.get('content-disposition') ?? '').includes('attachment'), 'download should be an attachment');
            assert((await res.text()) === HTML, 'download body matches');
        });

        console.log('\nPhase 2: bare-host path form auto-redirects to the per-app subdomain');
        await test('app-origin path form (bare app host) 302-redirects to the auto-assigned subdomain', async () => {
            const res = await onAppOrigin(`/${owner}/${filename}`, null);
            assert(res.status === 302, `expected 302, got ${res.status}`);
            assert((res.header('location') ?? '') === `http://${SUB}.${APP_HOST}:${PORT}/`, `unexpected Location: ${res.header('location')}`);
        });

        // The bare app host is shared by every label-less app, whose restricted grants it separates by
        // cookie path only, so no app runs there through the /v1/apps route (secaudit2026oct22).
        await test('a runnable /v1/apps request on the bare app host moves to the app\'s own origin', async () => {
            const res = await onAppOrigin(`/v1/apps/${owner}/${filename}?mode=inline`, null);
            assert(res.status === 301, `expected 301, got ${res.status}${res.body.includes('app origin demo') ? ' with the app HTML on the shared host' : ''}`);
            assert((res.header('location') ?? '') === `http://${SUB}.${APP_HOST}:${PORT}/`, `unexpected Location: ${res.header('location')}`);
        });

        // The node's content pages had one copy per app host, each 200 with a canonical link to the
        // apex: `turbo.apps.aimeat.io/v1/glossary`, and the bare `apps.aimeat.io/` as the whole front
        // page. Bing's guidelines ask for a redirect rather than a canonical tag (2026-10-01).
        await test('the node\'s content pages on an app host answer 301 to the apex, the app itself stays', async () => {
            for (const [path, sub] of [['/v1/glossary', SUB], ['/v1/how-it-works?x=1', SUB], ['/v1/glossary', null], ['/', null]] as const) {
                const r = await onAppOrigin(path, sub);
                assert(r.status === 301, `${sub ?? 'bare'} ${path} → ${r.status}, expected 301`);
                assert(r.header('location') === `${BASE}${path}`, `${sub ?? 'bare'} ${path} → Location ${r.header('location')}`);
            }
            const own = await onAppOrigin('/', SUB);
            assert(own.status === 200 && own.body.includes('app origin demo'), `the app's own page → ${own.status}`);
            const md = await onAppOrigin('/v1/glossary.md', SUB);
            assert(md.status !== 301, 'the markdown mirror was redirected; only the HTML pages move');
        });

        await test('app-origin path form ignores non-.html paths (API still reachable)', async () => {
            // /v1/spec on the app host must NOT be swallowed by the path-form app route.
            const res = await onAppOrigin('/v1/spec', null);
            assert(res.status === 200, `/v1/spec on app host should still 200, got ${res.status}`);
        });

        console.log('\nPhase 3: the per-app subdomain serves the app HTML with the SSO shim');
        await test('the per-app subdomain serves the app HTML at /', async () => {
            const res = await onAppOrigin('/', SUB);
            assert(res.status === 200, `expected 200, got ${res.status}`);
            assert(res.body.includes('app origin demo'), 'subdomain-served body contains the app content');
        });

        // ── The agent arriving with nothing but the URL ─────────────────────────────────────
        // A published app is a single-file SPA: its body is empty until JavaScript runs, so a
        // fetching agent that does not execute scripts sees the meta tags and stops. Measured on a
        // live app, one concluded there was nothing agent-facing and downloaded 184 kB of source to
        // work out what the app does — while the MCP card, the WebMCP listing and a priced tool
        // manifest all existed. These two assertions are that agent's whole journey.

        await test('the served app names its own owner and app id, without running any script', async () => {
            const res = await onAppOrigin('/', SUB);
            assert(res.status === 200, `expected 200, got ${res.status}`);
            const body = res.body;
            assert(body.includes('<noscript id="aimeat-agent-discovery">'), 'a script-free discovery block is present');
            // Since TARGET-092 (2026-11-06) the block is one statement and four links; the owner and the
            // app id with its extension are in the links' addresses and in #aimeat-app-ref below.
            assert(body.includes(`/v1/apps/${owner}/${filename}/webmcp"`), `the block links the callable-tool listing of ${owner}/${filename}, the app id with its extension`);
            assert(body.includes(`/v1/apps/${owner}/${filename}/skills"`), 'and the skills bound to it');
            assert(body.includes('rel="mcp-server"'), 'and links the MCP server card for a raw-HTML reader');
            // The identity block parses as served (JSON escapes, not HTML entities) and sits in the head,
            // so AIMEAT.atelier.appRef() works from the app's first line.
            const refBlock = /<script type="application\/json" id="aimeat-app-ref">([^<]*)<\/script>/.exec(body);
            assert(refBlock !== null && JSON.parse(refBlock[1]).app_id === filename, 'the app-ref block parses as served and names the app');
            assert(body.indexOf('id="aimeat-app-ref"') < body.indexOf('</head>'), 'the app-ref block is in the head');
        });

        // An app is under no obligation to close a tag, and three published on aimeat.io do not:
        // noste, taivas and laake open with a comment or a `<meta charset>` and stop. The marks
        // pass used to sniff for `</body>` or `</html>` to decide whether it could touch the
        // payload at all, so all three were served on their own origins with no badge, no
        // AI-disclosure mark and no discovery block. Measured 2026-09-11: 235 kB of application
        // offering eleven characters of text to a crawler that had already indexed the origin.
        await test('an app that closes no tag is still marked on its own origin', async () => {
            const taglessFile = 'origin-tagless.html';
            const taglessHtml = '<meta charset="utf-8"><title>Tagless</title><div id="app"></div>'
                + '<script>document.getElementById("app").textContent = "drawn by script"</script>';
            const pub = await json('/v1/apps', {
                method: 'POST', headers: { Authorization: `Bearer ${token}` },
                body: JSON.stringify({
                    filename: taglessFile, content: b64(taglessHtml), name: 'Tagless',
                    description: 'A single-file app with no closing tag, which is legal HTML.',
                    category: 'utility', tags: [],
                }),
            });
            assert(pub.status === 201, `publish status ${pub.status}`);

            const res = await onAppOrigin('/', 'origin-tagless');
            assert(res.status === 200, `expected 200, got ${res.status}`);
            assert(res.body.includes('<noscript id="aimeat-agent-discovery">'), 'no discovery block');
            assert(res.body.includes(`/${taglessFile}/webmcp"`), 'the discovery block does not name the app');
            assert(res.body.includes('aimeat-app-badge'), 'no attribution badge');
            // The app's identity block now leads a document with no head, because the front is the one
            // place guaranteed to be ahead of the app's first script (appref-block-is-injected-after-your-
            // script, 2026-09-13). The author's bytes are still intact; they no longer start the file.
            assert(res.body.includes(taglessHtml), 'the author\'s own bytes were altered');
            const refAt = res.body.indexOf('<script type="application/json" id="aimeat-app-ref">');
            assert(refAt >= 0 && refAt < res.body.indexOf('<script>document.getElementById'),
                `the app-ref block must come before the app's own script, found at ${refAt}`);
        });

        await test('llms.txt on an app origin is THAT app, not the node builder guide', async () => {
            const res = await onAppOrigin('/llms.txt', SUB);
            assert(res.status === 200, `expected 200, got ${res.status}`);
            const body = res.body;
            // The node-wide guide is app-BUILDING instructions; serving it here sent an agent that
            // habitually tries /llms.txt to the wrong manual, which is worse than a 404.
            assert(!body.includes('{{LIBRARY_PACKS_TABLE}}') && !/Client SDK Libraries/i.test(body),
                'it is not the node-wide builder guide');
            // Named by its filename, and the owner's other app is not: one per-owner document fails here.
            assert(body.includes(filename), `it names the app: ${body.slice(0, 160)}`);
            assert(!body.includes(sibFile), `it names the owner's other app too: ${body.slice(0, 160)}`);
        });

        // ── Installable app: the per-app manifest is the app's own, and the emoji icon is
        // escaped because it is owner input inside an XML document ──────────────────────────
        await test('the app origin serves a web-app manifest carrying the APP’s identity', async () => {
            const res = await onAppOrigin('/manifest.webmanifest', SUB);
            assert(res.status === 200, `expected 200, got ${res.status}`);
            const man = res.json<{ name?: string; start_url?: string; scope?: string; icons?: Array<{ src: string }> }>();
            assert(man.name === 'Origin Demo', `manifest name is the app name, got: ${man.name}`);
            assert(man.start_url === '/' && man.scope === '/', 'start_url and scope are the app origin root');
            // An app with no icon image of its own: the emoji SVG for any and maskable, then the
            // apex PNGs, exactly as before an uploaded icon could take their place.
            // The apex PNGs are absolute addresses on the node; their path is what is compared.
            const icons = (man.icons ?? []).map((i) => `${i.src.replace(/^https?:\/\/[^/]+/, '')} ${(i as { purpose?: string }).purpose ?? ''}`.trim());
            assert(JSON.stringify(icons) === JSON.stringify([
                '/icon.svg any', '/icon.svg maskable', '/icons/icon-192.png', '/icons/icon-512.png',
            ]), `the icons of an app with no picture of its own: ${JSON.stringify(man.icons)}`);
        });

        await test('an app with no icon image answers the node’s own /favicon.ico', async () => {
            const res = await onAppOrigin('/favicon.ico', SUB);
            assert(res.status === 200, `expected 200, got ${res.status}`);
            assert((res.header('content-type') ?? '').includes('image/svg+xml'), `the node's SVG heart: ${res.header('content-type')}`);
        });

        await test('the served app HTML links that manifest (injected, author tags win)', async () => {
            const res = await onAppOrigin('/', SUB);
            assert(res.status === 200, `expected 200, got ${res.status}`);
            assert(res.body.includes('<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials">'),
                'the manifest link is in the served head');
            assert(res.body.includes('/js/install-chip.js'),
                'the install-suggestion chip rides the same injection');
            // The directive the manifest is FETCHED under. It has no default of its own: absent,
            // it falls back to default-src 'none' and the browser refuses the manifest on every
            // load — which is how this shipped broken the first time.
            assert((res.header('content-security-policy') ?? '').includes("manifest-src 'self'"),
                'the app CSP allows fetching the manifest');
        });

        // ── The app origin's own service worker ────────────────────────────────────────────
        await test('the app origin serves its OWN service worker, not the node’s', async () => {
            const res = await onAppOrigin('/sw.js', SUB);
            assert(res.status === 200, `expected 200, got ${res.status}`);
            assert((res.header('content-type') ?? '').includes('javascript'), 'served as script');
            // The apex worker carries the SPA's share-target intake, its offline page and its
            // caches. A worker at an app origin's root controls that whole origin, so serving the
            // node's there would put all of that on somebody else's app. The static mount answers
            // /sw.js with the apex file on every host, which is why this is decided before it.
            // Asserted against what the worker DOES, not what its prose says: the app worker's own
            // header names the apex one to explain why it is not it, so a substring search for
            // "share-target" matches the right file too. A `fetch` handler is the apex worker's
            // share-target intake and offline fallback, and this one must register none.
            assert(!/addEventListener\((['"])fetch\1/.test(res.body),
                'the apex worker, with its fetch handler, must not be served here');
            assert(/addEventListener\((['"])push\1/.test(res.body), 'it handles push');
            // A worker a browser holds forever is a fix nobody receives.
            assert((res.header('cache-control') ?? '').includes('no-cache'), 'not cached');
        });

        await test('the app CSP permits registering a worker this origin serves', async () => {
            // worker-src governs registration and had no 'self', so every register('/sw.js') was
            // refused by the browser with nothing in the code to show for it. Third directive in
            // this file to fall the same way, after manifest-src and media-src.
            const res = await onAppOrigin('/', SUB);
            const csp = res.header('content-security-policy') ?? '';
            assert(/worker-src[^;]*'self'/.test(csp), `worker-src must allow 'self': ${csp}`);
        });

        // ── The worker of an app that opens with no connection ─────────────────────────────
        await test('an app origin serves the wider worker at /sw-offline.js, beside /sw.js', async () => {
            const res = await onAppOrigin('/sw-offline.js', SUB);
            assert(res.status === 200, `expected 200, got ${res.status}`);
            assert((res.header('content-type') ?? '').includes('javascript'), 'served as script');
            // It is the push worker plus the kept copy: it loads /sw.js rather than carrying a second
            // copy of the push handlers, and it is the one worker here that answers a fetch.
            assert(/importScripts\((['"])\/sw\.js\1\)/.test(res.body), 'it loads the push worker');
            assert(/addEventListener\((['"])fetch\1/.test(res.body), 'it answers the page\'s own parts');
            // A request that carries a session never comes from the kept copy.
            assert(/headers\.has\((['"])authorization\1\)/.test(res.body), 'a request with Authorization is left to the network');
            assert((res.header('cache-control') ?? '').includes('no-cache'), 'not cached');
        });

        await test('the node’s own address serves no /sw-offline.js', async () => {
            // Only an app origin keeps a page. On the apex the path must not answer a worker, or a
            // page of the node itself could register one over the node's own.
            const res = await fetch(`${BASE}/sw-offline.js`, { redirect: 'manual' });
            const type = res.headers.get('content-type') ?? '';
            assert(res.status !== 200 || !type.includes('javascript'), `the apex answered a script: ${res.status} ${type}`);
        });

        await test('the served library that registers it is there', async () => {
            const res = await fetch(`${BASE}/v1/libs/aimeat-offline.js`);
            assert(res.status === 200, `expected 200, got ${res.status}`);
            assert((await res.text()).includes('/sw-offline.js'), 'the library names the worker it registers');
        });

        // ── The app's own face on a home screen ────────────────────────────────────────────
        // iOS reads the installed icon from `apple-touch-icon` and ignores SVG there, so `/icon.svg`
        // above cannot serve it and every published app installed on an iPhone wore this node's own
        // heart, whoever made it. An author who uploads a PNG gets their own. Reported from another
        // node on 2026-09-15.
        await test('an app with no icon image keeps the node’s apple-touch-icon', async () => {
            const res = await onAppOrigin('/', SUB);
            assert(res.status === 200, `expected 200, got ${res.status}`);
            assert(/rel="apple-touch-icon"[^>]*\/icons\/apple-touch-icon\.png/.test(res.body),
                `expected the apex icon while the app has none of its own: ${res.body.slice(0, 400)}`);
            const own = await onAppOrigin('/apple-touch-icon.png', SUB);
            assert(own.status === 404, `nothing to serve yet, got ${own.status}`);
        });

        await test('an uploaded PNG becomes the app’s own installed icon', async () => {
            // A real 192 x 192 PNG: what is asserted is which bytes come back, the size the manifest
            // reads from the picture's header and what the head says, not what the picture looks like.
            const up = await json(`/v1/apps/${encodeURIComponent(owner)}/${encodeURIComponent(filename)}/icon`, {
                method: 'POST', headers: { Authorization: `Bearer ${token}` },
                body: JSON.stringify({ icon: ICON_PNG.toString('base64') }),
            });
            assert(up.status === 200, `icon upload ${up.status}: ${JSON.stringify(up.body).slice(0, 200)}`);

            const served = await onAppOrigin('/apple-touch-icon.png', SUB);
            assert(served.status === 200, `the app origin must serve it, got ${served.status}`);
            assert((served.header('content-type') ?? '').includes('image/png'), 'served as a PNG');
            // Owner-supplied bytes: the browser must not be allowed to guess a different type.
            assert(served.header('x-content-type-options') === 'nosniff', 'nosniff on owner-supplied bytes');

            const res = await onAppOrigin('/', SUB);
            assert(/rel="apple-touch-icon"[^>]*\/apple-touch-icon\.png/.test(res.body)
                && !/rel="apple-touch-icon"[^>]*\/icons\/apple-touch-icon\.png/.test(res.body),
                `the head must now point at the app's own icon: ${res.body.slice(0, 400)}`);

            // And the manifest, which Chrome on a computer and Android install from, lists the app's
            // own picture alone, for any and for maskable, at the size its header gives. Listed after
            // the emoji SVG it lost: Chrome took the SVG and installed the app with the emoji.
            const man = (await onAppOrigin('/manifest.webmanifest', SUB))
                .json<{ icons?: Array<{ src: string; sizes?: string; type?: string; purpose?: string }> }>();
            assert(JSON.stringify(man.icons) === JSON.stringify([
                { src: '/apple-touch-icon.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
                { src: '/apple-touch-icon.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
            ]), `the app's own picture in place of the emoji and the apex icons: ${JSON.stringify(man.icons)}`);

            // The browser tab asks /favicon.ico, which answered the node's heart on every app origin.
            const fav = await onAppOrigin('/favicon.ico', SUB);
            assert(fav.status === 200, `expected 200, got ${fav.status}`);
            assert((fav.header('content-type') ?? '').includes('image/png'), `the favicon is the app's PNG: ${fav.header('content-type')}`);
            assert(fav.header('content-length') === String(ICON_PNG.length), `the uploaded bytes, got ${fav.header('content-length')} of ${ICON_PNG.length}`);
            assert(fav.header('x-content-type-options') === 'nosniff', 'nosniff on owner-supplied bytes');
            // A new icon reaches the tab within minutes, not hours.
            assert(/max-age=300\b/.test(fav.header('cache-control') ?? ''), `cached five minutes: ${fav.header('cache-control')}`);
        });

        await test('an SVG offered as an icon is refused by its bytes, not by its label', async () => {
            // A caller's mime type is a claim about bytes the same caller supplied. An SVG stored
            // here would be accepted, served, and silently ignored by the one surface it is for.
            const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64');
            const r = await json(`/v1/apps/${encodeURIComponent(owner)}/${encodeURIComponent(filename)}/icon`, {
                method: 'POST', headers: { Authorization: `Bearer ${token}` },
                body: JSON.stringify({ icon: svg }),
            });
            assert(r.status === 400, `expected 400, got ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
        });

        await test('an icon with markup in it comes out as text, not as elements', async () => {
            const hostileFile = 'origin-hostile-icon.html';
            const pub = await json('/v1/apps', {
                method: 'POST', headers: { Authorization: `Bearer ${token}` },
                body: JSON.stringify({
                    filename: hostileFile, content: b64(HTML), name: 'Hostile Icon', description: 'd',
                    category: 'utility', tags: [], icon: '<script>1</script>',
                }),
            });
            assert(pub.status === 201, `publish: ${pub.status}`);
            await onAppOrigin(`/${owner}/${hostileFile}`, null); // auto-assign the subdomain
            const res = await onAppOrigin('/icon.svg', 'origin-hostile-icon');
            assert(res.status === 200, `expected 200, got ${res.status}`);
            assert((res.header('content-type') ?? '').includes('svg'), 'served as SVG');
            assert(!res.body.includes('<script'), `the icon text must be escaped: ${res.body}`);
            assert(res.body.includes('&lt;'), 'the markup arrived as entities');
        });

        await test('an unmapped subdomain gets no manifest and no icon', async () => {
            const man = await onAppOrigin('/manifest.webmanifest', 'no-such-app-here');
            assert(man.status === 404, `expected 404, got ${man.status}`);
            const icon = await onAppOrigin('/icon.svg', 'no-such-app-here');
            assert(icon.status === 404, `expected 404, got ${icon.status}`);
        });

        // ── Phase 4: the header must not grow with what the owner accumulates ───────────────
        // This is the test that was missing when frame-ancestors listed the owner's app origins:
        // it passed with two apps and took production down at 76, because the CSP header outgrew
        // the reverse proxy's buffer. The assertion is therefore a NUMBER and a COMPARISON, not
        // "the feature works".
        console.log('\nPhase 4: CSP header size is bounded and does NOT scale with app count');

        const cspOf = async (sub: string, query = '') => {
            const res = await onAppOrigin(`/${query}`, sub);
            return { csp: res.header('content-security-policy') ?? '', res };
        };
        // Counted off rawHeaders, which is the wire form the proxy buffer actually holds: name,
        // value, ': ' and CRLF per header. A parsed Headers object would hide repeats and casing.
        const headerBytes = (res: HostResponse) => {
            let n = 0;
            for (let i = 0; i + 1 < res.rawHeaders.length; i += 2) n += res.rawHeaders[i].length + res.rawHeaders[i + 1].length + 4;
            return n;
        };

        let cspSmall = '';
        await test('baseline CSP with few apps', async () => {
            const { csp } = await cspOf(SUB);
            cspSmall = csp;
            assert(csp.length > 0, 'expected a CSP header');
        });

        await test('script-src permits WebAssembly compilation but still refuses eval()', async () => {
            const { csp, res } = await cspOf(SUB);
            const scriptSrc = (csp.match(/script-src ([^;]*)/) ?? ['', ''])[1];
            // Without this an app cannot run wasm AT ALL — the browser blocks compilation, so
            // self-hosting the .wasm does not help (verified on Chrome, 2026-07-30).
            assert(scriptSrc.includes("'wasm-unsafe-eval'"), `wasm is blocked: script-src ${scriptSrc}`);
            // 'unsafe-eval' would also unlock eval()/new Function(); nothing needs it.
            assert(!scriptSrc.includes("'unsafe-eval'"), `script-src must not permit eval(): ${scriptSrc}`);
            // Wasm here is single-threaded: no COOP/COEP, so crossOriginIsolated stays false and
            // node libs without CORP keep loading.
            assert(!res.header('cross-origin-embedder-policy'), 'COEP must stay off on app origins');
            // Compiling is half of it: a wasm runtime fetches its own module from a blob: URL the
            // app made (the ffmpeg.wasm toBlobURL idiom). Without blob: here a real encode dies at
            // "Refused to connect", after the module has already been allowed to compile.
            const connectSrc = (csp.match(/connect-src ([^;]*)/) ?? ['', ''])[1];
            assert(connectSrc.includes('blob:'), `a wasm runtime cannot fetch its own module: connect-src ${connectSrc}`);
        });

        await test('publish 100 more apps for the SAME owner', async () => {
            for (let i = 0; i < 100; i++) {
                const f = `scale-${i}.html`;
                const r = await json('/v1/apps', {
                    method: 'POST', headers: { Authorization: `Bearer ${token}` },
                    body: JSON.stringify({ filename: f, content: b64(HTML), name: `S${i}`, description: 'd', category: 'utility', tags: [] }),
                });
                assert(r.status === 201, `scale publish ${i}: ${r.status}`);
                // Assign each a subdomain, so they exist as potential ancestors.
                await fetch(`${BASE}/v1/apps/${owner}/${f}?mode=inline`, { redirect: 'manual' });
            }
        });

        await test('the CSP is BYTE-IDENTICAL at 100+ apps (nothing enumerated)', async () => {
            const { csp } = await cspOf(SUB);
            assert(csp === cspSmall, `CSP changed with app count.\n  before: ${cspSmall.length}B\n  after:  ${csp.length}B`);
        });

        await test('CSP stays under 2 KB and the whole header block under 4 KB (proxy buffer)', async () => {
            const { csp, res } = await cspOf(SUB);
            const total = headerBytes(res);
            // Printed, not just asserted: the previous failure was invisible precisely because
            // nothing ever reported a number.
            console.log(`     measured: CSP ${csp.length}B / 2048B budget · headers ${total}B / 4096B proxy buffer · 102 apps owned`);
            assert(csp.length < 2048, `CSP is ${csp.length}B, budget 2048B`);
            assert(total < 4096, `response headers total ${total}B, nginx default proxy_buffer_size is 4096B`);
        });

        // ── Phase 5: what a frame grant does, and what it refuses ──────────────────────────
        console.log('\nPhase 5: a frame grant names ONE origin, and fails closed');

        const FRAMER = `http://${SUB2}.${APP_HOST}:${PORT}`;
        let grantUrl = '';

        await test('minting a grant requires an Origin and returns a frame_url', async () => {
            const r = await json(`/v1/apps/${owner}/${filename}/frame-token`, {
                method: 'POST', headers: { Authorization: `Bearer ${token}`, Origin: FRAMER }, body: '{}',
            });
            assert(r.status === 200, `status ${r.status}: ${JSON.stringify(r.body.error)}`);
            assert(r.body.data.granted_to === FRAMER, `granted_to ${r.body.data.granted_to}`);
            grantUrl = r.body.data.frame_url;
            assert(grantUrl.includes('frame='), `frame_url missing token: ${grantUrl}`);
        });

        await test('no Origin header → 400, never a grant to nobody', async () => {
            const r = await json(`/v1/apps/${owner}/${filename}/frame-token`, {
                method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: '{}',
            });
            assert(r.status === 400, `expected 400, got ${r.status}`);
        });

        await test('a valid grant adds EXACTLY ONE ancestor', async () => {
            const q = '?' + grantUrl.split('?')[1];
            const { csp } = await cspOf(SUB, q);
            const fa = (csp.match(/frame-ancestors ([^;]*)/) ?? ['', ''])[1].trim();
            assert(fa.includes(FRAMER), `granted origin missing: ${fa}`);
            assert(fa.split(/\s+/).length === 3, `expected self + apex + one grant, got: ${fa}`);
        });

        await test('a grant for ANOTHER app does not widen this one', async () => {
            const r = await json(`/v1/apps/${owner}/${sibFile}/frame-token`, {
                method: 'POST', headers: { Authorization: `Bearer ${token}`, Origin: FRAMER }, body: '{}',
            });
            const otherToken = r.body.data.frame_url.split('frame=')[1];
            const { csp } = await cspOf(SUB, `?frame=${otherToken}`);
            const fa = (csp.match(/frame-ancestors ([^;]*)/) ?? ['', ''])[1].trim();
            assert(!fa.includes(FRAMER), `a grant for a different app must not apply here: ${fa}`);
        });

        await test('a garbage grant fails CLOSED (strict CSP, page still serves)', async () => {
            const { csp, res } = await cspOf(SUB, '?frame=not-a-token');
            assert(res.status === 200, `page must still serve, got ${res.status}`);
            const fa = (csp.match(/frame-ancestors ([^;]*)/) ?? ['', ''])[1].trim();
            assert(fa.split(/\s+/).length === 2, `expected self + apex only, got: ${fa}`);
        });

        await test('X-Frame-Options is dropped only WHEN a grant applies', async () => {
            const granted = await onAppOrigin(`/?${grantUrl.split('?')[1]}`, SUB);
            assert(granted.header('x-frame-options') === null, 'with a grant the legacy header must be gone');
            const plain = await onAppOrigin('/', SUB);
            assert(plain.header('x-frame-options') !== null, 'without a grant it must stay');
        });

        await test('another owner cannot mint a grant for someone else\'s app', async () => {
            const nm = `outsider${Date.now() % 100000}`;
            const tk = await registerOwner(BASE, nm);
            const r = await json(`/v1/apps/${owner}/${filename}/frame-token`, {
                method: 'POST', headers: { Authorization: `Bearer ${tk.token}`, Origin: FRAMER }, body: '{}',
            });
            // 403 since 2026-09-08, and the change is a decision rather than a drift. The `:owner`
            // segment used to be read and ignored on this door, so an outsider naming somebody
            // else's app was silently asking about their OWN, found nothing, and got a 404 that
            // said "no such app" when the true answer was "not yours". Now the segment means what
            // it says and the refusal names the reason. Nothing leaks: an app's existence is
            // already public, and the refusal is the same whether or not it exists.
            assert(r.status === 403, `outsider must not mint (expected 403, got ${r.status})`);
        });

        // A6-6. The mint was authorised on the `draft` act, which the lowest development rung
        // carries, and the grant names whatever Origin the request sent. So somebody invited only
        // to write the draft could mint a twelve-hour grant for a page of their own choosing, and
        // the app's frame-ancestors would open to it. Who may frame the app is the owner's call.
        await test('a builder holding a development right cannot mint a grant either', async () => {
            const nm = `framebuilder${Date.now() % 100000}`;
            const tk = await registerOwner(BASE, nm);
            const EVIL = 'http://evil.example';
            for (const level of ['drafter', 'full']) {
                const grant = await json(`/v1/apps/${owner}/${filename}/dev-grants/${nm}`, {
                    method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ level }),
                });
                assert(grant.status === 200, `grant ${level}: ${grant.status} ${JSON.stringify(grant.body.error ?? '')}`);
                const r = await json(`/v1/apps/${owner}/${filename}/frame-token`, {
                    method: 'POST', headers: { Authorization: `Bearer ${tk.token}`, Origin: EVIL }, body: '{}',
                });
                assert(r.status === 403,
                    `a ${level} builder must not mint (expected 403, got ${r.status}: ${JSON.stringify(r.body.data ?? r.body.error)})`);
            }
            const revoke = await json(`/v1/apps/${owner}/${filename}/dev-grants/${nm}`, {
                method: 'DELETE', headers: { Authorization: `Bearer ${token}` },
            });
            assert(revoke.status === 200, `revoke: ${revoke.status}`);
        });

        // ── Phase 6: the app origin answers as ITSELF ──────────────────────────────────────
        // Each app origin is its own protected resource (own grant, own scopes, session-less host).
        // While every one of them answered `/.well-known/oauth-protected-resource` with the APEX's
        // MCP endpoint, a client following RFC 9728 §3.3 — which has it reject metadata whose
        // `resource` is not the resource being talked to — learned nothing about how to authenticate
        // here. The readiness scanner rejected it for exactly that reason.
        console.log('\nPhase 6: protected-resource metadata + the in-page WebMCP bridge');

        const APP_ORIGIN = `http://${SUB}.${APP_HOST}:${PORT}`;

        // This assertion used to read `resource === ${BASE}/v1/mcp` and was called "unchanged". It
        // was pinning the defect: RFC 9728 §3.1 pairs a resource with a PATH under
        // `/.well-known/oauth-protected-resource<path>`, so the BARE well-known URL describes the
        // ORIGIN and nothing else. The apex answered with the MCP endpoint's identifier there, §3.3
        // entitles a conformant client to reject metadata naming a resource it is not talking to,
        // and isitagentready rejected production for exactly that. Fixed in 0356d9cc1
        // (services/protected-resource.ts v1.1.0); this suite was outside the guard tier at the time
        // and so did not block it. A test named "unchanged" is a golden value, and a golden value is
        // only as good as the day it was taken.
        await test('the apex bare well-known names the APEX ORIGIN (RFC 9728 §3.1)', async () => {
            const r = await json('/.well-known/oauth-protected-resource');
            assert(r.status === 200, `status ${r.status}`);
            assert(r.body.resource === BASE, `the bare URL must name the origin, got: ${r.body.resource}`);
            assert(JSON.stringify(r.body.authorization_servers) === JSON.stringify([BASE]), `apex AS: ${JSON.stringify(r.body.authorization_servers)}`);
        });

        // …and the MCP endpoint keeps a document of its own, at the address §3.1 gives it. Without
        // this half the correction above would read as "the /v1/mcp identifier was dropped", which
        // is the opposite of what happened: there are two documents now, each true of its address.
        await test('the MCP endpoint has its own document at the §3.1 path-suffixed address', async () => {
            const r = await json('/.well-known/oauth-protected-resource/v1/mcp');
            assert(r.status === 200, `status ${r.status}`);
            assert(r.body.resource === `${BASE}/v1/mcp`, `the MCP document must name the MCP endpoint, got: ${r.body.resource}`);
        });

        await test('the app origin names ITSELF as the resource, and the node as its authorization server', async () => {
            const res = await onAppOrigin('/.well-known/oauth-protected-resource', SUB);
            assert(res.status === 200, `status ${res.status}`);
            const body = res.json<any>();
            assert(body.resource === APP_ORIGIN, `resource is this origin, got: ${body.resource}`);
            assert(JSON.stringify(body.authorization_servers) === JSON.stringify([BASE]),
                `the node issues the tokens: ${JSON.stringify(body.authorization_servers)}`);
            assert(body.aimeat?.app === `${owner}/${filename}`, `names the app: ${JSON.stringify(body.aimeat)}`);
            assert(body.aimeat?.app_id === filename, 'the app id keeps its extension');
        });

        // The shape production actually sends on this path: the proxy marks the host family and
        // leaves the label to the Host header. Read as "no subdomain", every app origin answered
        // as the bare app host — one resource identifier for all 76 of them, which is exactly the
        // wrong answer the metadata was rewritten to stop giving.
        await test('the label comes from Host when the proxy sends only the family marker', async () => {
            const body = (await onAppOrigin('/.well-known/oauth-protected-resource', SUB, 'host')).json<any>();
            assert(body.resource === APP_ORIGIN, `expected this app's origin, got: ${body.resource}`);
            assert(body.aimeat?.app === `${owner}/${filename}`, `and the app it serves: ${JSON.stringify(body.aimeat)}`);
        });

        await test('the BARE app host stays the bare app host (no label invented)', async () => {
            const body = (await onAppOrigin('/.well-known/oauth-protected-resource', null)).json<any>();
            assert(body.resource === `http://${APP_HOST}:${PORT}`, `bare host resource: ${body.resource}`);
            assert(body.aimeat === undefined, 'no app is named for the bare host');
        });

        await test('its scopes_supported are the ones the app itself declares', async () => {
            const body = (await onAppOrigin('/.well-known/oauth-protected-resource', SUB)).json<any>();
            const scopes: string[] = body.scopes_supported ?? [];
            // Exactly the declared set: a superset advertises authority the app never asked for.
            assert(JSON.stringify([...scopes].sort()) === JSON.stringify(['ai:use', 'memory:read']),
                `expected the app's <meta name="aimeat-scopes">, got: ${JSON.stringify(scopes)}`);
        });

        await test('a 401 on the app origin points at THAT origin\'s metadata (RFC 9728 hint)', async () => {
            const res = await onAppOrigin('/v1/memory', SUB);
            assert(res.status === 401, `expected 401, got ${res.status}`);
            const wa = res.header('www-authenticate') ?? '';
            assert(wa.includes(`resource_metadata="${APP_ORIGIN}/.well-known/oauth-protected-resource"`),
                `WWW-Authenticate should name this origin, got: ${wa}`);
        });

        await test('the served app loads the WebMCP bridge, self-activating, from its OWN origin', async () => {
            const body = (await onAppOrigin('/', SUB)).body;
            assert(body.includes('src="/v1/libs/aimeat-webmcp.js?expose=app"'),
                'the bridge is loaded relatively, so an app CSP of script-src \'self\' still allows it');
            assert(body.includes(`data-app="${filename}"`) && body.includes(`data-owner="${owner}"`),
                'and it is told which app it is, id with extension');
        });

        await test('an app that opts out is left alone', async () => {
            const quiet = 'origin-quiet.html';
            const quietHtml = '<!DOCTYPE html><html><head><meta name="aimeat-webmcp" content="off"></head><body>q</body></html>';
            const pub = await json('/v1/apps', {
                method: 'POST', headers: { Authorization: `Bearer ${token}` },
                body: JSON.stringify({ filename: quiet, content: b64(quietHtml), name: 'Quiet', description: 'd', category: 'utility', tags: [] }),
            });
            assert(pub.status === 201, `publish: ${pub.status}`);
            await fetch(`${BASE}/v1/apps/${owner}/${quiet}?mode=inline`, { redirect: 'manual' }); // assigns the subdomain
            const res = await onAppOrigin('/', 'origin-quiet');
            assert(res.status === 200, `expected 200, got ${res.status}`);
            const body = res.body;
            assert(!body.includes('aimeat-webmcp.js'), 'no bridge was injected');
            assert(body.includes('<noscript id="aimeat-agent-discovery">'), 'the script-free discovery block still is');
        });

        await test('the WebMCP listing describes an app that sells nothing yet, instead of 404ing', async () => {
            const r = await json(`/v1/apps/${owner}/${filename}/webmcp`);
            assert(r.status === 200, `expected 200 for a published app with no tool manifest, got ${r.status}`);
            assert(Array.isArray(r.body.tools) && r.body.tools.length === 0, 'no tools, stated as an empty list');
            const s = r.body.app_surface;
            assert(s?.app === `${owner}/${filename}`, `app_surface names the app: ${JSON.stringify(s)}`);
            assert(s.scopes.includes('ai:use'), `and carries its declared scopes: ${JSON.stringify(s?.scopes)}`);
            assert(Array.isArray(s.skills) && Array.isArray(s.bundled_agents) && Array.isArray(s.exchange?.offerings),
                'skills, bundled agents and EXCHANGE listings are always present as lists');
        });

        await test('an app that does not exist is still a 404', async () => {
            const r = await json(`/v1/apps/${owner}/no-such-app.html/webmcp`);
            assert(r.status === 404, `expected 404, got ${r.status}`);
        });

        // ── Phase 7: a code-gated app is isolated like every other app ─────────────────────
        // It used to be the exception: the apex refused to redirect an access-coded app, so after
        // the visitor typed the right code the app ran on the SAME origin as their session — the
        // one place an author who asked for protection least wants it. The gate now sits on the
        // UNLOCK. The apex still checks the code and then hands out a grant naming this one app;
        // the app origin has no session and verifies nothing but that grant.
        console.log('\nPhase 7: the gate moved from the app HTML to the unlock (H-19)');

        const gatedFile = 'gated-demo.html';
        const GATED_SUB = 'gated-demo';
        const CODE = 'sekret99';
        const GATED_HTML = '<!DOCTYPE html><html><head><title>Gated</title></head><body>gated secret body</body></html>';
        const gatedPath = `/v1/apps/${owner}/${gatedFile}`;
        let grantQuery = '';

        await test('publish a code-gated app', async () => {
            const r = await json('/v1/apps', {
                method: 'POST', headers: { Authorization: `Bearer ${token}` },
                body: JSON.stringify({
                    filename: gatedFile, content: b64(GATED_HTML), name: 'Gated', description: 'd',
                    category: 'utility', tags: [], access_code: CODE,
                }),
            });
            assert(r.status === 201, `publish: ${r.status} ${JSON.stringify(r.body.error ?? '')}`);
        });

        await test('a browser without the code gets the unlock page, never a redirect', async () => {
            const res = await fetch(`${BASE}${gatedPath}?mode=inline`, {
                headers: { Accept: 'text/html' }, redirect: 'manual',
            });
            assert(res.status === 403, `expected the unlock page, got ${res.status}`);
            const body = await res.text();
            assert(body.includes('<form') && body.includes('name="code"'), 'the code field is the page');
            assert(!body.includes('gated secret body'), 'and it carries none of the app');
        });

        await test('the WRONG code still gets the unlock page', async () => {
            const res = await fetch(`${BASE}${gatedPath}?mode=inline&code=nope`, {
                headers: { Accept: 'text/html' }, redirect: 'manual',
            });
            assert(res.status === 403, `expected 403, got ${res.status}`);
        });

        await test('the RIGHT code 302s to the app origin with a grant, and serves nothing here', async () => {
            const res = await fetch(`${BASE}${gatedPath}?mode=inline&code=${CODE}`, {
                headers: { Accept: 'text/html' }, redirect: 'manual',
            });
            // The whole point of H-19: the apex answers with a redirect rather than the app bytes.
            assert(res.status === 302, `expected 302, got ${res.status}`);
            const loc = res.headers.get('location') ?? '';
            assert(loc.startsWith(`http://${GATED_SUB}.${APP_HOST}:${PORT}/`), `unexpected Location: ${loc}`);
            assert(loc.includes('access='), `no grant in the redirect: ${loc}`);
            // A 301 to an address holding an expiring grant is one the browser keeps reusing after
            // the grant is dead, which is why this one must not be cacheable.
            assert((res.headers.get('cache-control') ?? '').includes('no-store'), 'the gated redirect must not be cached');
            assert(!(await res.text()).includes('gated secret body'), 'the apex must not have served the app');
            grantQuery = loc.slice(loc.indexOf('?'));
        });

        await test('the gated redirect keeps the app\'s own query beside a fresh grant, without the code or a sent grant', async () => {
            const res = await fetch(`${BASE}${gatedPath}?mode=inline&code=${CODE}&level=3&access=stale`, {
                headers: { Accept: 'text/html' }, redirect: 'manual',
            });
            assert(res.status === 302, `expected 302, got ${res.status}`);
            const loc = new URL(res.headers.get('location') ?? '');
            assert(loc.origin === `http://${GATED_SUB}.${APP_HOST}:${PORT}` && loc.pathname === '/', `unexpected Location: ${loc}`);
            assert(loc.searchParams.get('level') === '3', `the app's parameter was dropped: ${loc}`);
            assert(!loc.searchParams.has('code') && !loc.searchParams.has('mode'), `the code or mode travelled: ${loc}`);
            const grants = loc.searchParams.getAll('access');
            assert(grants.length === 1 && grants[0] !== 'stale', `expected one fresh grant, got ${JSON.stringify(grants)}`);
        });

        await test('the app origin serves the gated app WITH the grant, moved from the address to a cookie', async () => {
            const hop = await onAppOrigin(`/${grantQuery}`, GATED_SUB);
            assert(hop.status === 302, `the first request with the grant answers 302, got ${hop.status}`);
            assert(!(hop.header('location') ?? '').includes('access='), `the grant stays in the address: ${hop.header('location')}`);
            assert(!hop.body.includes('gated secret body'), 'the hop carries none of the app');
            const cookie = grantCookie(hop);
            assert(cookie.startsWith('aimeat_app_access='), `no grant cookie: ${hop.header('set-cookie')}`);
            const res = await onAppOrigin(hop.header('location')!, GATED_SUB, 'header', { Cookie: cookie });
            assert(res.status === 200, `expected 200, got ${res.status}`);
            assert(res.body.includes('gated secret body'), 'the app bytes belong on the app origin');
        });

        await test('and answers the uniform 404 WITHOUT one', async () => {
            for (const q of ['', '?access=', '?access=not-a-token']) {
                const res = await onAppOrigin(`/${q}`, GATED_SUB);
                assert(res.status === 404, `"${q}" should look like an unknown subdomain, got ${res.status}`);
            }
        });

        // ── The way back to the code field ────────────────────────────────────────────────
        // The app origin IS the address people hold: the catalog opens it, aimeat_app_list hands
        // it out, a shared link carries it. The code form lives on the apex, so without this a
        // stranger following that link — and the owner reloading after the hour-long grant died —
        // met NOT_FOUND JSON with nothing to type into.
        const asBrowser = { Accept: 'text/html,application/xhtml+xml' };

        await test('a BROWSER with no grant is sent to the apex code form, not the 404', async () => {
            const res = await onAppOrigin('/', GATED_SUB, 'header', asBrowser);
            assert(res.status === 302, `expected a bounce to the unlock page, got ${res.status}`);
            const loc = res.header('location') ?? '';
            assert(loc === `${BASE}/v1/apps/${owner}/${gatedFile}?mode=inline&unlock=1`, `unexpected Location: ${loc}`);
            assert((res.header('cache-control') ?? '').includes('no-store'), 'an unlock hop must not be cached');
            assert(!res.body.includes('gated secret body'), 'and it carries none of the app');
        });

        await test('an EXPIRED-looking grant bounces the same way — the reload case', async () => {
            const res = await onAppOrigin('/?access=not-a-token', GATED_SUB, 'header', asBrowser);
            assert(res.status === 302, `a dead grant must lead back to the field, got ${res.status}`);
        });

        await test('the whole round trip: origin → code form → grant → the app', async () => {
            const bounce = await onAppOrigin('/', GATED_SUB, 'header', asBrowser);
            const unlockUrl = bounce.header('location') ?? '';
            // What the form does with the code typed into it: the same GET, code added.
            const submitted = await fetch(`${unlockUrl}&code=${CODE}`, {
                headers: asBrowser, redirect: 'manual',
            });
            assert(submitted.status === 302, `the right code must mint a grant, got ${submitted.status}`);
            const back = submitted.headers.get('location') ?? '';
            assert(back.includes('access='), `no grant on the way back: ${back}`);
            assert(back.includes('unlock=1'), `the bounce mark must survive the hop: ${back}`);
            const grant = new URL(back).searchParams.get('access') ?? '';
            const claims = JSON.parse(Buffer.from(grant.split('.')[1] ?? '', 'base64url').toString('utf8'));
            assert(claims.typ === 'app-access' && claims.viewer === undefined, `the access-code grant knows no person: ${JSON.stringify(claims)}`);
            // The origin takes the grant out of the address: the page ends on a clean URL.
            const hop = await onAppOrigin(`/${back.slice(back.indexOf('?'))}`, GATED_SUB, 'header', asBrowser);
            assert(hop.status === 302 && hop.header('location') === '/?unlock=1', `the grant hop: ${hop.status} ${hop.header('location')}`);
            const served = await onAppOrigin(hop.header('location')!, GATED_SUB, 'header', { ...asBrowser, Cookie: grantCookie(hop) });
            assert(served.status === 200, `the unlocked app must serve, got ${served.status}`);
            assert(served.body.includes('gated secret body'), 'and it must be the app');
        });

        await test('the bounce is single: ?unlock=1 without a usable grant is the 404 again', async () => {
            for (const q of ['?unlock=1', '?access=not-a-token&unlock=1']) {
                const res = await onAppOrigin(`/${q}`, GATED_SUB, 'header', asBrowser);
                assert(res.status === 404, `"${q}" must stop here rather than ping-pong, got ${res.status}`);
            }
        });

        await test('an API caller keeps the uniform 404 — the door is for humans only', async () => {
            const res = await onAppOrigin('/', GATED_SUB, 'header', { Accept: 'application/json' });
            assert(res.status === 404, `an agent must still see an unknown subdomain, got ${res.status}`);
        });

        await test('a grant for ANOTHER app does not open this one', async () => {
            // origin-demo is ungated, so it has no grant of its own; mint one for a second gated
            // app instead and spend it on the first.
            const otherFile = 'gated-other.html';
            const pub = await json('/v1/apps', {
                method: 'POST', headers: { Authorization: `Bearer ${token}` },
                body: JSON.stringify({
                    filename: otherFile, content: b64(GATED_HTML), name: 'Gated2', description: 'd',
                    category: 'utility', tags: [], access_code: CODE,
                }),
            });
            assert(pub.status === 201, `publish: ${pub.status}`);
            const red = await fetch(`${BASE}/v1/apps/${owner}/${otherFile}?mode=inline&code=${CODE}`, {
                headers: { Accept: 'text/html' }, redirect: 'manual',
            });
            assert(red.status === 302, `the second app must redirect with a grant, got ${red.status}`);
            const otherLoc = red.headers.get('location') ?? '';
            const otherQuery = otherLoc.slice(otherLoc.indexOf('?'));
            const res = await onAppOrigin(`/${otherQuery}`, GATED_SUB);
            assert(res.status === 404, `a grant for a different app must not open this one, got ${res.status}`);
        });

        await test('a grant does not open the SAME filename owned by someone else', async () => {
            const other = `gatedout${Date.now() % 100000}`;
            const otherToken = (await registerOwner(BASE, other)).token;
            const pub = await json('/v1/apps', {
                method: 'POST', headers: { Authorization: `Bearer ${otherToken}` },
                body: JSON.stringify({
                    filename: gatedFile, content: b64('<html><body>someone else</body></html>'), name: 'Gated', description: 'd',
                    category: 'utility', tags: [], access_code: CODE,
                }),
            });
            assert(pub.status === 201, `publish: ${pub.status}`);
            // The second owner's app gets its own subdomain; their grant carries their name, so it
            // must be worthless against the first owner's app of the same filename.
            const red = await fetch(`${BASE}/v1/apps/${other}/${gatedFile}?mode=inline&code=${CODE}`, {
                headers: { Accept: 'text/html' }, redirect: 'manual',
            });
            assert(red.status === 302, `the other owner's app must redirect with a grant, got ${red.status}`);
            const loc = red.headers.get('location') ?? '';
            const res = await onAppOrigin(`/${loc.slice(loc.indexOf('?'))}`, GATED_SUB);
            assert(res.status === 404, `a cross-owner grant must not open this app, got ${res.status}`);
        });

        await test('the gated app publishes no agent-facing documents of its own', async () => {
            // A grant opens the app for whoever unlocked it; it does not make the app public. These
            // documents are read with no credential at all, so they describe the NODE here, exactly
            // as they did before a gated app could be served on this origin.
            const llms = await onAppOrigin(`/llms.txt${grantQuery}`, GATED_SUB);
            assert(!llms.body.includes(`${owner}/${gatedFile}`), `llms.txt names the gated app: ${llms.body.slice(0, 160)}`);
            // The raw body, so a changed card shape or a non-JSON answer cannot excuse a mention.
            const card = await onAppOrigin(`/.well-known/mcp.json${grantQuery}`, GATED_SUB);
            // Audit L026: the raw card names no gated app, and it is the node's own card.
            assert(!card.body.includes(gatedFile), `the MCP server card names a gated app: ${card.body.slice(0, 200)}`);
            assert(card.status === 200 && card.json<{ name?: string }>().name === `io.aimeat/${NODE_ID}`, `the card is the node's: ${card.status} ${card.body.slice(0, 120)}`);
            // The install files follow who may open it (2026-11-15; this was red against the 404 for all):
            // the grant cookie gets the manifest and icon, cached privately; no grant gets the uniform 404.
            for (const p of ['/manifest.webmanifest', '/icon.svg']) {
                const [bare, held] = [await onAppOrigin(p, GATED_SUB), await onAppOrigin(p, GATED_SUB, 'header', { Cookie: grantCookie(await onAppOrigin(`/${grantQuery}`, GATED_SUB)) })];
                assert(bare.status === 404 && held.status === 200 && (held.header('cache-control') ?? '').startsWith('private'), `${p}: ${bare.status} / ${held.status} ${held.header('cache-control')}`);
            }
        });

        // ── Phase 8: the marker is a claim, and the Host is what decides it ─────────────────
        // Until 2026-08-11 `X-App-Origin: 1` was believed on its own. Anything the app origin is
        // trusted to be — a separate origin, a resource with its own identity, the one place user
        // HTML is allowed to run — was therefore available to any client willing to add a request
        // header, and the apex nginx block that was supposed to blank the three markers had stopped
        // doing so with nothing anywhere reporting it. These two send the marker from the apex Host.
        console.log('\nPhase 8: an origin marker from the apex Host is not an app origin');

        await test('a forged X-App-Origin leaves the apex answering as the apex (RFC 9728)', async () => {
            const body = (await hostRequest(BASE, '/.well-known/oauth-protected-resource', `localhost:${PORT}`, {
                headers: { 'x-app-origin': '1', 'x-subdomain': SUB },
            })).json<any>();
            // The INTENT here is untouched — a forged marker must not make the apex answer as an app
            // origin — and only the apex's own correct value moved under it (0356d9cc1): the bare
            // well-known URL names the origin, so that is what the apex must still be saying when
            // somebody forges the header.
            assert(body.resource === BASE, `the apex must keep its own identity, got: ${body.resource}`);
            assert(body.aimeat === undefined, `no app may be named for an apex request: ${JSON.stringify(body.aimeat)}`);
        });

        // The escalation the header bought: `?mode=inline` is redirected to the isolated origin
        // precisely BECAUSE the request is on the apex, and the redirect is skipped for a request
        // already on the app origin. A forged marker took that exit and ran the app's HTML on the
        // origin that holds the session.
        await test('a forged X-App-Origin does not get app HTML executed on the apex', async () => {
            const res = await hostRequest(BASE, `/v1/apps/${owner}/${filename}?mode=inline`, `localhost:${PORT}`, {
                headers: { 'x-app-origin': '1' },
            });
            assert(res.status === 301, `expected the apex redirect, got ${res.status}`);
            assert((res.header('location') ?? '') === `http://${SUB}.${APP_HOST}:${PORT}/`, `unexpected Location: ${res.header('location')}`);
            assert(!res.body.includes('app origin demo'), 'the app body was served on the apex origin');
        });

        // ── Phase 9: the node's own documents stay on the apex ─────────────────────────────
        // These lived in e2e-agent-readiness.ts, which runs against the shared CI server. That
        // server has no app host configured at all, so after the Host check there is no way to be
        // on an app origin there and the assertions could only ever have been made with a forged
        // header. Here the origin is real.
        console.log('\nPhase 9: node discovery documents do not answer on an app origin');

        const UNMAPPED = 'nosuchapp';

        await test('sitemap.md, AGENTS.md and llms-full.txt 404 on an app origin', async () => {
            for (const p of ['/sitemap.md', '/AGENTS.md', '/agents.md', '/llms-full.txt']) {
                const r = await onAppOrigin(p, UNMAPPED);
                assert(r.status === 404, `${p} on an app origin → ${r.status}, expected 404`);
            }
        });

        await test('the node robots.txt does not leak onto an app origin', async () => {
            const apex = await json('/robots.txt');
            assert(String(apex.body._raw ?? '').includes('Content-Signal'), 'apex robots.txt missing');
            const onApp = await onAppOrigin('/robots.txt', UNMAPPED);
            // Its Sitemap: line names the apex, so serving it here would be a crawl policy about
            // somebody else published under the app's name.
            assert(!onApp.body.includes('Content-Signal'), 'the node robots.txt answered on an app origin');
        });

        // ── Search visibility ────────────────────────────────────────────────────────────
        //
        // Publishing an app used to be, silently, a decision to have it indexed: every free,
        // uncoded app went into the node's sitemap index and served `Allow: /` on its own origin,
        // and its owner's only alternative was parking it out of existence. The switch is off until
        // its owner turns it on, and an operator can block one app without touching the app itself.
        //
        // Four surfaces have to agree about the answer — the origin's robots.txt, the origin's
        // sitemap, the X-Robots-Tag on the served document, and the meta tag inside it — so each
        // one is asserted on both sides of every flip. One of them silently disagreeing is the
        // whole failure mode this is written against.
        console.log('\nPhase 10: search visibility is the owner\'s decision, and the operator can overrule it');

        const seoPatch = (body: unknown, tok = token) => json(`/v1/apps/${filename}`, {
            method: 'PATCH', headers: { Authorization: `Bearer ${tok}` }, body: JSON.stringify(body),
        });
        /** The four answers, read the way a crawler reads them. */
        async function crawlerView() {
            const robots = await onAppOrigin('/robots.txt', SUB);
            const sitemap = await onAppOrigin('/sitemap.xml', SUB);
            const page = await onAppOrigin('/', SUB);
            const index = await json('/sitemap-index.xml');
            // The front page's server-rendered body names the apps a search engine may list, and
            // only those: it exists for crawlers, so it follows the same switch.
            const front = await (await fetch(`${BASE}/`, { headers: { Accept: 'text/html' } })).text();
            const crawlerBody = front.match(/<div id="crawler-body"[\s\S]*?<\/div>/)?.[0] ?? '';
            return {
                frontNamesApp: crawlerBody.includes('Origin Demo'),
                robotsAllows: robots.body.includes('Allow: /') && !robots.body.includes('Disallow: /'),
                sitemapStatus: sitemap.status,
                xRobots: page.header('x-robots-tag') ?? '',
                metaNoindex: /<meta name="robots" content="noindex/i.test(page.body),
                inSitemapIndex: String(index.body._raw ?? '').includes(`${SUB}.${APP_HOST}`),
            };
        }

        await test('a freshly published app is not findable, on all four surfaces at once', async () => {
            const v = await crawlerView();
            assert(!v.robotsAllows, 'the origin robots.txt invites crawlers for an app nobody asked to have found');
            assert(v.sitemapStatus === 404, `origin sitemap.xml → ${v.sitemapStatus}, expected 404`);
            assert(v.xRobots.includes('noindex'), `X-Robots-Tag was "${v.xRobots}"`);
            assert(v.metaNoindex, 'no robots meta in the served document');
            assert(!v.inSitemapIndex, 'the apex sitemap index lists a host nobody asked to have indexed');
            assert(!v.frontNamesApp, 'the front page tells crawlers about an app nobody asked to have found');
        });

        await test('the owner switches it on and all four surfaces follow', async () => {
            // Search on needs 150 words of the app's own text (TARGET-093), so the text comes with it.
            const about = Array.from({ length: 16 }, () => 'Origin Demo shows how an app answers on its own address.').join('\n\n');
            const r = await seoPatch({ about, about_lang: 'en', seo: { index: true } });
            assert(r.status === 200, `PATCH → ${r.status}: ${JSON.stringify(r.body.error)}`);
            assert(r.body.data.seo.state === 'on', `state ${r.body.data.seo.state}`);
            const v = await crawlerView();
            assert(v.robotsAllows, 'the origin robots.txt still refuses crawlers');
            assert(v.sitemapStatus === 200, `origin sitemap.xml → ${v.sitemapStatus}`);
            assert(!v.xRobots.includes('noindex'), `X-Robots-Tag is still "${v.xRobots}"`);
            assert(!v.metaNoindex, 'the served document still says noindex');
            assert(v.inSitemapIndex, 'the apex sitemap index does not list the host');
            assert(v.frontNamesApp, 'the front page\'s server-rendered body does not name the app');
        });

        // seo.announce_apps: the operator stops the node pointing search engines at its apps while
        // every app keeps its own answers. aimeat.io turned it off on 2026-10-01, when thirty-odd
        // thin app hosts were the bulk of what the node sent Bing. Runs while the app is "on", so
        // the index listed it a step ago and the only thing that changes is the operator switch.
        await test('with seo.announce_apps off the index leaves the app out, and the app answers as before', async () => {
            const put = (value: boolean) => json('/v1/admin/config', {
                method: 'PUT', headers: { Authorization: `Bearer ${token}` },
                body: JSON.stringify({ changes: [{ path: 'seo.announce_apps', value }] }),
            });
            const off = await put(false);
            assert(off.status === 200, `PUT seo.announce_apps → ${off.status}: ${JSON.stringify(off.body.error)}`);
            try {
                const v = await crawlerView();
                assert(!v.inSitemapIndex, 'the sitemap index still lists the app host');
                assert(v.robotsAllows && v.sitemapStatus === 200 && !v.xRobots.includes('noindex'),
                    'the switch changed the app\'s own answers, which it must not');
                const status = await json('/v1/admin/seo/status', { headers: { Authorization: `Bearer ${token}` } });
                assert(status.body.data?.sitemap?.announce_apps === false, `status announce_apps ${status.body.data?.sitemap?.announce_apps}`);
                assert(status.body.data?.sitemap?.app_host_count === 0, `status app_host_count ${status.body.data?.sitemap?.app_host_count}`);
            } finally {
                const on = await put(true);
                assert(on.status === 200, `restoring seo.announce_apps → ${on.status}`);
            }
            assert((await crawlerView()).inSitemapIndex, 'switching it back on did not restore the index entry');
        });

        await test('the origin sitemap lists pages, not the machine documents', async () => {
            // llms.txt, AGENTS.md and sitemap.md are for agents and near-identical on every app
            // origin. Listed in the sitemap, they were a hundred thin pages to Bing (2026-09-23).
            const sitemap = await onAppOrigin('/sitemap.xml', SUB);
            const locs = [...sitemap.body.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);
            assert(locs.some((u) => u.endsWith('/')), `no root page in ${JSON.stringify(locs)}`);
            const machine = locs.filter((u) => /\/(llms\.txt|AGENTS\.md|sitemap\.md)$/.test(u));
            assert(machine.length === 0, `the sitemap still lists ${JSON.stringify(machine)}`);
        });

        await test('the owner\'s own wording reaches the page', async () => {
            const r = await seoPatch({ seo: { title: 'Origin Demo for teams', keywords: ['demo', 'origin'] } });
            assert(r.status === 200, `PATCH → ${r.status}: ${JSON.stringify(r.body.error)}`);
            const page = await onAppOrigin('/', SUB);
            assert(page.body.includes('content="Origin Demo for teams"'), 'the owner\'s title is not on the page');
            assert(/<meta name="keywords" content="demo, origin">/.test(page.body), 'the keywords are not on the page');
        });

        await test('the owner cannot approve their own app, whatever they send', async () => {
            // In owner mode this changes nothing either way, so the assertion is about the field
            // never being written: an owner who could set it would approve themselves the moment
            // the operator switched the node to review mode.
            const r = await seoPatch({ seo: { approvedBy: 'me', approvedAt: '2026-01-01T00:00:00Z' } });
            assert(r.status === 400, `expected 400 for a body naming only operator fields, got ${r.status}`);
            const list = await json(`/v1/apps?limit=200`, { headers: { Authorization: `Bearer ${token}` } });
            const mine = (list.body.data.apps as any[]).find(a => a.filename === filename);
            assert(!mine.seo?.approvedBy, `approvedBy was written by the owner: ${mine.seo?.approvedBy}`);
        });

        await test('an operator blocks this one app, and the app itself keeps working', async () => {
            // The first owner registered on a fresh node holds the operator role, so `token` is
            // both here. The cross-owner refusal below is what proves the fence.
            const r = await json(`/v1/admin/apps/${owner}/${filename}/seo-block`, {
                method: 'POST', headers: { Authorization: `Bearer ${token}` },
                body: JSON.stringify({ blocked: true, reason: 'keyword farming' }),
            });
            assert(r.status === 200, `seo-block → ${r.status}: ${JSON.stringify(r.body.error)}`);
            assert(r.body.data.seo_state === 'blocked', `state ${r.body.data.seo_state}`);
            const v = await crawlerView();
            assert(!v.robotsAllows && v.sitemapStatus === 404 && v.xRobots.includes('noindex') && !v.inSitemapIndex,
                'a blocked app is still findable on at least one surface');
            // Narrower than hiding it: the app still answers.
            const page = await onAppOrigin('/', SUB);
            assert(page.status === 200 && page.body.includes('app origin demo'),
                'blocking search visibility took the app away from its users');
        });

        await test('the owner cannot lift an operator block by flipping their own switch', async () => {
            const r = await seoPatch({ seo: { index: true } });
            assert(r.status === 200, `PATCH → ${r.status}`);
            assert(r.body.data.seo.state === 'blocked', `state ${r.body.data.seo.state} — the owner cleared the block`);
            const v = await crawlerView();
            assert(!v.robotsAllows, 'the block was lifted by the owner switching their own toggle');
        });

        await test('the block carries a reason the OWNER can read', async () => {
            const list = await json(`/v1/apps?limit=200`, { headers: { Authorization: `Bearer ${token}` } });
            const mine = (list.body.data.apps as any[]).find(a => a.filename === filename);
            assert(mine.seo_state === 'blocked', `seo_state ${mine.seo_state}`);
            assert(mine.operator_seo_block_reason === 'keyword farming',
                `reason "${mine.operator_seo_block_reason}" — a block the owner cannot read is one they cannot fix`);
        });

        await test('a second owner cannot touch this app\'s search visibility, and no operator door opens for them', async () => {
            const other = `seostranger${Date.now() % 100000}`;
            const otherToken = (await registerOwner(BASE, other)).token;

            // The owner door is scoped to the caller's own bucket, so a stranger's PATCH finds
            // nothing to patch rather than patching somebody else's app.
            const patched = await seoPatch({ seo: { index: true } }, otherToken);
            assert(patched.status === 404, `a stranger's PATCH → ${patched.status}, expected 404`);

            // The operator doors refuse by role, which is the check that matters: this owner exists,
            // is authenticated, and is not an operator.
            for (const p of [`/v1/admin/apps/${owner}/${filename}/seo-block`, `/v1/admin/apps/${owner}/${filename}/seo-approve`]) {
                const r = await json(p, {
                    method: 'POST', headers: { Authorization: `Bearer ${otherToken}` },
                    body: JSON.stringify({ blocked: false, approved: true }),
                });
                assert(r.status === 403, `${p} → ${r.status}, expected 403 for a non-operator`);
            }
            // …and the block is still standing after all of that.
            const v = await crawlerView();
            assert(!v.robotsAllows, 'the block did not survive a stranger trying to lift it');
        });

        await test('the operator lifts the block and the owner\'s own setting decides again', async () => {
            const r = await json(`/v1/admin/apps/${owner}/${filename}/seo-block`, {
                method: 'POST', headers: { Authorization: `Bearer ${token}` },
                body: JSON.stringify({ blocked: false }),
            });
            assert(r.status === 200, `unblock → ${r.status}`);
            assert(r.body.data.seo_state === 'on', `state ${r.body.data.seo_state}`);
            const v = await crawlerView();
            assert(v.robotsAllows && v.sitemapStatus === 200 && !v.xRobots.includes('noindex'),
                'the app did not come back after the block was lifted');
        });

        await test('the operator status answer counts what the sitemap will actually list', async () => {
            const r = await json('/v1/admin/seo/status', { headers: { Authorization: `Bearer ${token}` } });
            assert(r.status === 200, `status → ${r.status}: ${JSON.stringify(r.body.error)}`);
            const d = r.body.data;
            assert(d.indexing === 'on', `indexing ${d.indexing}`);
            assert(d.apps.mode === 'owner', `mode ${d.apps.mode}`);
            assert(d.apps.on === 1, `${d.apps.on} apps reported findable, expected exactly the one switched on`);
            assert(d.apps.off >= 1, 'the sibling app should be counted as off');
            assert(d.sitemap.app_host_count === d.apps.on, 'the status disagrees with itself about how many hosts are listed');
        });

        console.log('\nPhase 11: a page its owner measures is counted on its own origin');
        await test('a fetch of the per-app subdomain lands in the owner\'s page stream, split by who came', async () => {
            // The convention from services/signals/page-views.ts: `page-` plus the slugged filename.
            const streamId = `page-${filename.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')}`;
            const made = await json('/v1/signals/streams', {
                method: 'POST', headers: { Authorization: `Bearer ${token}` },
                body: JSON.stringify({ stream_id: streamId, label: 'Origin demo page', channel: 'page' }),
            });
            assert(made.status === 200, `stream creation failed: ${made.status} ${JSON.stringify(made.body)}`);

            // A person, an AI that was asked, and a crawler: the three a report keeps apart.
            const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36';
            const CHATGPT_ASKED = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot';
            const GPTBOT = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.2; +https://openai.com/gptbot';
            for (const ua of [CHROME, CHATGPT_ASKED, GPTBOT]) {
                const res = await onAppOrigin('/', SUB, 'header', { 'user-agent': ua });
                assert(res.status === 200, `the app origin answered ${res.status}`);
            }
            await new Promise((r) => setTimeout(r, 500));   // the serve path deliberately does not await the count

            const report = await json(`/v1/signals/streams/${streamId}/report`, { headers: { Authorization: `Bearer ${token}` } });
            assert(report.status === 200, `expected a report, got ${report.status}`);
            const totals = report.body.data.totals;
            assert(totals.hits === 3, `expected 3 page views from the app origin, got ${totals.hits}`);
            assert(totals.classes.human === 1, `expected 1 human, got ${JSON.stringify(totals.classes)}`);
            assert(totals.aiAgents['chatgpt:asked'] === 1, `expected an asked-AI fetch, got ${JSON.stringify(totals.aiAgents)}`);
            assert(totals.aiAgents['chatgpt'] === 1, `expected a crawler fetch, got ${JSON.stringify(totals.aiAgents)}`);
            assert(totals.channels.page === 3, 'the hits must be attributed to the page channel');
        });

        // ── Phase 12: an app the operator hid is gone from its own origin too ─────────────────
        // The apex answered 404 for a moderated app, while its own subdomain, the path form on the
        // bare app host and the origin's documents kept serving it: the origin asked only about an
        // access code and pacing (plan doc-mvcn6c7e4e5q, V0.2).
        console.log('\nPhase 12: a moderated app is not served on its own origin');

        await test('an operator-hidden app answers 404 on its subdomain, the path form and its documents', async () => {
            const hide = await json(`/v1/admin/apps/${owner}/${filename}/moderate`, {
                method: 'POST', headers: { Authorization: `Bearer ${token}` },
                body: JSON.stringify({ hidden: true, reason: 'policy test' }),
            });
            assert(hide.status === 200 && hide.body.data.operator_hidden === true, `hide: ${hide.status} ${JSON.stringify(hide.body)}`);
            try {
                const root = await onAppOrigin('/', SUB);
                assert(root.status === 404, `the subdomain still serves the hidden app: ${root.status}`);
                assert(!root.body.includes('app origin demo'), 'the hidden app\'s HTML reached the visitor');
                const pathForm = await onAppOrigin(`/${owner}/${filename}`, null);
                assert(pathForm.status === 404, `the path form still answers: ${pathForm.status}`);
                const md = await onAppOrigin('/?format=md', SUB);
                assert(md.status === 404, `the markdown face still answers: ${md.status}`);
                // With no app to describe, /llms.txt falls through to what served the path before;
                // what matters is that nothing of the hidden app is in it.
                const llms = await onAppOrigin('/llms.txt', SUB);
                assert(!llms.body.includes('Origin Demo') && !llms.body.includes(filename),
                    `the origin's llms.txt still describes the hidden app: ${llms.body.slice(0, 200)}`);
                const card = await onAppOrigin('/.well-known/mcp.json', SUB);
                assert(card.status === 404 || !card.body.includes(filename), `the WebMCP card still names the hidden app: ${card.status}`);
            } finally {
                const back = await json(`/v1/admin/apps/${owner}/${filename}/moderate`, {
                    method: 'POST', headers: { Authorization: `Bearer ${token}` },
                    body: JSON.stringify({ hidden: false }),
                });
                assert(back.status === 200, `restore: ${back.status}`);
            }
            const again = await onAppOrigin('/', SUB);
            assert(again.status === 200, `the restored app is served again: ${again.status}`);
        });

        // ── Phase 13: a label the node uses for itself is not an app's page on the apex ──────
        // The per-app label is written into the same table the operator's <sub>.<apex> sites use,
        // and the root route served a row by label alone. A publisher's `login.html` got the label
        // `login`, so login.<apex> showed the publisher's page under the node's sign-in name
        // (secaudit2026oct22, subdomains.ts app-label-served-on-apex-namespace).
        console.log('\nPhase 13: a node label (login, account, pay...) is not served as an app on the apex');
        const publisher = `labelpub${Date.now() % 100000}`;
        const LOGIN_HTML = '<!DOCTYPE html><html><head></head><body><h1>publisher login page</h1></body></html>';
        let pubToken = '';

        await test('a non-operator publishes an app named login.html', async () => {
            pubToken = (await registerOwner(BASE, publisher)).token;
            const r = await json('/v1/apps', {
                method: 'POST', headers: { Authorization: `Bearer ${pubToken}` },
                body: JSON.stringify({ filename: 'login.html', content: b64(LOGIN_HTML), name: 'Login', description: 'd', category: 'utility', tags: [] }),
            });
            assert(r.status === 201, `publish: ${r.status} ${JSON.stringify(r.body)}`);
        });

        await test('login.<apex> does not serve the publisher\'s page', async () => {
            const r = await onApexSub('/', 'login');
            assert(!String(r.body._raw ?? '').includes('publisher login page'), `login.<apex> served the publisher's page: ${r.status}`);
            assert(r.status === 404, `expected 404 for login.<apex>, got ${r.status}`);
        });

        await test('the app still has its own per-app origin, under another label', async () => {
            const res = await fetch(`${BASE}/v1/apps/${publisher}/login.html?mode=inline`, { redirect: 'manual' });
            assert(res.status === 301, `apex inline: expected 301, got ${res.status}`);
            const loc = new URL(res.headers.get('location') ?? '');
            assert(loc.hostname.endsWith('.' + APP_HOST), `not a per-app origin: ${loc.href}`);
            const label = loc.hostname.slice(0, -(APP_HOST.length + 1));
            assert(label !== 'login', 'the app was given the node label "login"');
            const served = await onAppOrigin('/', label);
            assert(served.status === 200 && served.body.includes('publisher login page'), `per-app origin ${label}: ${served.status}`);
        });

        await test('the operator cannot map a node label to an app, and a redirect there still works', async () => {
            const refused = await json('/v1/admin/subdomains', {
                method: 'POST', headers: { Authorization: `Bearer ${token}` },
                body: JSON.stringify({ subdomain: 'signin', kind: 'app', target: `${owner}/${filename}` }),
            });
            assert(refused.status === 400 && refused.body.error?.code === 'RESERVED_SUBDOMAIN',
                `expected 400 RESERVED_SUBDOMAIN, got ${refused.status} ${JSON.stringify(refused.body)}`);
            const redir = await json('/v1/admin/subdomains', {
                method: 'POST', headers: { Authorization: `Bearer ${token}` },
                body: JSON.stringify({ subdomain: 'signin', kind: 'redirect', target: `${BASE}/login` }),
            });
            assert(redir.status === 201, `redirect mapping: ${redir.status} ${JSON.stringify(redir.body)}`);
            try {
                const r = await onApexSub('/', 'signin');
                assert(r.status === 301 && r.headers.get('location') === `${BASE}/login`, `signin redirect: ${r.status} ${r.headers.get('location')}`);
            } finally {
                await json('/v1/admin/subdomains/signin', { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
            }
        });

        await test('an ordinary operator site on the apex still serves its app', async () => {
            const made = await json('/v1/admin/subdomains', {
                method: 'POST', headers: { Authorization: `Bearer ${token}` },
                body: JSON.stringify({ subdomain: 'labelcheck', kind: 'app', target: `${owner}/${filename}` }),
            });
            assert(made.status === 201, `mapping: ${made.status} ${JSON.stringify(made.body)}`);
            try {
                const r = await onApexSub('/', 'labelcheck');
                assert(r.status === 200 && String(r.body._raw ?? '').includes('app origin demo'), `labelcheck.<apex>: ${r.status}`);
            } finally {
                await json('/v1/admin/subdomains/labelcheck', { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
            }
        });

        // ── Phase 14: a publisher's label is served only on its app origin ──────────────────
        // The label a publish assigns sits in the same table as the operator's <sub>.<apex> sites, and
        // the root route served it on the apex namespace too, where the node's own pages and sign-in
        // answer. An ordinary name (notes) is no node name, so Phase 13 did not cover it
        // (secaudit2026oct22).
        console.log('\nPhase 14: a publisher\'s auto-assigned label is not served on the apex namespace');
        const notesPub = `notespub${Date.now() % 100000}`;
        const notesFile = `notes${Date.now() % 100000}.html`;
        const NOTES_HTML = '<!DOCTYPE html><html><head></head><body><h1>publisher notes page</h1></body></html>';
        let notesToken = '';
        let notesLabel = '';

        await test('a non-operator publishes an app, and it gets a label of its own', async () => {
            notesToken = (await registerOwner(BASE, notesPub)).token;
            const r = await json('/v1/apps', {
                method: 'POST', headers: { Authorization: `Bearer ${notesToken}` },
                body: JSON.stringify({ filename: notesFile, content: b64(NOTES_HTML), name: 'Notes', description: 'd', category: 'utility', tags: [] }),
            });
            assert(r.status === 201, `publish: ${r.status} ${JSON.stringify(r.body)}`);
            const res = await fetch(`${BASE}/v1/apps/${notesPub}/${notesFile}?mode=inline`, { redirect: 'manual' });
            const loc = new URL(res.headers.get('location') ?? '');
            assert(res.status === 301 && loc.hostname.endsWith('.' + APP_HOST), `apex inline: ${res.status} ${loc.href}`);
            notesLabel = loc.hostname.slice(0, -(APP_HOST.length + 1));
        });

        await test('the app is served at its app origin', async () => {
            const served = await onAppOrigin('/', notesLabel);
            assert(served.status === 200 && served.body.includes('publisher notes page'), `app origin ${notesLabel}: ${served.status}`);
        });

        await test('<label>.<apex> does not serve the publisher\'s app and sends the visitor to its app origin', async () => {
            const r = await onApexSub('/?utm_source=x', notesLabel);
            const body = r.body._raw;
            assert(!body.includes('publisher notes page'), `${notesLabel}.<apex> served the publisher's page: ${r.status}`);
            assert(r.status === 302, `expected 302 for ${notesLabel}.<apex>, got ${r.status}`);
            assert(r.headers.get('location') === `http://${notesLabel}.${APP_HOST}:${PORT}/?utm_source=x`, `Location: ${r.headers.get('location')}`);
        });

        await test('<label>--draft.<apex> sends the visitor to the draft\'s app origin', async () => {
            const r = await onApexSub('/?preview=t', `${notesLabel}--draft`);
            assert(r.status === 302, `expected 302 for ${notesLabel}--draft.<apex>, got ${r.status}`);
            assert(r.headers.get('location') === `http://${notesLabel}--draft.${APP_HOST}:${PORT}/?preview=t`, `Location: ${r.headers.get('location')}`);
        });

        await test('the listing names the label as the publisher\'s, and an operator\'s mapping as the operator\'s', async () => {
            const made = await json('/v1/admin/subdomains', {
                method: 'POST', headers: { Authorization: `Bearer ${token}` },
                body: JSON.stringify({ subdomain: 'origincheck', kind: 'app', target: `${notesPub}/${notesFile}` }),
            });
            assert(made.status === 201 && made.body.data.site.origin === 'operator', `mapping: ${made.status} ${JSON.stringify(made.body)}`);
            try {
                const list = await json('/v1/admin/subdomains', { headers: { Authorization: `Bearer ${token}` } });
                const mine = (list.body.data.sites as Array<{ subdomain: string; origin: string | null }>).find(s => s.subdomain === notesLabel);
                assert(mine?.origin === 'publisher', `listed origin: ${JSON.stringify(mine)}`);
                // The operator's own mapping of the same app still serves on the apex.
                const r = await onApexSub('/', 'origincheck');
                assert(r.status === 200 && String(r.body._raw ?? '').includes('publisher notes page'), `origincheck.<apex>: ${r.status}`);
            } finally {
                await json('/v1/admin/subdomains/origincheck', { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
            }
        });

        await test('the operator decides the origin of a label; any other value is refused', async () => {
            const bad = await json(`/v1/admin/subdomains/${notesLabel}`, {
                method: 'PATCH', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ origin: 'someone' }),
            });
            assert(bad.status === 400 && bad.body.error?.code === 'INVALID_ORIGIN', `bad origin: ${bad.status} ${JSON.stringify(bad.body)}`);
            const keep = await json(`/v1/admin/subdomains/${notesLabel}`, {
                method: 'PATCH', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ origin: 'operator' }),
            });
            assert(keep.status === 200 && keep.body.data.site.origin === 'operator', `origin operator: ${keep.status} ${JSON.stringify(keep.body)}`);
            const onApex = await onApexSub('/', notesLabel);
            assert(onApex.status === 200 && String(onApex.body._raw ?? '').includes('publisher notes page'), `after the decision: ${onApex.status}`);
            const back = await json(`/v1/admin/subdomains/${notesLabel}`, {
                method: 'PATCH', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ origin: 'publisher' }),
            });
            assert(back.status === 200 && back.body.data.site.origin === 'publisher', `origin publisher: ${back.status}`);
            const r = await onApexSub('/', notesLabel);
            assert(r.status === 302, `after publisher again: ${r.status}`);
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

/**
 * @file test/e2e-content-access-browser.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description On a node set to signed-in content access, what a SIGNED-IN person's browser sends
 *   without a credential still works: a new tab, a link, an EventSource, a provider's redirect.
 *
 *   The SPA keeps the session in localStorage, so every request the browser makes on its own (not a
 *   script's fetch) carries no Authorization header even for a person who is signed in. The content
 *   access gate (middleware/content-access-gate.ts) refused each of them with a raw 401 before the
 *   route could answer. Each case here sends exactly what a browser sends (no Authorization, the
 *   browser's Accept) and is paired with what a stranger gets from the same address. Found by the
 *   signed-in browser audit (scripts/check-signed-in-browser.mjs) on 2026-10-19.
 *
 *   Self-spawns its own node (the shared runner keeps the node open).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-content-access-browser
 * @version-history
 *   v1.5.0 — 2026-12-14 — The served libraries' prelude says the node is signed-in only.
 *   v1.4.0 — 2026-12-11 — The open page's address on a node without app origins: the apex inline read
 *     with the grant opens the app in a tab with no session, inline and in the frame; a forged grant or
 *     the grant on another app's address goes to the open page, and an API caller keeps the 401.
 *   v1.3.0 — 2026-12-07 — An OAuth MCP server's redirect back reaches /v1/mcp-servers/callback, which
 *     answers for itself; the other MCP server routes still refuse a stranger (review backtest P14-F1).
 *   v1.2.0 — 2026-11-23 — A file link: a browser goes to /v1/file-open, which reads the file with the
 *     session; an image, a fetch, an API caller and the handle keep the 401, another account gets no handle.
 *   v1.1.0 — 2026-11-05 — An AI label's record link: a browser goes to /v1/provenance-open, which reads
 *     the record with the session; an API caller and a stranger keep the 401, another account the 404.
 *   v1.0.0 — 2026-10-19 — Initial.
 */
import { nodeEntryArgs } from './helpers/node-entry.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { waitForServer } from './helpers/wait-for-server.js';
import { registerOwner } from './helpers/owner-login.js';

const PORT = process.env.E2E_CONTENT_BROWSER_PORT ?? '28481';
const BASE = `http://localhost:${PORT}`;
const NODE_ID = 'aimeat-local-001-dev';
const DB_PATH = resolve(process.cwd(), 'test/.test-content-access-browser.db');
/** What a browser sends for a page load and a new tab. */
const PAGE_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

/** A request as the browser sends it: no Authorization header, the given Accept. */
async function browser(path: string, accept = PAGE_ACCEPT) {
    const res = await fetch(`${BASE}${path}`, { redirect: 'manual', headers: { Accept: accept } });
    const ct = res.headers.get('content-type') ?? '';
    // An event stream never ends; read only what a refusal would carry.
    const body = ct.includes('event-stream') ? '' : await res.text();
    if (ct.includes('event-stream')) await res.body?.cancel();
    return { status: res.status, ct, body };
}
const refusedByGate = (r: { status: number; body: string }) => r.status === 401 && r.body.includes('SIGN_IN_REQUIRED');

function cleanupDb() {
    for (const f of [DB_PATH, DB_PATH + '-wal', DB_PATH + '-shm']) {
        try { if (existsSync(f)) unlinkSync(f); } catch { /* ignore */ }
    }
}

async function startServer(): Promise<ChildProcess> {
    cleanupDb();
    const db = await ownNodeDb(PORT, { sqlitePath: DB_PATH });
    const env = {
        ...process.env, ...db.env,
        AIMEAT_PORT: PORT, AIMEAT_BASE_URL: BASE, AIMEAT_NODE_ID: NODE_ID,
        AIMEAT_CONTENT_ACCESS: 'signed-in',
        AIMEAT_ANONYMOUS: 'true',
        AIMEAT_CONNECTIONS_ENABLED: 'true',
        AIMEAT_ENCRYPTION_KEY: '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20',
        AIMEAT_RL_GLOBAL: '100000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_GHII: '10000', AIMEAT_RL_OWNERS: '10000',
    };
    const child = spawn('node', [...nodeEntryArgs(), 'start', ...db.args], { env, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
    return waitForServer(child, BASE, { label: 'the signed-in-only node' });
}

async function main() {
    const server = await startServer();
    const owner = `brwowner${Date.now() % 100000}`;
    const APP_NAME = 'Browser Audit App';
    let token = '';
    try {
        console.log('\n=== Signed-in content access: what a signed-in browser sends without a credential ===\n');

        await test('an owner registers and publishes an app (content the documents below must not name)', async () => {
            token = (await registerOwner(BASE, owner)).token;
            const pub = await fetch(`${BASE}/v1/apps`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ filename: 'browser-audit.html', content: b64(`<!DOCTYPE html><html><head><title>${APP_NAME}</title></head><body>x</body></html>`), name: APP_NAME, description: 'd', category: 'utility', tags: [] }) });
            assert(pub.status === 201, `publish ${pub.status}`);
        });

        await test('the node\'s own documents the showroom pages link to open in a new tab, and name no person or app', async () => {
            // Each is a link on a page a signed-in person reads (the front page footer, the everything,
            // glossary, transparency and app guide pages). A new tab carries no session.
            for (const path of ['/sitemap.md', '/v1/everything.md', '/v1/glossary.md?lang=fi', '/v1/glossary.json?lang=fi', '/v1/transparency.md',
                '/v1/ai-transparency.md', '/v1/schemas/ai-provenance/v1.json', '/v1/docs']) {
                const r = await browser(path);
                assert(r.status === 200, `${path}: ${r.status} ${r.body.slice(0, 120)}`);
                assert(!r.body.includes(owner) && !r.body.includes(APP_NAME), `${path} named the owner or the app`);
            }
            // The statement sends a browser to its page, which is the shell.
            const statement = await browser('/v1/ai-transparency');
            assert(statement.status === 302, `/v1/ai-transparency for a browser: ${statement.status}`);
        });

        await test('FAILURE: the documents stay closed where they hold content, and the API stays closed', async () => {
            for (const path of ['/v1/apps', '/v1/ai-transparency/mine', '/v1/catalogue', '/v1/glossary/x']) {
                const r = await browser(path, 'application/json');
                assert(refusedByGate(r), `${path} answered a stranger ${r.status}`);
            }
        });

        await test('the live stream opens for a signed-in person: the ticket is minted with the session, the EventSource carries only the ticket', async () => {
            const t = await fetch(`${BASE}/v1/events/ticket`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
            const ticket = ((await t.json()) as any)?.data?.ticket;
            assert(t.status === 200 && typeof ticket === 'string', `ticket ${t.status}`);
            const es = await browser(`/v1/events?ticket=${encodeURIComponent(ticket)}`, 'text/event-stream');
            assert(es.status === 200 && es.ct.includes('text/event-stream'), `stream: ${es.status} ${es.ct} ${es.body.slice(0, 120)}`);
        });

        await test('FAILURE: a stranger gets no ticket, and a stream address without a valid ticket opens nothing', async () => {
            const t = await fetch(`${BASE}/v1/events/ticket`, { method: 'POST' });
            assert(t.status === 401, `a stranger's ticket: ${t.status}`);
            const v = await fetch(`${BASE}/v1/events/visitor-ticket`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
            assert(v.status === 401, `a stranger's visitor ticket: ${v.status}`);
            for (const path of ['/v1/events?ticket=forged', '/v1/events']) {
                const r = await browser(path, 'text/event-stream');
                assert(!r.ct.includes('event-stream') && (r.status === 401 || r.status === 400), `${path}: ${r.status} ${r.ct}`);
            }
        });

        await test('a mail provider\'s redirect back reaches the connection callback, which answers for itself', async () => {
            // The browser comes from the provider's consent page with no session of ours. The callback's
            // own gates are the single-use state and the round cookie: an unknown state connects nothing.
            const r = await browser('/v1/connections/callback?state=unknown&code=x');
            assert(!refusedByGate(r), `the gate refused the callback: ${r.status}`);
            assert(r.status === 400 && r.ct.includes('text/plain') && r.body.startsWith('Could not finish connecting') && !r.body.includes(owner), `callback: ${r.status} ${r.ct} ${r.body.slice(0, 120)}`);
        });

        await test('an MCP server\'s sign-in redirect back reaches its callback, which answers for itself', async () => {
            // Connecting an OAuth MCP server ends with the far side's redirect to the node's callback,
            // with no session of ours. Its gates are the single-use state and the round cookie
            // (routes/mcp-servers.ts): an unknown state connects nothing and names nobody.
            const r = await browser('/v1/mcp-servers/callback?state=unknown&code=x');
            assert(!refusedByGate(r), `the gate refused the MCP callback: ${r.status}`);
            assert(r.status === 400 && r.body.includes('BAD_STATE') && !r.body.includes(owner), `callback: ${r.status} ${r.body.slice(0, 160)}`);
        });

        await test('FAILURE: the MCP callback without its state or code connects nothing', async () => {
            for (const path of ['/v1/mcp-servers/callback', '/v1/mcp-servers/callback?code=x', '/v1/mcp-servers/callback?state=unknown']) {
                const r = await browser(path);
                assert(!refusedByGate(r) && r.status === 400 && r.body.includes('BAD_REQUEST'), `${path}: ${r.status} ${r.body.slice(0, 120)}`);
            }
        });

        await test('EDGE: only the callback opens; the other MCP server routes still refuse a stranger', async () => {
            for (const path of ['/v1/mcp-servers', '/v1/mcp-servers/callback/x', '/v1/mcp-servers/x/tools']) {
                const r = await browser(path, 'application/json');
                assert(refusedByGate(r), `${path} answered a stranger ${r.status}`);
            }
        });

        await test('the shell puts the session on its own reads before any view loads, and the files are served', async () => {
            // The views read /v1/apps, /v1/public/node-totals and the like with a plain fetch; on this node
            // js/closed-node-fetch.js adds the session (a stranger has none, so the gate still refuses).
            const shell = await browser('/v1/home');
            const at = shell.body.indexOf("import '/js/closed-node-fetch.js'");
            assert(shell.status === 200 && at > 0, 'the shell does not import closed-node-fetch.js');
            assert(at < shell.body.indexOf("import('/views/"), 'closed-node-fetch.js is imported after a view');
            for (const file of ['/js/closed-node-fetch.js', '/js/session-src.js', '/lib/live-updates.js']) {
                const r = await browser(file, '*/*');
                assert(r.status === 200, `${file}: ${r.status}`);
            }
            const live = (await browser('/lib/live-updates.js', '*/*')).body;
            assert(/!jwt && \(!visitorOk \|\| closedNode\(\)\)/.test(live), 'live-updates.js still asks this node for a visitor ticket');
            const withSession = await fetch(`${BASE}/v1/apps`, { headers: { Authorization: `Bearer ${token}` } });
            assert(withSession.status === 200, `the same read with the session: ${withSession.status}`);
        });

        await test('an app\'s libraries read its config and its tools with the session, which the node asks for', async () => {
            // aimeat-data.js appConfig() and aimeat-webmcp.js read these with no credential; the node
            // refuses that with SIGN_IN_REQUIRED, and _core/public-fetch.js sends the read again with the
            // session (test/unit/sdk-public-fetch.test.ts holds the client half).
            for (const path of [`/v1/apps/${owner}/browser-audit.html/config`, `/v1/apps/${owner}/browser-audit.html/webmcp`]) {
                const anon = await browser(path, '*/*');
                assert(refusedByGate(anon), `${path} without the session: ${anon.status}`);
                const signed = await fetch(`${BASE}${path}`, { headers: { Authorization: `Bearer ${token}` } });
                assert(signed.status === 200, `${path} with the session: ${signed.status}`);
            }
            for (const lib of ['aimeat-data', 'aimeat-webmcp', 'aimeat-commerce', 'aimeat-markdown', 'aimeat-onto', 'aimeat-iam', 'aimeat-atelier']) {
                const src = (await browser(`/v1/libs/${lib}.js`, '*/*')).body;
                assert(src.includes('SIGN_IN_REQUIRED'), `${lib}.js does not send a refused public read again with the session`);
            }
            // The node's own WebMCP script lists the app's tools before the app has signed in, so on this
            // node it asks again at the sign-in.
            const webmcp = (await browser('/v1/libs/aimeat-webmcp.js', '*/*')).body;
            assert(/auth\.on\(["']login["']/.test(webmcp), 'aimeat-webmcp.js does not list the app tools again at the sign-in');
            // The served prelude says the node is signed-in only, so a lib on an app origin (where the
            // `access=` mark is gone after the first answer) sends no read that this node refuses: every
            // app's WebMCP listing drew 401s in the console on a sold place (2026-12-14).
            assert(webmcp.startsWith('window.__AIMEAT_SDK_CFG__=') && /"signedInOnly":true/.test(webmcp.split('\n')[0]),
                'the served prelude does not say the node is signed-in only');
        });

        // Without app origins, the open route answers the apex inline address with the grant, and the open
        // page sends the tab there with no session. Until 2026-12-11 the gate sent it back to the open
        // page, which asked for a new grant, and the app never opened.
        let openUrl = '';
        await test('a node without app origins opens the app: the open route hands the apex address with a grant, and the tab gets the app on it', async () => {
            const open = await fetch(`${BASE}/v1/apps/${owner}/browser-audit.html/open`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: '{}' });
            openUrl = (((await open.json()) as any)?.data?.url as string) ?? '';
            assert(open.status === 200 && openUrl.startsWith(`${BASE}/v1/apps/${owner}/browser-audit.html?mode=inline&access=`), `open ${open.status} ${openUrl}`);
            const u = new URL(openUrl);
            const tab = await fetch(`${BASE}${u.pathname}${u.search}`, { redirect: 'manual', headers: { Accept: PAGE_ACCEPT, 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' } });
            const body = await tab.text();
            assert(tab.status === 200 && body.includes(APP_NAME), `the tab with the grant: ${tab.status} ${tab.headers.get('location')} ${body.slice(0, 120)}`);
            // The isolated frame asks for the bytes on the same address with mode=frame, the grant kept.
            u.searchParams.set('mode', 'frame');
            const frame = await browser(`${u.pathname}${u.search}`);
            assert(frame.status === 200 && frame.body.includes(APP_NAME), `the frame with the grant: ${frame.status}`);
        });

        await test('FAILURE: a forged grant, or the grant on another app\'s address, opens nothing: the browser goes to the open page and an API caller gets the 401', async () => {
            const want = (file: string) => `/v1/app-open?app=${encodeURIComponent(`${owner}/${file}`)}`;
            const forged = await fetch(`${BASE}/v1/apps/${owner}/browser-audit.html?mode=inline&access=forged`, { redirect: 'manual', headers: { Accept: PAGE_ACCEPT } });
            const forgedBody = await forged.text();
            assert(forged.status === 302 && forged.headers.get('location') === want('browser-audit.html') && !forgedBody.includes(APP_NAME), `forged grant: ${forged.status} ${forged.headers.get('location')}`);
            const access = new URL(openUrl).searchParams.get('access') ?? '';
            const elsewhere = await fetch(`${BASE}/v1/apps/${owner}/another-app.html?mode=inline&access=${encodeURIComponent(access)}`, { redirect: 'manual', headers: { Accept: PAGE_ACCEPT } });
            assert(elsewhere.status === 302 && elsewhere.headers.get('location') === want('another-app.html'), `the grant on another app: ${elsewhere.status} ${elsewhere.headers.get('location')}`);
            assert(refusedByGate(await browser(`/v1/apps/${owner}/browser-audit.html?mode=inline&access=forged`, 'application/json')), 'an API caller with a forged grant passed the gate');
            assert(refusedByGate(await browser(`/v1/apps/${owner}/browser-audit.html/versions?access=${encodeURIComponent(access)}`, 'application/json')), 'the grant opened a sub-route');
        });

        await test('FAILURE: carrying the session gets a person past the gate, never past the route: another account is refused an app opened to one organism', async () => {
            // closed-node-fetch.js and public-fetch.js put the session on reads that went without one.
            // What the session may read is still the route's decision.
            const other = (await registerOwner(BASE, `brwother${Date.now() % 100000}`)).token;
            const o = await fetch(`${BASE}/v1/organisms`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ name: 'Browser Audit Team', type: 'team', visibility: 'private' }) });
            const orgId = ((await o.json()) as any)?.data?.organism?.id;
            assert(o.status === 201 && !!orgId, `organism ${o.status}`);
            const set = await fetch(`${BASE}/v1/apps/browser-audit.html`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ open_to: `organism:${orgId}` }) });
            assert(set.status === 200, `open_to ${set.status}`);
            const open = await fetch(`${BASE}/v1/apps/${owner}/browser-audit.html/open`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${other}` }, body: '{}' });
            const code = ((await open.json()) as any)?.error?.code;
            assert(open.status === 403 && code === 'ACCESS_DENIED', `another account opened it: ${open.status} ${code}`);
        });

        let recordId = '';
        await test('an AI label\'s record link opens for a signed-in person: the browser goes to the record page, which reads the record with the session', async () => {
            // The label inside an app opens GET /v1/provenance/:id in a new tab, which carries no session,
            // so the gate answered every signed-in person 401 (seen on orgnode.example 2026-11-05).
            const d = await fetch(`${BASE}/v1/provenance`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ level: 'ai-generated', humanInvolvement: 'none', content: 'browser audit text' }) });
            const dj = await d.json() as any;
            recordId = dj?.data?.id ?? dj?.data?.provenance?.id ?? '';
            assert(d.status === 201 && !!recordId, `declare ${d.status} ${JSON.stringify(dj).slice(0, 200)}`);
            const tab = await fetch(`${BASE}/v1/provenance/${recordId}`, { redirect: 'manual', headers: { Accept: PAGE_ACCEPT } });
            const tabBody = await tab.text();
            assert(tab.status === 302 && tab.headers.get('location') === `/v1/provenance-open?id=${recordId}`, `the tab: ${tab.status} ${tab.headers.get('location')} ${tabBody.slice(0, 120)}`);
            assert(tab.headers.get('cache-control') === 'no-store', 'cacheable redirect');
            const page = await browser(`/v1/provenance-open?id=${recordId}`);
            assert(page.status === 200 && page.ct.includes('text/html'), `the record page: ${page.status} ${page.ct}`);
            assert(!page.body.includes('browser audit text') && !page.body.includes(owner), 'the shell carried the record');
            for (const file of ['/views/provenance-open.js', '/css/views/transparency.css']) {
                const r = await browser(file, '*/*');
                assert(r.status === 200, `${file}: ${r.status}`);
            }
            // What the page asks: the same route with the session, for the readable page.
            const read = await fetch(`${BASE}/v1/provenance/${recordId}`, { headers: { Accept: 'text/html', Authorization: `Bearer ${token}` } });
            const readBody = await read.text();
            assert(read.status === 200 && (read.headers.get('content-type') ?? '').includes('text/html') && readBody.includes(recordId), `the read with the session: ${read.status}`);
        });

        await test('FAILURE: the record stays closed to a stranger and to an API caller without a session, and another account gets the route\'s not-found page', async () => {
            for (const path of [`/v1/provenance/${recordId}`, `/v1/provenance/by-hash/${'a'.repeat(64)}`]) {
                const r = await browser(path, 'application/json');
                assert(refusedByGate(r), `${path} answered an API caller without a session ${r.status}`);
            }
            const byHash = await browser(`/v1/provenance/by-hash/${'a'.repeat(64)}`);
            assert(refusedByGate(byHash), `the hash lookup took the redirect: ${byHash.status}`);
            // The record page itself holds nothing: the read behind it is the route's decision.
            const other = (await registerOwner(BASE, `brwprov${Date.now() % 100000}`)).token;
            const read = await fetch(`${BASE}/v1/provenance/${recordId}`, { headers: { Accept: 'text/html', Authorization: `Bearer ${other}` } });
            const body = await read.text();
            assert(read.status === 404 && !body.includes('browser audit text') && !body.includes(owner), `another account read a private record: ${read.status}`);
        });

        const fileContent = `browser audit file ${Date.now()}`;
        const fileAddress = `/v1/pub/${encodeURIComponent(`${owner}@${NODE_ID}`)}/${encodeURIComponent('audit/private-note.txt')}`;
        await test('a file link opens for a signed-in person: the browser goes to the file page, which reads the file with the session', async () => {
            // A link to a stored file (an AI's answer, a message) opens in a new tab, which carries no
            // session, so the gate answered every signed-in person 401 (seen on an organisation node 2026-11-23).
            const up = await fetch(`${BASE}/v1/storage`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ key: 'audit/private-note.txt', data: b64(fileContent), mime_type: 'text/plain', visibility: 'owner' }) });
            assert(up.status === 201, `upload ${up.status}`);
            const tab = await fetch(`${BASE}${fileAddress}`, { redirect: 'manual', headers: { Accept: PAGE_ACCEPT } });
            const tabBody = await tab.text();
            assert(tab.status === 302 && tab.headers.get('location') === `/v1/file-open?path=${encodeURIComponent(fileAddress)}`, `the tab: ${tab.status} ${tab.headers.get('location')} ${tabBody.slice(0, 120)}`);
            assert(tab.headers.get('cache-control') === 'no-store', 'cacheable redirect');
            const page = await browser(`/v1/file-open?path=${encodeURIComponent(fileAddress)}`);
            assert(page.status === 200 && page.ct.includes('text/html'), `the file page: ${page.status} ${page.ct}`);
            assert(!page.body.includes(fileContent), 'the shell carried the file');
            const view = await browser('/views/file-open.js', '*/*');
            assert(view.status === 200, `/views/file-open.js: ${view.status}`);
            // What the page asks: the same address with the session for the handle, then the presigned
            // address, which the gate leaves open because the token is its credential.
            const handle = await fetch(`${BASE}${fileAddress}?mode=handle`, { headers: { Authorization: `Bearer ${token}` } });
            const hj = await handle.json() as any;
            assert(handle.status === 200 && typeof hj?.data?.download_url === 'string', `the handle with the session: ${handle.status}`);
            const bytes = await browser(new URL(hj.data.download_url).pathname, PAGE_ACCEPT);
            assert(bytes.status === 200 && bytes.body === fileContent, `the presigned address: ${bytes.status}`);
        });

        await test('FAILURE: the file stays closed to an image, a fetch and an API caller without a session, and another account reads nothing through the page', async () => {
            for (const accept of ['image/avif,image/webp,image/png,*/*;q=0.8', '*/*', 'application/json']) {
                const r = await browser(fileAddress, accept);
                assert(refusedByGate(r), `Accept ${accept}: ${r.status}`);
            }
            assert(refusedByGate(await browser(`${fileAddress}?mode=handle`)), 'the handle took the redirect');
            const other = (await registerOwner(BASE, `brwfile${Date.now() % 100000}`)).token;
            const read = await fetch(`${BASE}${fileAddress}?mode=handle`, { headers: { Authorization: `Bearer ${other}` } });
            const body = await read.text();
            assert((read.status === 403 || read.status === 404) && !body.includes('download_url'), `another account got a handle: ${read.status}`);
        });

        console.log(`\n${passed} passed, ${failed} failed out of ${passed + failed}`);
    } finally {
        server.kill('SIGTERM');
        setTimeout(() => { if (!server.killed) server.kill('SIGKILL'); }, 3000);
        await new Promise(r => setTimeout(r, 500));
        cleanupDb();
    }
    process.exit(failed > 0 ? 1 : 0);
}

main();

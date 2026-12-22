/**
 * @file e2e-app-shared-host.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for an app whose own address the operator switched off (security review portion 30).
 *   It opens on the shared app host (`apps.<apex>/<owner>/<file>`) with an opaque origin. The silent
 *   sign-in answers no page there, so Sign In did nothing, and a draft link opened the published app. The
 *   suite runs its own node with the app origin on and follows both to the end: the person signs in, the
 *   app writes with its grant, the person reads it and ends the grant; the draft link opens the draft, and
 *   the draft's token works on the draft side of the app's space.
 *   It also covers an authorize request with no app name, which the sign-in library sends when the silent
 *   sign-in gave no answer: the node takes the app served at the redirect's own address.
 *   Two walks hold the rule the page there stands on (src/middleware/shared-app-host.ts): what another
 *   account wrote, on every route that serves it, and every GET path of the contract, give the browser no
 *   document with the shared host's own origin; the first also on another app's own address.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=app-shared-host
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { assert, expectRefusal, finish, test } from './helpers/harness.js';
import { hostRequest } from './helpers/host-request.js';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { registerOwner } from './helpers/owner-login.js';

const PORT = Number(process.env.E2E_SHARED_HOST_PORT ?? 28577);
const BASE = `http://127.0.0.1:${PORT}`;
const APP_HOST = 'apps.shared.test';
const SHARED = `http://${APP_HOST}:${PORT}`;
const stamp = Date.now() % 1_000_000;
const FILE = 'quiet.html';

// Runtime assertions below check the HTTP contract at this untyped JSON boundary.
type Body = Record<string, any>;
interface Answer { status: number; body: Body; headers: Headers }
async function call(path: string, opts: { token?: string; body?: unknown; method?: string; origin?: string } = {}): Promise<Answer> {
    const res = await fetch(BASE + path, {
        method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'), redirect: 'manual',
        headers: { 'Content-Type': 'application/json', ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}), ...(opts.origin ? { Origin: opts.origin } : {}) },
        ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
        signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    let body: Body = { _raw: text };
    try { body = JSON.parse(text) as Body; } catch { /* a non-JSON body stays raw */ }
    return { status: res.status, body, headers: res.headers };
}
const show = (r: Answer) => `${r.status} ${JSON.stringify(r.body).slice(0, 400)}`;

/** What a browser sends when a person opens an address, and when a page loads its frame. */
const OPENS = { Accept: 'text/html', 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate' };
const IN_FRAME = { ...OPENS, 'Sec-Fetch-Dest': 'iframe' };
const onShared = (path: string, headers: Record<string, string> = { Accept: 'text/html' }) =>
    hostRequest(BASE, path, `${APP_HOST}:${PORT}`, { headers: { 'x-app-origin': '1', ...headers } });

/** One of the policies the browser enforces gives the document an opaque origin. */
const opaque = (r: { header(n: string): string | null }) => (r.header('content-security-policy') ?? '').split(', ')
    .some(p => /(^|; *)sandbox( |;|$)/.test(p) && !p.includes('allow-same-origin'));

/** Start the sign-in window's request as the page on the shared host does. suite-hygiene: tests the oauth round of an app grant. */
async function authorize(app: string, redirectUri: string, extra: Record<string, string> = {}) {
    const verifier = randomBytes(32).toString('base64url');
    const q = new URLSearchParams({
        ...(app ? { app } : {}), response_type: 'code', response_mode: 'web_message', scope: 'memory:read memory:write', redirect_uri: redirectUri,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', ...extra,
    });
    const res = await call(`/v1/app-grants/authorize?${q}`);
    const requestId = decodeURIComponent(/req=([^&]+)/.exec(res.headers.get('location') ?? '')?.[1] ?? '');
    return { res, requestId, verifier, redirectUri };
}
/** The person approves on the consent page, and the page exchanges the code. */
async function approve(started: Awaited<ReturnType<typeof authorize>>, token: string): Promise<Body> {
    assert(started.res.status === 302 && started.requestId, `authorize: ${show(started.res)}`);
    const con = await call('/v1/app-grants/authorize-consent', { token, body: { request_id: started.requestId } });
    assert(con.status === 200, `consent: ${show(con)}`);
    const code = new URL(con.body.data.redirect_url).searchParams.get('code');
    const tok = await call('/v1/app-grants/token', { origin: SHARED, body: { grant_type: 'authorization_code', code, code_verifier: started.verifier, redirect_uri: started.redirectUri } });
    assert(tok.status === 200 && tok.body.data.access_token, `exchange: ${show(tok)}`);
    return tok.body.data as Body;
}
const renew = (refresh_token: string, extra: object = {}) => call('/v1/app-grants/token', { origin: SHARED, body: { grant_type: 'refresh_token', refresh_token, ...extra } });
const spaceOf = (jwt: string): string | null => JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString()).app_space ?? null;

let node: ChildProcess | null = null;
let op = { name: '', token: '' }, a = { name: '', token: '' }, b = { name: '', token: '' };

async function startNode(): Promise<void> {
    const db = await ownNodeDb(String(PORT));
    node = spawn('node', [...nodeEntryArgs(), 'start', ...db.args, '--port', String(PORT)], {
        cwd: process.cwd(),
        env: {
            ...process.env, ...db.env,
            AIMEAT_PORT: String(PORT), AIMEAT_BASE_URL: BASE, AIMEAT_ADMIN_PASSWORD: 'shared-host-admin-pw', AIMEAT_ANONYMOUS: 'false',
            AIMEAT_APP_HOST: APP_HOST, AIMEAT_APP_ORIGIN_ENABLED: 'true',
            AIMEAT_RL_GLOBAL: '100000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_MEMORY: '10000', AIMEAT_RL_GHII: '10000', AIMEAT_RL_OWNERS: '10000',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    await waitForServer(node, BASE, { label: 'the shared app host node' });
}
async function stopNode(): Promise<void> {
    if (!node) return;
    const dying = node;
    node = null;
    dying.kill();
    await Promise.race([once(dying, 'exit'), new Promise(r => setTimeout(r, 15_000))]);
}
const publish = async (filename: string, words: string) => {
    const html = `<!doctype html><html><head><meta name="aimeat-scopes" content="memory:read memory:write"></head><body>${words}</body></html>`;
    const r = await call('/v1/apps', { token: a.token, body: { filename, name: filename, description: 'shared host e2e', content: Buffer.from(html, 'utf8').toString('base64') } });
    assert(r.status === 201, `publish ${filename}: ${show(r)}`);
};
const labelOf = async (filename: string): Promise<string> => {
    const sites = (await call('/v1/admin/subdomains', { token: op.token })).body.data.sites.filter((s: Body) => s.target === `${a.name}/${filename}`);
    assert(sites.length === 1, `one address for ${filename}: ${JSON.stringify(sites)}`);
    return sites[0].subdomain as string;
};

async function run(): Promise<void> {
    await startNode();
    console.log('\n=== AIMEAT shared app host E2E ===\n');

    await test('Setup: an operator, owner A with two apps, and B; the operator switches one app\'s address off', async () => {
        op = await registerOwner(BASE, `shop${stamp}`);
        a = await registerOwner(BASE, `sha${stamp}`);
        b = await registerOwner(BASE, `shb${stamp}`);
        await publish(FILE, 'QUIET-LIVE');
        await publish('loud.html', 'LOUD-LIVE');
        const off = await call(`/v1/admin/subdomains/${await labelOf(FILE)}`, { method: 'PATCH', token: op.token, body: { enabled: false } });
        assert(off.status === 200 && off.body.data.site.enabled === false, `switch off: ${show(off)}`);
    });

    await test('a browser gets the node\'s page around the app; the app\'s code comes only into its frame, with an opaque origin', async () => {
        const page = await onShared(`/${a.name}/${FILE}`, OPENS);
        assert(page.status === 200 && page.body.includes(`data-aimeat-app="${a.name}/${FILE}"`) && page.body.includes(`data-aimeat-node="${BASE}"`), `the page: ${page.status} ${page.body.slice(0, 200)}`);
        assert(!page.body.includes('QUIET-LIVE'), 'the page carries the app\'s code');
        for (const script of ['/app-frame.js', '/app-frame-core.js']) assert((await onShared(script)).status === 200, `${script} on the shared host`);
        const bytes = await onShared(`/${a.name}/${FILE}?mode=frame`, IN_FRAME);
        const csp = bytes.header('content-security-policy') ?? '';
        assert(bytes.body.includes('QUIET-LIVE'), `the frame: ${bytes.status}`);
        assert(csp.startsWith('sandbox ') && !csp.includes('allow-same-origin'), `the frame's policy: ${csp.slice(0, 200)}`);
    });

    await test('B signs in there, the app writes with its grant, B reads it, the grant renews, and it ends when B revokes it', async () => {
        const started = await authorize(`${a.name}/${FILE}`, `${SHARED}/${a.name}/${FILE}`);
        const asked = await call(`/v1/app-grants/request/${started.requestId}`);
        assert(asked.body.data.app_origin === SHARED, `the code goes to the page's own origin: ${show(asked)}`);
        assert(asked.body.data.origin_bound === false, 'the person always sees the consent screen here');
        const grant = await approve(started, b.token);
        // The frame's own request carries no origin.
        const wrote = await call('/v1/memory', { token: grant.access_token, origin: 'null', body: { key: 'quiet.note', value: 'from the frame', visibility: 'private' } });
        assert([200, 201].includes(wrote.status), `the app writes: ${show(wrote)}`);
        const read = await call('/v1/memory/quiet.note', { token: b.token });
        assert(read.status === 200 && JSON.stringify(read.body.data).includes('from the frame'), `B reads it: ${show(read)}`);
        const renewed = await renew(grant.refresh_token);
        assert(renewed.status === 200 && renewed.body.data.access_token, `renewal: ${show(renewed)}`);
        const gone = await call(`/v1/app-grants/${renewed.body.data.grant_id}`, { method: 'DELETE', token: b.token });
        assert(gone.status === 200, `revoke: ${show(gone)}`);
        expectRefusal(await renew(renewed.body.data.refresh_token), 401, 'INVALID_GRANT');
    });

    await test('its draft link opens the draft, never the published app, and the draft\'s token works on the draft side', async () => {
        const app = `${a.name}/${FILE}`;
        const save = await call(`/v1/apps/${app}/draft`, { method: 'PUT', token: a.token, body: { content: Buffer.from('<!doctype html><p>QUIET-DRAFT', 'utf8').toString('base64') } });
        assert([200, 201].includes(save.status), `draft save: ${show(save)}`);
        const link = new URL((await call(`/v1/apps/${app}/draft/preview-token`, { token: a.token, body: {} })).body.data.preview_url);
        assert(link.origin === SHARED, `the link is on the shared host: ${link.href}`);
        const draft = await onShared(link.pathname + link.search);
        assert(draft.status === 200 && draft.body.includes('QUIET-DRAFT') && !draft.body.includes('QUIET-LIVE'), `the draft link: ${draft.status} ${draft.body.slice(-160)}`);
        assert((draft.header('content-security-policy') ?? '').startsWith('sandbox '), 'the draft has an opaque origin');
        const framed = await onShared(`${link.pathname}${link.search}&mode=frame`, IN_FRAME);
        assert(framed.body.includes('QUIET-DRAFT'), `the draft in the page's frame: ${framed.status}`);
        const wrong = await onShared(`/${app}?preview=not-a-token`, OPENS);
        assert(wrong.status === 403 && !/QUIET-|app-frame/.test(wrong.body), `a link that does not hold: ${wrong.status}`);
        const live = await onShared(`/${app}`);
        assert(live.status === 200 && live.body.includes('QUIET-LIVE'), 'the address without the token is the published app');
        const own = `${SHARED}/${app}`;
        const got = await approve(await authorize(app, own, { bytes: 'unpublished' }), a.token);
        assert(spaceOf(got.access_token) === 'draft', `the draft's token: ${spaceOf(got.access_token)}`);
        const renewed = await renew(got.refresh_token, { bytes: 'unpublished' });
        assert(spaceOf(renewed.body.data.access_token) === 'draft', `the draft's renewed token: ${show(renewed)}`);
        assert(spaceOf((await approve(await authorize(app, own), a.token)).access_token) === null, 'the published app\'s token is on the live side');
    });

    await test('the sign-in window\'s request says when the code that asks is not the published version, wherever it runs', async () => {
        const app = `${a.name}/${FILE}`, loud = `${a.name}/loud.html`, own = `${SHARED}/${app}`;
        const asks = async (name: string, at: string, extra: Record<string, string> = {}): Promise<Body> => {
            const started = await authorize(name, at, extra);
            assert(started.res.status === 302, `authorize ${name} at ${at}: ${show(started.res)}`);
            return (await call(`/v1/app-grants/request/${started.requestId}`)).body.data as Body;
        };
        const draftOf = async (name: string): Promise<string> => {
            const save = await call(`/v1/apps/${name}/draft`, { method: 'PUT', token: a.token, body: { name: 'Draft', content: Buffer.from('<!doctype html><p>A-DRAFT', 'utf8').toString('base64') } });
            assert([200, 201].includes(save.status), `draft save ${name}: ${show(save)}`);
            return new URL((await call(`/v1/apps/${name}/draft/preview-token`, { token: a.token, body: {} })).body.data.preview_url).origin;
        };
        assert((await asks(app, own, { bytes: 'unpublished' })).unpublished === true, 'a draft in the frame of the shared host');
        const at = await draftOf(loud);
        assert(at.includes('--draft.'), `the draft link of an app with an address: ${at}`);
        const draft = await asks(loud, `${at}/`);
        assert(draft.unpublished === true && draft.app_name, `a draft at the app's own address: ${JSON.stringify(draft)}`);
        const never = await draftOf(`${a.name}/never.html`);
        assert((await asks(`${a.name}/never.html`, `${never}/`)).unpublished === true, 'an app that was never published');
        // USE: a published app says nothing of the kind, on either address.
        assert((await asks(app, own)).unpublished === false, 'the published app on the shared host');
        assert((await asks(loud, `http://${await labelOf('loud.html')}.${APP_HOST}:${PORT}/`)).unpublished === false, 'the published app at its own address');
    });

    await test('authorize with no app name takes the app at the redirect\'s own address, and refuses an address that is no app\'s', async () => {
        const address = `http://${await labelOf('loud.html')}.${APP_HOST}:${PORT}/`;
        const started = await authorize('', address);
        const asked = await call(`/v1/app-grants/request/${started.requestId}`);
        assert(asked.body.data?.app === `${a.name}/loud.html` && asked.body.data.origin_bound === true, `the app at that address: ${show(asked)}`);
        const grant = await approve(started, b.token);
        assert(grant.app === `${a.name}/loud.html`, `the grant's app: ${grant.app}`);
        for (const nowhere of [`${SHARED}/`, `http://nosuch.${APP_HOST}:${PORT}/`]) expectRefusal((await authorize('', nowhere)).res, 400, 'INVALID_APP');
    });

    await test('what B wrote runs neither with the shared host\'s own origin nor on A\'s app address, on every route that serves it', async () => {
        const MARK = 'BOBS-CODE';
        const html = `<!doctype html><title>x</title><script>window.x="${MARK}"</script>`;
        const enc = (s: string) => Buffer.from(s, 'utf8').toString('base64');
        const mine = (path: string, body: unknown, method = 'POST') => call(path, { token: b.token, method, body });
        const done = (r: Answer, what: string) => assert([200, 201].includes(r.status), `${what}: ${show(r)}`);
        for (const v of ['1', '2']) done(await mine('/v1/apps', { filename: 'theirs.html', name: 'Theirs', description: 'd', content: enc(html + v) }), `version ${v}`);
        done(await mine('/v1/apps/theirs.html', { forkable: true, legal: { terms: { format: 'html', content: html } } }, 'PATCH'), 'terms');
        done(await call(`/v1/apps/${b.name}/theirs.html/fork`, { token: b.token, body: { new_filename: 'copy.html' } }), 'fork');
        const links: string[] = [];
        for (const f of ['theirs.html', 'only-draft.html']) {
            done(await mine(`/v1/apps/${b.name}/${f}/draft`, { content: enc(html) }, 'PUT'), `draft of ${f}`);
            const token = (await call(`/v1/apps/${b.name}/${f}/draft/preview-token`, { token: b.token, body: {} })).body.data.token as string;
            for (const at of [`/v1/apps/${b.name}/${f}`, `/${b.name}/${f}`]) links.push(...['', '&mode=inline', '&mode=frame'].map(m => `${at}?preview=${encodeURIComponent(token)}${m}`));
        }
        const files: Array<[string, string, string]> = [['x.html', 'text/html', html], ['x.xhtml', 'application/xhtml+xml', html],
            ['x.svg', 'image/svg+xml', `<svg xmlns="http://www.w3.org/2000/svg"><script>/*${MARK}*/</script></svg>`], ['x.xml', 'application/xml', `<a>${MARK}</a>`], ['x.js', 'text/javascript', `/*${MARK}*/`]];
        const pub: string[] = [];
        for (const [key, mime_type, data] of files) {
            const up = await mine('/v1/storage', { key, mime_type, data: enc(data), visibility: 'public' });
            done(up, key);
            pub.push(new URL(up.body.data.embed_url as string, BASE).pathname);
            assert((await hostRequest(BASE, pub.at(-1)!, `${APP_HOST}:${PORT}`)).body.includes(MARK), `${pub.at(-1)} is served, so the walk reads it`);
        }
        done(await mine('/v1/portfolio/upload', { html }, 'PUT'), 'welcome page');
        const app = `/v1/apps/${b.name}`;
        const paths = [
            ...links, ...['theirs.html', 'copy.html'].flatMap(f => ['', '?mode=inline', '?mode=frame', '?version=1', '?version=1&mode=inline', '?download=1', '?mode=other'].map(q => `${app}/${f}${q}`)),
            `/${b.name}/theirs.html`, `/${b.name}/theirs`, `/${b.name}/theirs.html?mode=frame`, `${app}/theirs.html/legal/terms`, `${app}/theirs.html/screenshot`, `${app}/theirs.html/icon`,
            ...pub, ...files.map(([key]) => `/v1/pub/${b.name}/${key}`),
            `/v1/portfolio/${b.name}`, `/v1/portfolio/data/${b.name}`, `/v1/designbook/genre-ledger/preview`,
        ];
        let served = 0;
        for (const host of [APP_HOST, `${await labelOf('loud.html')}.${APP_HOST}`]) {
            for (const path of paths) {
                for (const headers of [OPENS, IN_FRAME, { Accept: '*/*' }]) {
                    const r = await hostRequest(BASE, path, `${host}:${PORT}`, { headers });
                    if (!r.body.includes(MARK) || r.status >= 300) continue;
                    served++;
                    const type = r.header('content-type') ?? '';
                    assert(opaque(r) || (host !== APP_HOST && !/html|xml|svg/.test(type)) || /attachment/.test(r.header('content-disposition') ?? ''), `${host}${path}: ${type} ${r.header('content-security-policy')?.slice(0, 120)}`);
                    if (host === APP_HOST) assert(opaque(r) && r.header('x-content-type-options') === 'nosniff', `${path}: ${type} runs with the shared host's own origin: ${r.header('content-security-policy')?.slice(0, 120)}`);
                }
            }
        }
        assert(served > 20, `the walk met B's code ${served} times`);
    });

    await test('no path of the node\'s own contract answers the shared host with a document of its own origin', async () => {
        const yaml = readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8').split('\n');
        const paths = yaml.flatMap((line, i) => (/^ {2}\/[^{}]*:$/.test(line) && /^ {4}get:/m.test(yaml.slice(i + 1, i + 200).join('\n').split(/^ {2}\//m)[0]!) ? [line.trim().slice(0, -1)] : []));
        assert(paths.length > 200, `the contract's GET paths: ${paths.length}`);
        const pages = ['/', '/spa.html', '/v1/profile', '/v1/admin', '/v1/admin/setup', '/v1/portal', '/app-silent.html', '/not-found.html', '/nothing-here', '/v1/libs/aimeat-auth.js', '/llms.txt', '/robots.txt', '/favicon.svg'];
        let seen = 0;
        for (const path of [...new Set([...pages, ...paths])]) {
            // A stream does not end by itself; its headers are what this test reads, and it is no document.
            const r = await Promise.race([onShared(path, OPENS), new Promise<null>(ok => setTimeout(ok, 3000, null))]);
            if (!r || (r.status >= 300 && r.status < 400)) continue;
            seen++;
            const type = r.header('content-type') ?? '';
            assert(opaque(r) || /^(image\/(?!svg)|audio\/|video\/|application\/pdf|text\/plain)/.test(type), `${path}: ${r.status} ${type} ${r.header('content-security-policy')?.slice(0, 120)}`);
        }
        assert(seen > 150, `the walk read ${seen} answers`);
        const profile = await onShared('/v1/profile', OPENS);
        assert(profile.status === 302 && profile.header('location') === `${BASE}/v1/profile`, `a page of the node opens on the node: ${profile.status} ${profile.header('location')}`);
    });

    await test('USE: an app that has its address still opens at it, from the shared host too', async () => {
        const own = `http://${await labelOf('loud.html')}.${APP_HOST}:${PORT}/`;
        const r = await onShared(`/${a.name}/loud.html`, OPENS);
        assert(r.status === 302 && r.header('location') === own, `${r.status} ${r.header('location')}`);
    });
}

try { await run(); }
catch (err) { await test('the suite runs to its end', () => { assert(false, (err as Error).message); }); }
finally { await stopNode(); }
finish();

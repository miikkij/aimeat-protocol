/**
 * @file test/e2e-app-access.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may OPEN an app, beside its access code (plan doc-mvcn6c7e4e5q, V2.7): the app's
 *   `open_to` setting (anyone, signed-in, organism:<id>, owner) and the node's defaults for a new app.
 *
 *   The node this suite starts gives a new app `unlisted` and `signed-in` (AIMEAT_APP_DEFAULT_LISTING,
 *   AIMEAT_APP_DEFAULT_ACCESS), so the first publish proves the defaults and a later one proves that
 *   the owner's own choice is kept. Then each gate a caller meets: the apex read (401 without an
 *   account, 302 to the open page for a browser, 403 for an account the app does not open for), the
 *   app origin (a grant or nothing), POST /v1/apps/:owner/:filename/open (the address with a grant),
 *   an organism's members against an outsider, and an owner naming an organism they are not in.
 *   Last, an app only its owner opens: who still reads it, and what everyone else is answered.
 *
 *   Self-spawns its own node with the app origin provisioned.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-app-access
 * @version-history
 *   v1.4.0 — 2026-12-27 — closedLayoutTests: the page layout of an app only its owner opens and of one behind
 *     an access code, at its address, in its record and in the served page.
 *   v1.3.1 — 2026-12-26 — ownerOnlyTests: the public records the app keeps (its description for AIs, its config, its
 *     data map), its member list, its sales and its icon tell a stranger nothing, and a screenshot address
 *     handed out before the closing shows nothing after it.
 *   v1.3.0 — 2026-12-26 — ownerOnlyTests: the setting `owner`, on the reads, the tools, the space, the lists,
 *     the app origin and over MCP.
 *   2026-12-16 — One assertion follows decision 2026-12-17 (the listing follows the app's audience): an
 *     account outside the organism is shown no row of the organism's app, and a member reads the level.
 *   v1.2.0 — 2026-10-18 — GET /v1/apps carries `open_to` (the owner's value, the level for anyone
 *     else), and /v1/app-open is an SPA address (plan doc-mvcn6c7e4e5q, V2.5).
 *   v1.1.0 — 2026-10-18 — The grant leaves the address: the origin answers the first request with
 *     ?access= by a 302 without it and a host-only HttpOnly SameSite=Lax cookie; the cookie serves this
 *     app and no other; a tampered cookie serves nothing and is cleared; the grant names its viewer.
 *   v1.0.0 — 2026-10-17 — Initial (plan doc-mvcn6c7e4e5q, V2.7).
 */
import { nodeEntryArgs } from './helpers/node-entry.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { hostRequest } from './helpers/host-request.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { registerOwner } from './helpers/owner-login.js';
import { assert, expectHiddenFromOther, expectRefusal, finish, test } from './helpers/harness.js';
import { callTool, makeAgent, openSession, type McpSession } from './helpers/mcp-session.js';

const PORT = process.env.E2E_APP_ACCESS_PORT ?? '28267';
const BASE = `http://localhost:${PORT}`;
const APP_HOST = 'apps.access.test';
const NODE_ID = 'aimeat-local-001-dev';
const DB_PATH = resolve(process.cwd(), 'test/.test-app-access.db');

async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, { redirect: 'manual', ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    return { status: res.status, body, headers: res.headers };
}
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
/** A one-pixel PNG, for the screenshot. */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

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
        AIMEAT_APP_HOST: APP_HOST, AIMEAT_APP_ORIGIN_ENABLED: 'true',
        AIMEAT_APP_DEFAULT_LISTING: 'unlisted', AIMEAT_APP_DEFAULT_ACCESS: 'signed-in',
        AIMEAT_RL_GLOBAL: '10000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_WORK: '1000', AIMEAT_RL_MEMORY: '1000', AIMEAT_RL_GHII: '1000',
        AIMEAT_DEFAULT_AGENT_SCOPES: '*',
    };
    const child = spawn('node', [...nodeEntryArgs(), 'start', ...db.args], { env, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
    return waitForServer(child, BASE, { label: 'the app-access node' });
}

/** The app page on its own origin, the way a browser opens it. `cookie` is sent as the Cookie header. */
function onOrigin(sub: string, pathAndQuery: string, accept = 'text/html', cookie?: string) {
    return hostRequest(BASE, pathAndQuery, `${sub}.${APP_HOST}:${PORT}`, { headers: { 'x-app-origin': '1', 'x-subdomain': sub, Accept: accept, ...(cookie ? { Cookie: cookie } : {}) } });
}
/** The Set-Cookie lines of a response, as they came off the wire. */
function setCookies(res: { rawHeaders: string[] }): string[] {
    const out: string[] = [];
    for (let i = 0; i < res.rawHeaders.length; i += 2) if (res.rawHeaders[i].toLowerCase() === 'set-cookie') out.push(res.rawHeaders[i + 1]);
    return out;
}
/** A grant's claims, read without verifying (the node verifies; the test reads what it carries). */
const claimsOf = (grant: string) => JSON.parse(Buffer.from(grant.split('.')[1], 'base64url').toString('utf8'));
/** The grant moved through the origin: the first request with ?access= and what it answered. */
async function hop(sub: string, pathAndQuery: string) {
    const res = await onOrigin(sub, pathAndQuery);
    const line = setCookies(res).find(c => c.startsWith('aimeat_app_access=')) ?? '';
    return { res, line, cookie: line.split(';')[0] };
}

interface Person { name: string; token: string }

/**
 * open_to 'owner'. `carol` has the app, `dave` is an account with no relation to it, `erin` may develop it,
 * and `operator` is the node's operator. The app is open to anyone and listed first, and every read below
 * answers a stranger then, so a refusal afterwards is the setting's and not the fixture's.
 */
async function ownerOnlyTests(carol: Person, dave: Person, erin: Person, operator: Person, stamp: number) {
    const file = `diary${stamp}.html`, plain = `plain${stamp}.html`, sub = `diary${stamp}`;
    const BODY = 'CAROLS DIARY BODY', TITLE = `Diary ${stamp}`, app = `${carol.name}/${file}`, at = `/v1/apps/${app}`, ext = `diaryx${stamp}`;
    let appId = '', dayGrant = '', shotUrl = '';
    // The records an app keeps in its owner's public memory, beside its page. The data map is not one of
    // them after a closing: its record becomes private and stays so, under a key without `.html`.
    const recordAt = (key: string) => `/v1/memory/${encodeURIComponent(`${carol.name}@${NODE_ID}`)}/${encodeURIComponent(`apps.${key}`)}`;
    const records = ['tools', 'agentface', 'config'].map(k => recordAt(`${file}.${k}`));
    // What a caller asks about an app beside reading it. An unrelated account gets the missing app's answer to each.
    const asides: Array<[string, string, unknown?]> = [['GET', 'members/me'], ['GET', 'members'], ['GET', 'members/plan'], ['GET', 'members/audit'], ['POST', 'members/requests', { note: 'let me in' }],
        ['POST', 'members', { account: 'x', role: 'reader' }], ['GET', 'dev-grants'], ['GET', 'parties'], ['GET', 'compliance'], ['GET', 'sale-check'], ['GET', 'purchases'],
        ['GET', 'purchases/pp_none'], ['POST', 'purchases/pp_none/use', {}], ['POST', 'purchases/pp_none/complete', { extra: 1 }], ['POST', 'membership/guest/complete', {}], ['POST', 'icon', { icon: 'x' }]];
    const aside = ([method, path, body]: [string, string, unknown?], who: Person | null, name = file) => json(`/v1/apps/${carol.name}/${name}/${path}`,
        { method, headers: who ? auth(who.token) : {}, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    let carolAgent: McpSession, daveAgent: McpSession;
    const get = (path: string, who: Person | null, headers: Record<string, string> = {}) => json(path, { headers: { ...(who ? auth(who.token) : {}), ...headers } });
    const settings = async (body: Record<string, unknown>) => {
        const r = await json(`/v1/apps/${file}`, { method: 'PATCH', headers: auth(carol.token), body: JSON.stringify(body) });
        assert(r.status === 200, `settings ${JSON.stringify(body)}: ${r.status} ${JSON.stringify(r.body.error)}`);
        return r.body.data;
    };
    const publish = async (filename: string, name: string, body: string) => {
        const r = await json('/v1/apps', { method: 'POST', headers: auth(carol.token),
            body: JSON.stringify({ filename, content: b64(`<!DOCTYPE html><html><head><title>${name}</title></head><body><h1>${body}</h1></body></html>`), name, description: `${name} for one reader`, category: 'utility', tags: [], roadmap: `Wrote ${body}` }) });
        assert(r.status === 201, `publish ${filename} answered ${r.status} ${JSON.stringify(r.body.error)}`);
    };
    // Every read that describes the app or serves a part of it. The layout (/ui) is beside them: it answers
    // 200 for an app that does not exist as well, and says so in `source`.
    const reads = () => [at, `${at}?mode=raw`, `${at}?version=1`, `${at}/versions`, `${at}/news`, `${at}/roadmap`, `${at}/forks`, `${at}/lineage`,
        `/v1/apps/${appId}/space/keys/${encodeURIComponent('days.one')}`];
    const layoutOf = async (who: Person, filename = file) => (await get(`/v1/apps/${carol.name}/${filename}/ui`, who)).body.data?.source;
    // The lists and searches that answer a stranger, and what each says about the app.
    const lists = [`/v1/apps?limit=200`, `/v1/apps?q=${encodeURIComponent(TITLE)}`, `/v1/discover?scope=public&q=${encodeURIComponent(TITLE)}`, '/sitemap-index.xml',
        `/v1/memory/discover?q=${encodeURIComponent(file)}`,
        `/v1/exchange/offerings?ext=${encodeURIComponent(`apptool:${app}`)}`, `/v1/capabilities?search=${encodeURIComponent(file)}`];
    // The scan that makes the capability rows, now and not at its next round, so a row exists before the closing.
    const scan = async () => {
        const r = await json('/v1/admin/capabilities/aggregate', { method: 'POST', headers: auth(operator.token) });
        assert(r.status === 200, `the capability scan ${r.status}: ${JSON.stringify(r.body.error)}`);
    };
    const namesIt = (body: unknown) => { const t = JSON.stringify(body); return t.includes(file) || t.includes(TITLE) || t.includes(`${sub}.${APP_HOST}`); };
    const row = async (who: Person | null) => ((await get('/v1/apps?limit=200', who)).body.data.apps as any[]).find(a => a.filename === file);
    const openAs = (who: Person) => json(`${at}/open`, { method: 'POST', headers: auth(who.token), body: '{}' });
    const callTheTool = (who: Person | null) => json(`${at}/webmcp/tools/day`, { method: 'POST', headers: who ? auth(who.token) : {}, body: JSON.stringify({ q: 'x' }) });

    await test('owner only, setup: a listed app open to anyone, with a tool and a public part in its space, answers a stranger', async () => {
        const inst = await json('/v1/extensions', { method: 'POST', headers: auth(carol.token), body: JSON.stringify({
            manifest: JSON.stringify({ metadata: { name: ext, version: '1.0.0', description: 'one day of a diary', author: 'e2e' },
                actions: [{ id: 'day', method: 'POST', path: '/day', script: 'day', input: { type: 'object' }, output: { type: 'object' } }],
                config: { public_access: { default: true } }, limits: { timeout_ms: 5000, max_api_calls: 1 } }),
            scripts: { day: 'export default async function(ctx, input){ return { echo: input }; }' } }) });
        assert(inst.status === 201, `install ${inst.status}: ${JSON.stringify(inst.body.error)}`);
        const act = await json(`/v1/extensions/${ext}/activate`, { method: 'POST', headers: auth(carol.token) });
        assert(act.status === 200, `activate ${act.status}: ${JSON.stringify(act.body.error)}`);

        await publish(file, TITLE, BODY);
        await publish(plain, `Plain ${stamp}`, 'PLAIN BODY');
        // Search visibility and an own text of 150 words, which the sitemap index asks for.
        await settings({ open_to: 'anyone', listing: 'listed', seo: { index: true }, about_lang: 'en',
            about: Array.from({ length: 40 }, (_, i) => `The diary keeps page ${i} for its reader.`).join(' ') });
        await json(`/v1/apps/${plain}`, { method: 'PATCH', headers: auth(carol.token), body: JSON.stringify({ open_to: 'anyone', listing: 'listed' }) });
        await get(`${at}?mode=inline`, carol, { Accept: 'text/html' });   // assigns the subdomain
        const ref = /<script[^>]*id="aimeat-app-ref"[^>]*>([\s\S]*?)<\/script>/.exec((await onOrigin(sub, '/')).body);
        appId = ref ? String(JSON.parse(ref[1]!).stable_id ?? '') : '';
        assert(/^app_/.test(appId), `the app's stable id: ${appId}`);

        const map = await json(`/v1/datamap/apps/${app}`, { method: 'PUT', headers: auth(carol.token), body: JSON.stringify({
            spec: 'aimeat.datamap/2', what: `The map of ${TITLE}.`, usedFor: 'Reading.', form: 'static', arrangement: 'The app space.', machinery: [], leaves: [], held: [], elsewhere: [],
            space: { parts: [{ kind: 'keys', prefix: 'days.', audience: 'public' }] } }) });
        assert(map.status === 200, `data map ${map.status}: ${JSON.stringify(map.body.error)}`);
        const day = await json(`/v1/apps/${appId}/space/keys/${encodeURIComponent('days.one')}`, { method: 'PUT', headers: auth(carol.token), body: JSON.stringify({ value: { text: 'one' }, side: 'live' }) });
        assert(day.status === 200, `space ${day.status}: ${JSON.stringify(day.body.error)}`);
        const tools = await json('/v1/memory', { method: 'POST', headers: auth(carol.token), body: JSON.stringify({ key: `apps.${file}.tools`, visibility: 'public',
            value: { version: 1, tools: [
                { name: 'day', description: 'Reads one day', action_id: `ext:${ext}:day`, inputSchema: { type: 'object' }, outputSchema: { type: 'object' } },
                // Listed on the Exchange from the manifest (services/exchange/projection.ts).
                { name: 'week', description: 'Reads one week', action_id: `ext:${ext}:day`, exchange: true, tollMorsels: 8, usageTerms: { derivatives: true, resale: false, attribution: true, note: 'e2e' },
                    inputSchema: { type: 'object', properties: { q: { type: 'string' } } }, outputSchema: { type: 'object', properties: { echo: {} } } },
            ] } }) });
        assert(tools.status === 201, `tools ${tools.status}: ${JSON.stringify(tools.body.error)}`);
        const face = await json(`${at}/agent-face`, { method: 'PUT', headers: auth(carol.token), body: JSON.stringify({ markdown: `# ${TITLE}\n\nWhat an AI reads about it.` }) });
        assert(face.status === 200, `agent face ${face.status}: ${JSON.stringify(face.body.error)}`);
        const conf = await json('/v1/memory', { method: 'POST', headers: auth(carol.token), body: JSON.stringify({ key: `apps.${file}.config`, visibility: 'public', value: { spec: 'aimeat.app-config/1', values: { heading: TITLE } } }) });
        assert(conf.status === 201, `config ${conf.status}: ${JSON.stringify(conf.body.error)}`);
        const shot = await json(`${at}/screenshot`, { method: 'POST', headers: auth(carol.token), body: JSON.stringify({ screenshot: PNG, screenshot_mime_type: 'image/png' }) });
        assert(shot.status === 200, `screenshot ${shot.status}: ${JSON.stringify(shot.body.error)}`);
        const dev = await json(`${at}/dev-grants/${erin.name}`, { method: 'PUT', headers: auth(carol.token), body: JSON.stringify({ level: 'drafter' }) });
        assert(dev.status === 200, `dev grant ${dev.status}: ${JSON.stringify(dev.body.error)}`);

        carolAgent = await openSession(BASE, (await makeAgent(BASE, carol, ['app:read', 'app:write', 'memory:read', 'ext:invoke', 'exchange:read'])).token, 'e2e-app-access-carol');
        daveAgent = await openSession(BASE, (await makeAgent(BASE, dave, ['app:read', 'memory:read', 'ext:invoke', 'exchange:read'])).token, 'e2e-app-access-dave');

        await scan();
        for (const path of reads()) assert((await get(path, dave)).status === 200, `a stranger reads the open app at ${path}: ${(await get(path, dave)).status}`);
        for (const path of lists) assert(namesIt((await get(path, dave)).body), `${path} names the open app`);
        for (const path of records) assert((await get(path, dave)).status === 200, `a stranger reads the open app's record ${path}: ${(await get(path, dave)).status}`);
        assert((await aside(['GET', 'members/me'], dave)).status === 200, 'a stranger asks where they stand in the open app');
        const tool = await callTheTool(dave);
        assert(tool.status === 200, `a stranger calls the open app's tool: ${tool.status} ${JSON.stringify(tool.body.error)}`);
        const got = await callTool(daveAgent, 'aimeat_app_get', { owner: carol.name, filename: file });
        assert(!got.isError, `a stranger's agent reads the open app: ${got.text.slice(0, 200)}`);
        const open = await onOrigin(sub, '/');
        assert(open.status === 200 && open.body.includes(BODY), `the open app on its own origin: ${open.status}`);
    });

    await test('owner only: the owner sets it over MCP while the app is open to accounts, and the answer says what it does', async () => {
        // A grant handed to a stranger while the app was open to every account.
        await settings({ open_to: 'signed-in' });
        const day = await openAs(dave);
        assert(day.status === 200, `dave opens it while accounts may: ${day.status}`);
        dayGrant = new URL(day.body.data.url).searchParams.get('access') ?? '';
        assert(dayGrant !== '', 'the address carries a grant');
        // And the address of the screenshot, as the list gives it to an account the app opens for.
        shotUrl = String((await row(dave))?.manifest?.screenshot_url ?? (await row(dave))?.screenshot_url ?? '');
        assert(/[?&]shot=/.test(shotUrl), `the listed screenshot address: ${shotUrl}`);
        assert((await get(shotUrl, null)).status === 200, 'the listed address shows the picture');
        const set = await callTool(carolAgent, 'aimeat_app_manage', { action: 'settings', filename: file, open_to: 'owner' });
        assert(!set.isError, `set owner: ${set.text.slice(0, 300)}`);
        assert(/no such app/.test(set.text), `the note: ${set.text.slice(0, 500)}`);
        const s = await settings({ name: TITLE });
        assert(s.open_to === 'owner' && s.listing === 'listed', `stored: ${JSON.stringify(s)}`);
    });

    await test('owner only: the owner and the owner\'s agent read it on REST, over MCP and on the app\'s own origin', async () => {
        for (const path of reads()) {
            const r = await get(path, carol);
            assert(r.status === 200, `the owner reads ${path}: ${r.status} ${JSON.stringify(r.body.error)}`);
        }
        assert((await row(carol))?.open_to === 'owner', 'the owner\'s own row says who opens it');
        const agentRead = await get(at, { name: 'agent', token: carolAgent.token });
        assert(agentRead.status === 200 && String(agentRead.body._raw).includes(BODY), `the owner's agent on REST: ${agentRead.status}`);
        const got = await callTool(carolAgent, 'aimeat_app_get', { owner: carol.name, filename: file });
        assert(!got.isError, `the owner's agent over MCP: ${got.text.slice(0, 200)}`);
        assert(namesIt((await callTool(carolAgent, 'aimeat_app_list', { own: true, limit: 200 })).data), 'the agent\'s list of its owner\'s apps');
        const tool = await callTheTool(carol);
        assert(tool.status === 200, `the owner calls the tool: ${tool.status} ${JSON.stringify(tool.body.error)}`);

        for (const path of records) assert((await get(path, carol)).status === 200, `the owner reads ${path}: ${(await get(path, carol)).status}`);
        assert((await aside(['GET', 'members/me'], carol)).body.data?.isOwner === true, 'the owner on the member list');
        assert((await aside(['GET', 'members'], { name: 'agent', token: carolAgent.token })).status === 200, 'the owner\'s agent reads the member list');
        const ownShot = String((await row(carol))?.manifest?.screenshot_url ?? (await row(carol))?.screenshot_url ?? '');
        assert((await get(ownShot, null)).status === 200, `the owner's own list shows the picture: ${ownShot}`);

        const open = await openAs(carol);
        assert(open.status === 200, `the owner opens it: ${open.status} ${JSON.stringify(open.body.error)}`);
        const u = new URL(open.body.data.url);
        const h = await hop(sub, `${u.pathname}${u.search}`);
        assert(h.res.status === 302 && h.cookie !== '', `the grant hop: ${h.res.status}`);
        const page = await onOrigin(sub, h.res.header('location')!, 'text/html', h.cookie);
        assert(page.status === 200 && page.body.includes(BODY), `the owner on the app's origin: ${page.status}`);
    });

    await test('FAILURE: another account is answered as for an app that does not exist, on every read, tool and list', async () => {
        for (const path of reads()) expectHiddenFromOther(await get(path, dave), path);
        const missing = await get(`/v1/apps/${carol.name}/no-such-app.html`, dave);
        const own = await get(at, dave);
        assert(own.body.error?.code === missing.body.error?.code && own.body.error?.message === missing.body.error?.message.replace('no-such-app.html', file),
            `the same words as a missing app: ${JSON.stringify(own.body.error)} / ${JSON.stringify(missing.body.error)}`);
        const [layout, none, mine] = [await layoutOf(dave), await layoutOf(dave, 'no-such-app.html'), await layoutOf(carol)];
        assert(layout === none && layout !== mine, `the layout for another account: ${layout}, of a missing app: ${none}, for the owner: ${mine}`);
        expectHiddenFromOther(await openAs(dave), 'POST /open');
        expectHiddenFromOther(await callTheTool(dave), 'the tool');
        for (const path of lists) for (const who of [dave, null]) {
            const { body } = await get(path, who);
            assert(!namesIt(body), `${path} names the app to ${who ? 'another account' : 'a signed-out caller'}: ${JSON.stringify(body).slice(0, 1500)}`);
        }
        assert(await row(dave) === undefined, 'a row for another account');
        const capability = `/v1/capabilities/${encodeURIComponent(`app-tool:${app}:day`)}`;
        assert((await get(capability, dave)).status === 404, 'the capability of its tool');
        await scan();
        assert((await get(capability, dave)).status === 404, 'the capability of its tool after a scan');

        const got = await callTool(daveAgent, 'aimeat_app_get', { owner: carol.name, filename: file });
        assert(got.isError && /not.found/i.test(got.text) && !got.text.includes(TITLE), `aimeat_app_get: ${got.text.slice(0, 200)}`);
        const versions = await callTool(daveAgent, 'aimeat_app_manage', { action: 'versions', owner: carol.name, filename: file });
        assert(versions.isError && !versions.text.includes(TITLE), `versions over MCP: ${versions.text.slice(0, 200)}`);
        const invoked = await callTool(daveAgent, 'aimeat_app_tool_invoke', { owner: carol.name, app: file, tool: 'day', input: {} });
        assert(invoked.isError && !invoked.text.includes('echo'), `aimeat_app_tool_invoke: ${invoked.text.slice(0, 200)}`);
        assert(!namesIt((await callTool(daveAgent, 'aimeat_app_list', { search: TITLE })).data), 'aimeat_app_list');
    });

    await test('FAILURE: the records, the member list, the sales and the icon of the app tell another account nothing of it', async () => {
        for (const path of [...records, recordAt(`${sub}.datamap`)]) for (const who of [dave, null]) assert((await get(path, who)).status === 404, `${path} for ${who ? 'another account' : 'a signed-out caller'}: ${(await get(path, who)).status}`);
        for (const ask of asides) for (const who of [dave, null]) {
            const [closed, none] = [await aside(ask, who), await aside(ask, who, 'no-such-app.html')];
            const said = (r: typeof closed) => `${r.status} ${r.body.error?.code} ${String(r.body.error?.message).replace(file, 'F').replace('no-such-app.html', 'F')}`;
            assert(said(closed) === said(none), `${ask[0]} ${ask[1]} for ${who ? 'another account' : 'a signed-out caller'}: ${said(closed)}, for a missing app: ${said(none)}`);
        }
        const roster = (await aside(['GET', 'members'], carol)).body.data;
        assert(!JSON.stringify(roster.requests).includes(dave.name), `no request reached the owner: ${JSON.stringify(roster.requests)}`);
        assert((await get(shotUrl, null)).status === 401, `the earlier screenshot address, signed out: ${(await get(shotUrl, null)).status}`);
        expectHiddenFromOther(await get(shotUrl, dave), 'the earlier screenshot address');
    });

    await test('FAILURE: a signed-out caller is asked to sign in, and an earlier grant of another account opens nothing', async () => {
        for (const path of [at, `${at}?mode=raw`, `${at}/versions`, `${at}/ui`, `/v1/apps/${appId}/space/keys/${encodeURIComponent('days.one')}`]) {
            expectRefusal(await get(path, null, { Accept: 'application/json' }), 401, 'SIGN_IN_REQUIRED');
        }
        expectHiddenFromOther(await callTheTool(null), 'the tool, signed out');
        const none = await onOrigin(sub, '/', 'application/json');
        assert(none.status === 404 && !none.body.includes(BODY), `the origin without a grant: ${none.status}`);
        const old = await onOrigin(sub, '/', 'application/json', `aimeat_app_access=${dayGrant}`);
        assert(old.status === 404 && !old.body.includes(BODY), `the origin with an earlier grant: ${old.status}`);
        expectHiddenFromOther(await get(`${at}?access=${encodeURIComponent(dayGrant)}`, dave), 'the apex with an earlier grant');
    });

    await test('owner only: a person who may develop the app is told it is closed (403), and the operator reads it', async () => {
        expectRefusal(await get(at, erin), 403, 'ACCESS_DENIED');
        assert((await aside(['GET', 'members/me'], erin)).status === 200, 'a builder still asks where they stand');
        for (const path of records) assert((await get(path, operator)).status === 200, `the operator reads ${path}: ${(await get(path, operator)).status}`);
        const op = await get(at, operator);
        assert(op.status === 200 && String(op.body._raw).includes(BODY), `the operator: ${op.status} ${JSON.stringify(op.body.error)}`);
    });

    await test('owner only: a new version keeps the setting, and an app without it answers a stranger as before', async () => {
        await publish(file, TITLE, `${BODY} v2`);
        expectHiddenFromOther(await get(at, dave), 'the new version');
        const other = await get(`/v1/apps/${carol.name}/${plain}`, dave);
        assert(other.status === 200 && String(other.body._raw).includes('PLAIN BODY'), `the other app: ${other.status}`);
    });

    await test('owner only, taken back: open to anyone again, the app answers a stranger and is in the lists', async () => {
        const s = await settings({ open_to: 'anyone' });
        assert(s.open_to === 'anyone', `taken back: ${JSON.stringify(s)}`);
        await scan();
        for (const path of reads()) {
            const r = await get(path, dave);
            assert(r.status === 200, `a stranger reads ${path}: ${r.status} ${JSON.stringify(r.body.error)}`);
        }
        assert((await row(dave))?.open_to === 'anyone', 'the row is back');
        for (const path of lists) assert(namesIt((await get(path, dave)).body), `${path} names the app again`);
        for (const path of records) assert((await get(path, dave)).status === 200, `${path} is back: ${(await get(path, dave)).status}`);
        assert((await callTheTool(dave)).status === 200, 'the tool is back');
        const page = await onOrigin(sub, '/');
        assert(page.status === 200 && page.body.includes(`${BODY} v2`), `the origin: ${page.status}`);
    });
}

/**
 * The page layout of an app follows who the app opens for: at its address, in its memory record and in the
 * page the app is served as. The app is open first, and a stranger reads the layout then.
 */
async function closedLayoutTests(carol: Person, dave: Person, stamp: number) {
    const file = `errands${stamp}.html`, sub = `errands${stamp}`, at = `/v1/apps/${carol.name}/${file}`, HEADING = `Errands of ${stamp}`, CODE = 'errands-code-1';
    const record = `/v1/memory/${encodeURIComponent(`${carol.name}@${NODE_ID}`)}/${encodeURIComponent(`atelier.mosaic.${file}`)}`;
    const as = (who: Person | null) => ({ headers: who ? auth(who.token) : {} });
    const address = (who: Person | null) => json(`${at}/ui?catalogue=none`, as(who));
    const set = async (body: Record<string, unknown>) => {
        const r = await json(`/v1/apps/${file}`, { method: 'PATCH', headers: auth(carol.token), body: JSON.stringify(body) });
        assert(r.status === 200, `settings ${JSON.stringify(body)}: ${r.status} ${JSON.stringify(r.body.error)}`);
    };
    /** The app-ref block of a served page. */
    const refOf = (html: string) => JSON.parse(/<script[^>]*id="aimeat-app-ref"[^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '{}');
    const tellsNothing = async (who: Person | null, state: string) => {
        const [a, r] = [await address(who), await json(record, as(who))];
        assert(!JSON.stringify([a.body, r.body]).includes(HEADING), `${state}: the layout reached ${who ? 'another account' : 'a signed-out caller'}: ${JSON.stringify([a.body.data, r.status])}`);
        assert(r.status === 404, `${state}: the record answers ${r.status}`);
        return a;
    };
    const ownerReads = async (state: string) => {
        const a = await address(carol);
        assert(a.body.data?.layout?.blocks?.[0]?.props?.title === HEADING, `${state}: the owner reads the layout: ${a.status} ${JSON.stringify(a.body.data)}`);
    };

    await test('layout, setup: the layout of an open app answers a stranger, and its page does not carry it', async () => {
        const pub = await json('/v1/apps', { method: 'POST', headers: auth(carol.token),
            body: JSON.stringify({ filename: file, content: b64('<!DOCTYPE html><html><head><title>Errands</title></head><body><h1>ERRANDS BODY</h1></body></html>'), name: 'Errands', description: 'd', category: 'utility', tags: [] }) });
        assert(pub.status === 201, `publish ${pub.status} ${JSON.stringify(pub.body.error)}`);
        await set({ open_to: 'anyone', listing: 'listed' });
        const put = await json(`${at}/ui`, { method: 'PUT', headers: auth(carol.token), body: JSON.stringify({ layout: { v: 1, blocks: [{ id: 'top', component: 'hero', props: { title: HEADING, sub: 'x' } }] } }) });
        assert(put.status === 200, `layout ${put.status} ${JSON.stringify(put.body.error)}`);
        await json(`${at}?mode=inline`, { headers: { ...auth(carol.token), Accept: 'text/html' } });   // assigns the subdomain
        assert((await address(null)).body.data?.layout?.blocks?.[0]?.props?.title === HEADING, 'a signed-out caller reads the open app\'s layout');
        const stored = await json(record, as(dave));
        assert(stored.status === 200, `its record is public: ${stored.status} ${JSON.stringify(stored.body.error)}`);
        const page = await onOrigin(sub, '/');
        assert(page.status === 200 && !('ui_layout' in refOf(page.body)), `the open page: ${page.status} ${JSON.stringify(refOf(page.body))}`);
    });

    await test('layout, only its owner opens the app: nobody else reads it, and the owner\'s page carries it', async () => {
        await set({ open_to: 'owner' });
        assert((await tellsNothing(null, 'owner only')).status === 401, 'a signed-out caller is asked to sign in');
        assert((await tellsNothing(dave, 'owner only')).body.data?.source === 'unpublished', 'another account gets the answer for a missing app');
        await ownerReads('owner only');
        const open = await json(`${at}/open`, { method: 'POST', headers: auth(carol.token), body: '{}' });
        assert(open.status === 200, `the owner opens it: ${open.status}`);
        const u = new URL(open.body.data.url);
        const h = await hop(sub, `${u.pathname}${u.search}`);
        const page = await onOrigin(sub, h.res.header('location')!, 'text/html', h.cookie);
        assert(refOf(page.body).ui_layout?.blocks?.[0]?.props?.title === HEADING, `the owner's page: ${page.status} ${JSON.stringify(refOf(page.body))}`);
    });

    await test('layout, behind an access code: the page of a visitor with the code carries it, and the address tells nobody else', async () => {
        await set({ open_to: 'anyone', access_code: CODE });
        for (const who of [null, dave]) assert((await tellsNothing(who, 'access code')).body.data?.source === 'unpublished', 'the answer for a missing app');
        await ownerReads('access code');
        const without = await onOrigin(sub, '/');
        assert(!without.body.includes(HEADING), `the page without the code shows the layout: ${without.status}`);
        // The code is given at the node's own address, which sends the visitor to the app's origin with a grant.
        const given = await json(`${at}?mode=inline&code=${CODE}`, { headers: { Accept: 'text/html' } });
        assert(given.status === 302, `the code opens the app: ${given.status}`);
        const u = new URL(given.headers.get('location')!);
        const h = await hop(sub, `${u.pathname}${u.search}`);
        const page = await onOrigin(sub, h.res.header('location')!, 'text/html', h.cookie);
        assert(refOf(page.body).ui_layout?.blocks?.[0]?.props?.title === HEADING, `the page with the code: ${page.status} ${page.header('location')} ${JSON.stringify(refOf(page.body))}`);
    });

    await test('layout, open to anyone again: the address answers a stranger as before', async () => {
        await set({ access_code: null });
        assert((await address(dave)).body.data?.layout?.blocks?.[0]?.props?.title === HEADING, 'a stranger reads the layout again');
        const page = await onOrigin(sub, '/');
        assert(page.status === 200 && page.body.includes('ERRANDS BODY') && !('ui_layout' in refOf(page.body)), `the page: ${page.status}`);
    });
}

async function main() {
    const server = await startServer();
    const stamp = Date.now() % 100000;
    const owner = `accowner${stamp}`, member = `accmember${stamp}`, outsider = `accout${stamp}`;
    const file = 'team-tool.html', sub = 'team-tool';
    const BODY = 'TEAM TOOL BODY';
    let ownerTok = '', memberTok = '', outsiderTok = '', orgId = '';
    const settings = (body: unknown, tok = ownerTok) => json(`/v1/apps/${file}`, { method: 'PATCH', headers: auth(tok), body: JSON.stringify(body) });
    try {
        console.log('\n=== Who may open an app ===\n');

        await test('setup: an owner, a member of the owner\'s organism and an outsider', async () => {
            ownerTok = (await registerOwner(BASE, owner)).token;
            memberTok = (await registerOwner(BASE, member)).token;
            outsiderTok = (await registerOwner(BASE, outsider)).token;
            const o = await json('/v1/organisms', { method: 'POST', headers: auth(ownerTok), body: JSON.stringify({ name: 'Talent Team', type: 'team', join_policy: 'open', visibility: 'private' }) });
            assert(o.status === 201, `org ${o.status}`);
            orgId = o.body.data.organism.id;
            const j = await json(`/v1/organisms/${orgId}/join`, { method: 'POST', headers: auth(memberTok), body: '{}' });
            assert(j.status === 201, `join ${j.status}`);
        });

        await test('a FIRST publish takes the node\'s new-app defaults: unlisted, opens for signed-in people', async () => {
            const pub = await json('/v1/apps', { method: 'POST', headers: auth(ownerTok),
                body: JSON.stringify({ filename: file, content: b64(`<!DOCTYPE html><html><body><h1>${BODY}</h1></body></html>`), name: 'Team Tool', description: 'd', category: 'utility', tags: [] }) });
            assert(pub.status === 201, `publish ${pub.status}: ${JSON.stringify(pub.body)}`);
            const s = await settings({ name: 'Team Tool' });
            assert(s.status === 200 && s.body.data.listing === 'unlisted' && s.body.data.open_to === 'signed-in', `settings: ${JSON.stringify(s.body.data)}`);
        });

        await test('the apex read: no account → 401, a browser → the open page, another account → the app', async () => {
            const anon = await json(`/v1/apps/${owner}/${file}`, { headers: { Accept: 'application/json' } });
            assert(anon.status === 401 && anon.body.error?.code === 'SIGN_IN_REQUIRED', `anon ${anon.status} ${JSON.stringify(anon.body.error)}`);
            const browser = await fetch(`${BASE}/v1/apps/${owner}/${file}?mode=inline`, { redirect: 'manual', headers: { Accept: 'text/html' } });
            assert(browser.status === 302 && (browser.headers.get('location') ?? '').startsWith('/v1/app-open?app='), `browser ${browser.status} ${browser.headers.get('location')}`);
            const other = await fetch(`${BASE}/v1/apps/${owner}/${file}`, { headers: auth(outsiderTok) });
            assert(other.status === 200 && (await other.text()).includes(BODY), `another account ${other.status}`);
        });

        await test('the app origin serves the app only with a grant; a browser without one goes to the open page', async () => {
            await fetch(`${BASE}/v1/apps/${owner}/${file}?mode=inline`, { redirect: 'manual', headers: auth(ownerTok) });   // assigns the subdomain
            const none = await onOrigin(sub, '/');
            assert(none.status === 302 && (none.header('location') ?? '').includes('/v1/app-open?app='), `no grant: ${none.status} ${none.header('location')}`);
            assert(!none.body.includes(BODY), 'the origin served the app without a grant');
            const open = await json(`/v1/apps/${owner}/${file}/open`, { method: 'POST', headers: auth(outsiderTok), body: '{}' });
            assert(open.status === 200, `open ${open.status} ${JSON.stringify(open.body)}`);
            const u = new URL(open.body.data.url);
            const h = await hop(sub, `${u.pathname}${u.search}`);
            assert(h.res.status === 302 && h.cookie !== '', `the grant hop: ${h.res.status} ${h.res.header('location')}`);
            const page = await onOrigin(sub, h.res.header('location')!, 'text/html', h.cookie);
            assert(page.status === 200 && page.body.includes(BODY), `granted: ${page.status}`);
            const anonOpen = await json(`/v1/apps/${owner}/${file}/open`, { method: 'POST', body: '{}' });
            assert(anonOpen.status === 401, `a stranger asked for the address: ${anonOpen.status}`);
        });

        await test('open_to an organism: a member opens it, an outsider is refused (403) on the apex and the open route', async () => {
            const s = await settings({ open_to: `organism:${orgId}` });
            assert(s.status === 200 && s.body.data.open_to === `organism:${orgId}`, `set organism: ${s.status} ${JSON.stringify(s.body)}`);
            const m = await json(`/v1/apps/${owner}/${file}/open`, { method: 'POST', headers: auth(memberTok), body: '{}' });
            assert(m.status === 200, `member open ${m.status}`);
            const o = await json(`/v1/apps/${owner}/${file}/open`, { method: 'POST', headers: auth(outsiderTok), body: '{}' });
            assert(o.status === 403 && o.body.error?.code === 'ACCESS_DENIED', `outsider open ${o.status} ${JSON.stringify(o.body.error)}`);
            const apex = await fetch(`${BASE}/v1/apps/${owner}/${file}`, { headers: auth(outsiderTok) });
            assert(apex.status === 403, `outsider apex ${apex.status}`);
            const own = await fetch(`${BASE}/v1/apps/${owner}/${file}`, { headers: auth(ownerTok) });
            assert(own.status === 200, `the owner always opens it: ${own.status}`);
        });

        await test('the catalogue says who opens it: the owner reads the organism, a member only the level, an outsider no row', async () => {
            const listed = await settings({ listing: 'listed' });
            assert(listed.status === 200, `list it ${listed.status}`);
            const rowOf = async (tok: string) => {
                const r = await json('/v1/apps?limit=200', { headers: auth(tok) });
                assert(r.status === 200, `listing ${r.status}`);
                return (r.body.data.apps as any[]).find(a => a.owner === owner && a.filename === file);
            };
            const own = await rowOf(ownerTok);
            assert(own?.open_to === `organism:${orgId}`, `the owner's row: ${JSON.stringify(own?.open_to)}`);
            // Changed on 2026-12-16 by decision 2026-12-17 (decision-the-app-listing-follows-the-app-s-audience):
            // an account outside the organism is shown no row; the level without the id now goes to a member.
            const seen = await rowOf(memberTok);
            assert(seen?.open_to === 'organism', `a member's row: ${JSON.stringify(seen?.open_to)}`);
            assert(!JSON.stringify(seen).includes(orgId), 'a member read the organism id');
            assert(await rowOf(outsiderTok) === undefined, 'an account outside the organism was shown the app');
            const back = await settings({ listing: 'unlisted' });
            assert(back.status === 200, `unlist it ${back.status}`);
        });

        await test('the open page is an SPA address: a reload of /v1/app-open serves the shell, not a 404', async () => {
            const page = await fetch(`${BASE}/v1/app-open?app=${encodeURIComponent(`${owner}/${file}`)}`, { headers: { Accept: 'text/html' } });
            const body = await page.text();
            assert(page.status === 200 && body.includes('/views/app-open.js'), `shell ${page.status}`);
        });

        await test('a grant for this app opens no other app', async () => {
            const pub2 = await json('/v1/apps', { method: 'POST', headers: auth(ownerTok),
                body: JSON.stringify({ filename: 'other-tool.html', content: b64('<!DOCTYPE html><html><body>OTHER</body></html>'), name: 'Other', description: 'd', category: 'utility', tags: [] }) });
            assert(pub2.status === 201, `publish 2 ${pub2.status}`);
            await fetch(`${BASE}/v1/apps/${owner}/other-tool.html?mode=inline`, { redirect: 'manual', headers: auth(ownerTok) });
            const m = await json(`/v1/apps/${owner}/${file}/open`, { method: 'POST', headers: auth(memberTok), body: '{}' });
            const grant = new URL(m.body.data.url).searchParams.get('access')!;
            const wrong = await onOrigin('other-tool', `/?access=${encodeURIComponent(grant)}`, 'application/json');
            assert(wrong.status === 404 && !wrong.body.includes('OTHER'), `a grant opened another app: ${wrong.status}`);
        });

        await test('the grant leaves the address: 302 without it, a host-only HttpOnly Lax cookie, and the cookie serves this app only', async () => {
            const m = await json(`/v1/apps/${owner}/${file}/open`, { method: 'POST', headers: auth(memberTok), body: '{}' });
            assert(m.status === 200, `member open ${m.status}`);
            const u = new URL(m.body.data.url);
            const grant = u.searchParams.get('access')!;
            const claims = claimsOf(grant);
            assert(claims.viewer === `${member}@${NODE_ID}` && claims.sub === `${owner}@${NODE_ID}`, `the grant names the person it was handed to: ${JSON.stringify(claims)}`);

            const h = await hop(sub, `/?keep=1&access=${encodeURIComponent(grant)}`);
            assert(h.res.status === 302, `the first request with the grant: ${h.res.status}`);
            const loc = h.res.header('location') ?? '';
            assert(loc === '/?keep=1', `the address without the grant, the rest kept: ${loc}`);
            assert((h.res.header('cache-control') ?? '').includes('no-store'), 'the hop must not be cached');
            assert(!h.res.body.includes(BODY), 'the hop carries none of the app');
            const attrs = h.line.split(';').map(s => s.trim().toLowerCase());
            assert(h.cookie === `aimeat_app_access=${grant}`, `the cookie carries the grant: ${h.line.slice(0, 60)}`);
            assert(attrs.includes('httponly') && attrs.includes('samesite=lax') && attrs.includes('path=/'), `cookie attributes: ${h.line}`);
            assert(!attrs.some(a => a.startsWith('domain=')), `the cookie is host-only: ${h.line}`);
            const maxAge = Number(attrs.find(a => a.startsWith('max-age='))?.slice(8));
            assert(maxAge > 3500 && maxAge <= 3600, `Max-Age is the grant's remaining hour: ${maxAge}`);

            const served = await onOrigin(sub, loc, 'text/html', h.cookie);
            assert(served.status === 200 && served.body.includes(BODY), `the cookie alone serves: ${served.status}`);
            const elsewhere = await onOrigin('other-tool', '/', 'application/json', h.cookie);
            assert(elsewhere.status === 404 && !elsewhere.body.includes('OTHER'), `the cookie opened another app's origin: ${elsewhere.status}`);
            const tampered = `aimeat_app_access=${grant.slice(0, -4)}${grant.endsWith('AAAA') ? 'BBBB' : 'AAAA'}`;
            const t = await onOrigin(sub, '/', 'application/json', tampered);
            assert(t.status === 404 && !t.body.includes(BODY), `a tampered cookie served: ${t.status}`);
            const tb = await onOrigin(sub, '/', 'text/html', tampered);
            assert(tb.status === 302 && (tb.header('location') ?? '').includes('/v1/app-open?app='), `a tampered cookie sends the browser to sign in: ${tb.status}`);
            assert(setCookies(tb).some(c => c.startsWith('aimeat_app_access=;')), 'the tampered cookie is cleared');
        });

        await test('FAILURE: an owner naming an organism they are not in is refused, and nothing in the same PATCH is written', async () => {
            const o2 = await json('/v1/organisms', { method: 'POST', headers: auth(outsiderTok), body: JSON.stringify({ name: 'Not Yours', type: 'team', visibility: 'private' }) });
            const foreign = o2.body.data.organism.id;
            const r = await settings({ name: 'Renamed By Mistake', open_to: `organism:${foreign}` });
            assert(r.status === 400 && /not an active member/.test(r.body.error?.message ?? ''), `refusal ${r.status} ${JSON.stringify(r.body.error)}`);
            const s = await settings({ forkable: false });
            assert(s.body.data.name === 'Team Tool' && s.body.data.open_to === `organism:${orgId}`, `something was written: ${JSON.stringify(s.body.data)}`);
            const bad = await settings({ open_to: 'everyone' });
            assert(bad.status === 400, `an unknown value: ${bad.status}`);
        });

        await test('the owner\'s own choice survives a new version: open to anyone stays open', async () => {
            const s = await settings({ open_to: 'anyone' });
            assert(s.status === 200 && s.body.data.open_to === 'anyone', `set anyone ${s.status}`);
            const pub = await json('/v1/apps', { method: 'POST', headers: auth(ownerTok),
                body: JSON.stringify({ filename: file, content: b64(`<!DOCTYPE html><html><body><h1>${BODY} v2</h1></body></html>`), name: 'Team Tool', description: 'd', category: 'utility', tags: [] }) });
            assert(pub.status === 201, `republish ${pub.status}`);
            const anon = await fetch(`${BASE}/v1/apps/${owner}/${file}`);
            assert(anon.status === 200 && (await anon.text()).includes('v2'), `anyone opens it: ${anon.status}`);
            const after = await settings({ forkable: false });
            assert(after.body.data.open_to === 'anyone' && after.body.data.listing === 'unlisted', `kept: ${JSON.stringify(after.body.data)}`);
        });

        // The first account of the node (`owner`) is its operator, so the owner of this app is another one.
        const carol = await registerOwner(BASE, `acccarol${stamp}`);
        const dave = await registerOwner(BASE, `accdave${stamp}`);
        const erin = await registerOwner(BASE, `accerin${stamp}`);
        await ownerOnlyTests(carol, dave, erin, { name: owner, token: ownerTok }, stamp);
        await closedLayoutTests(carol, dave, stamp);
    } finally {
        server.kill('SIGTERM');
        setTimeout(() => { if (!server.killed) server.kill('SIGKILL'); }, 3000);
        await new Promise(r => setTimeout(r, 500));
        cleanupDb();
    }
    finish();
}

main();

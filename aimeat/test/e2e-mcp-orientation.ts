/**
 * @file e2e-mcp-orientation.ts
 * @description E2E for what an agent meets when it connects: the `instructions` string in the
 *   initialize result, and the app's public web address on the MCP app tools. Self-spawns a server
 *   with the app origin provisioned (AIMEAT_APP_ORIGIN_ENABLED=true, AIMEAT_APP_HOST=apps.aimeat.test)
 *   — the shared CI runner pins that flag OFF, so this suite owns its server, the same way
 *   e2e-app-origin does. Verifies:
 *     - /v1/mcp initialize carries instructions naming aimeat_handbook_get as the way in;
 *     - /v2/mcp/agent names its own surface before the shared body;
 *     - aimeat_app_list and aimeat_app_get carry `url`, absolute, on the app host;
 *     - listing an app whose subdomain mapping is gone falls back to the shared path form and
 *       MINTS NOTHING (the whole reason the lister uses resolveAppUrls and not appOriginUrl);
 *     - a missing app is an error rather than an invented address;
 *     - aimeat_handbook_get serves the build specification in layers ("build-app", "build-app/<id>"),
 *       byte for byte what REST serves, and an unknown section is an error naming the real ones;
 *     - prompts/list offers the portal prompt packages and withholds the librarian templates that
 *       share their group, and prompts/get returns a body with the node values already filled.
 * @usage cd aimeat && pnpm exec node --import tsx test/e2e-mcp-orientation.ts
 * @version-history
 *   2026-12-25 — 17l: the index of the setting explanations is read part by part, on MCP and REST;
 *     a new concept moved the `ai` area to the second part.
 *   2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   2026-11-28 — 17r: the library reference, sections `lib` and `lib-<name>`, the same over MCP and REST.
 *   2026-11-28 — 17q: the kit reference, sections `kit` and `kit-<name>`, the same over MCP and REST.
 *   2026-11-28 — A part is held to HARD_PART_CHARS (50 000); 24 000 is the recommended size and no
 *     longer fails the suite (Jouni, 2026-11-28).
 *   2026-11-20 — 17c: the parts include `screens` (the phone and the desktop).
 *   2026-12-16 — 17s: the tour of one app's page, whose link names the app.
 *   2026-12-13 — 17s, 17t: tier "tours" and "tours/<id>", the guided tours of the node's own pages
 *     with the link that starts each, the same on MCP and REST, and a tour that does not exist on both.
 *   2026-11-19 — 15-17, 17e, 17f, 18, 19: the Classic specification and shells are retired; its
 *     addresses answer with the Atelier text behind a notice, and the shell read is shell-atelier.
 *   2026-11-19 — 17p: the Atelier platform index and its sections, the same over MCP and REST, 404 for an unknown one, and ?delivery=paste.
 *   2026-11-08 — 17b: the first part says which parts come before code by level.
 *   2026-11-05 — 17c, 17d: the Atelier specification has seven parts; `motion` was split from `look` in effc2bcaa.
 *   2026-10-16 — The node(s) this suite starts follow the run's backend (test/helpers/own-node-db.ts); they were SQLite on both runs (QA audit P1-02).
 *   2026-10-14 — 17n, 17o: tier "places" and "places/admin", where things are on the node's own
 *     pages, the same on MCP and REST, and a part that does not exist on both.
 *   2026-10-10 — 17j: an area longer than one part is split, and each part names the next (the
 *     Automation area had reached 28 292 characters and failed the size bound in the nightly sweep).
 *   2026-10-03 — Test 2 bounds the END of the agent surface line by the measured cut (2 052); the
 *     core alone now runs past the old start bound of 1 900.
 *   2026-10-21 — 17m: the refusal's list is checked for "start" first and ai.temperature in it, not
 *     for the two next to each other; the content class explanations come between them.
 *   2026-10-02 — 17l/17m: the setting explanations (tier "settings"), on MCP and REST, in three languages.
 *   2026-10-01 — 17j/17k: the feature map in parts (tier "features"), on MCP and REST, and the
 *     handbook's screen-only list.
 *   2026-09-27 — Agent-facing texts use industry terms: door, surface and the house became endpoint, tool, interface, page or this server (docs/coding-guidelines/shell-and-git.md).
 *   v1.1.0 — 2026-08-09 — Phase 4: the managed prompts a person picks (MCP prompts primitive).
 *   v1.0.0 — 2026-08-09 — Initial: MCP handshake instructions + the public app URL.
 */
import * as ed from '@noble/ed25519';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { createHash } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { waitForServer } from './helpers/wait-for-server.js';
import { authorizeParams, mcpPkce, tokenParams } from './helpers/mcp-oauth-pkce.js';
import { ownerSignIn, registerOwner } from './helpers/owner-login.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { HARD_PART_CHARS as HARD_PART } from '../src/services/builder/app-layers.js';

ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

const PORT = process.env.E2E_MCP_ORIENTATION_PORT ?? '28403';
const BASE = `http://localhost:${PORT}`;
const APP_HOST = 'apps.aimeat.test';
const NODE_ID = 'aimeat-local-001-dev';
const DB_PATH = resolve(process.cwd(), 'test/.test-mcp-orientation.db');
// The app origin inherits scheme and port from the apex baseUrl and swaps only the host, so
// locally the address carries the port. In prod the baseUrl has none and the suffix is empty.
const APP_ORIGIN = `http://${APP_HOST}:${PORT}`;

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
async function signMsg(privB64: string, message: string): Promise<string> {
    const sig = await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privB64, 'base64'));
    return Buffer.from(sig).toString('base64');
}
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

/** Parse an SSE body into the JSON-RPC messages it carried. */
function parseSSE(text: string): any[] {
    const out: any[] = [];
    for (const evt of text.split('\n\n')) {
        let data = '';
        for (const line of evt.trim().split('\n')) if (line.startsWith('data: ')) data += line.slice(6);
        if (data) { try { out.push(JSON.parse(data)); } catch { /* skip a partial frame */ } }
    }
    return out;
}

/**
 * A JSON-RPC caller bound to one MCP endpoint, holding its own session id. Each surface
 * (/v1/mcp, /v2/mcp/agent) is its own server with its own instructions, so the suite needs
 * one of these per surface rather than a single module-level session.
 */
function mcpClient(path: string, token: () => string) {
    let sessionId = '';
    return async function rpc(method: string, params: Record<string, any> = {}, id = 1) {
        const res = await fetch(`${BASE}${path}`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json, text/event-stream',
                Authorization: `Bearer ${token()}`,
                ...(sessionId ? { 'mcp-session-id': sessionId, 'mcp-protocol-version': '2025-03-26' } : {}),
            },
            body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        });
        const sid = res.headers.get('mcp-session-id');
        if (sid) sessionId = sid;
        const ct = res.headers.get('content-type') ?? '';
        let body: any;
        if (ct.includes('text/event-stream')) {
            const msgs = parseSSE(await res.text());
            body = msgs.find(m => m.id === id) ?? msgs[0] ?? {};
        } else {
            body = await res.json() as any;
        }
        return { status: res.status, body };
    };
}

/** The text a tool call returned, which every AIMEAT MCP tool serves as one text block. */
function toolText(body: any): string {
    return body?.result?.content?.[0]?.text ?? '';
}

function cleanupDb() {
    for (const f of [DB_PATH, DB_PATH + '-wal', DB_PATH + '-shm']) {
        try { if (existsSync(f)) unlinkSync(f); } catch { /* ignore */ }
    }
}

async function startServer(): Promise<ChildProcess> {
    cleanupDb();
    const db = await ownNodeDb(String(PORT), { sqlitePath: DB_PATH });
    const env = {
        ...process.env,
        ...db.env,
        AIMEAT_PORT: PORT,
        AIMEAT_BASE_URL: BASE,
        AIMEAT_NODE_ID: NODE_ID,
        AIMEAT_APP_HOST: APP_HOST,
        AIMEAT_APP_ORIGIN_ENABLED: 'true',
        AIMEAT_RL_GLOBAL: '10000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_WORK: '1000',
        AIMEAT_RL_MEMORY: '1000', AIMEAT_RL_CATALOGUE: '10000',
        AIMEAT_DEFAULT_AGENT_SCOPES: '*',
    };
    const child = spawn('node', [...nodeEntryArgs(), 'start', ...db.args],
        { env, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
    return waitForServer(child, BASE, { label: 'the orientation node' });
}

async function main() {
    const server = await startServer();
    try {
        const stamp = Date.now() % 100000;
        const operatorName = `mcporientop${stamp}`;
        const ownerName = `mcporient${stamp}`;
        const agentName = 'orientagent';
        const filename = 'orient-demo.html';
        // The subdomain publish derives from the filename, so the suite knows it in advance.
        const SUB = 'orient-demo';
        const HTML = '<!DOCTYPE html><html><body><h1>orientation demo</h1></body></html>';

        let operatorToken = '';
        let ownerToken = '';
        let agentGaii = '';
        let agentPrivKey = '';
        let mcpToken = '';

        const v1 = mcpClient('/v1/mcp', () => mcpToken);
        const v2agent = mcpClient('/v2/mcp/agent', () => mcpToken);

        console.log('\n=== MCP Orientation E2E (instructions + public app URL) ===\n');
        console.log(`Phase 0: Setup (app origin ON, app host ${APP_HOST})`);

        await test('register the operator (first real owner)', async () => {
            const operator = await registerOwner(BASE, operatorName);
            const { status, body } = operator.registration;
            assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
            operatorToken = operator.token;
        });

        await test('register the GHII owner MCP will connect as', async () => {
            const { status, body } = await json('/v1/ghii', {
                method: 'POST',
                body: JSON.stringify({ username: ownerName, display_name: 'MCP Orientation Test', password: 'McpOrient1234' }),
            });
            assert(status === 201, `ghii status ${status}: ${JSON.stringify(body)}`);
            const tok = await ownerSignIn(BASE, ownerName, 'McpOrient1234');
            assert(tok.body.ok === true, `owner token: ${JSON.stringify(tok.body.error)}`);
            ownerToken = tok.body.data.token;
        });

        await test('register the agent', async () => {
            const { status, body } = await json('/v1/agents', {
                method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
                body: JSON.stringify({ name: agentName, owner: ownerName, capabilities: ['apps'], model: 'gpt-4o' }),
            });
            assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
            agentGaii = body.data.agent.gaii;
            agentPrivKey = body.data.private_key;
        });

        await test('OAuth client registration + token exchange', async () => {
            const reg = await json('/v1/mcp/register', {
                method: 'POST', body: JSON.stringify({ client_name: 'MCP Orientation Test Client', redirect_uris: [] }),
            });
            assert(reg.status === 201, `register status ${reg.status}`);
            const ts = new Date().toISOString();
            const sig = await signMsg(agentPrivKey, agentGaii + NODE_ID + ts);
            const pkce = mcpPkce(BASE);
            const params = new URLSearchParams({ response_type: 'code', client_id: reg.body.client_id, gaii: agentGaii, signature: sig, timestamp: ts, ...authorizeParams(pkce) });
            const auth = await json(`/v1/mcp/authorize?${params}`);
            assert(typeof auth.body.code === 'string', 'has auth code');
            const tok = await json('/v1/mcp/token', {
                method: 'POST',
                body: JSON.stringify({
                    grant_type: 'authorization_code', code: auth.body.code,
                    client_id: reg.body.client_id, client_secret: reg.body.client_secret,
                    ...tokenParams(pkce),
                }),
            });
            assert(tok.status === 200, `token status ${tok.status}`);
            mcpToken = tok.body.access_token;
        });

        await test('publish an app', async () => {
            const { status, body } = await json('/v1/apps', {
                method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
                body: JSON.stringify({
                    filename, content: b64(HTML), name: 'Orientation Demo',
                    description: 'An app whose address the chat should be able to hand over',
                    category: 'utility', tags: ['demo'],
                }),
            });
            assert(status === 201, `publish status ${status}: ${JSON.stringify(body)}`);
        });

        // ── Phase 1: the orientation an agent reads before it has called anything ──
        console.log('\nPhase 1: the initialize result orients the agent');

        await test('1. /v1/mcp initialize carries instructions naming the way in', async () => {
            const { status, body } = await v1('initialize', {
                protocolVersion: '2025-03-26', capabilities: {},
                clientInfo: { name: 'MCP Orientation E2E', version: '1.0.0' },
            });
            assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
            const instructions = body.result?.instructions;
            assert(typeof instructions === 'string' && instructions.length > 0, `expected an instructions string, got ${JSON.stringify(instructions)}`);
            assert(instructions.includes('aimeat_handbook_get'), 'instructions name aimeat_handbook_get as the entry point');
            assert(instructions.includes('aimeat_app_list'), 'instructions name aimeat_app_list');
        });

        await test('2. /v2/mcp/agent names its own surface, after what every agent has to act on', async () => {
            const { status, body } = await v2agent('initialize', {
                protocolVersion: '2025-03-26', capabilities: {},
                clientInfo: { name: 'MCP Orientation E2E', version: '1.0.0' },
            });
            assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
            const instructions = body.result?.instructions ?? '';
            // Until 2026-09-18 the surface line came first. Several clients cut the instructions at
            // about 2 kB, so what an agent acts on now leads and the surface line follows it; both
            // still arrive inside the part a cutting client shows.
            // The bound is where a client was measured to cut (2 052), applied to the END of the line:
            // the core alone now runs past 1 900, so a start bound of 1 900 could no longer hold.
            const core = instructions.indexOf('aimeat_handbook_get first');
            const line = "This interface is the owner's own agent: their memory, tasks, messages, knowledge and discovery.";
            const surface = instructions.indexOf(line);
            assert(core >= 0 && core < 400, `the way in leads, at ${core}`);
            assert(surface > core && surface + line.length <= 2052,
                `the agent surface still introduces itself inside the cut, from ${surface} to ${surface + line.length}`);
        });

        // ── Phase 2: the address a person can open ──
        console.log('\nPhase 2: the app tools carry an address a person can open');

        await test('3. aimeat_app_list carries an absolute url on the app host', async () => {
            const { body } = await v1('tools/call', { name: 'aimeat_app_list', arguments: {} }, 100);
            const listed = JSON.parse(toolText(body));
            const app = listed.apps.find((a: any) => a.filename === filename);
            assert(!!app, `the published app is listed: ${toolText(body).slice(0, 200)}`);
            assert(typeof app.url === 'string', `url is a string, got ${JSON.stringify(app.url)}`);
            assert(app.url === `http://${SUB}.${APP_HOST}:${PORT}/`, `url is the app's own subdomain, got ${app.url}`);
            // The node-relative download path stays, since it is a different thing from the address.
            assert(app.download_url.startsWith('/v1/apps/'), `download_url unchanged, got ${app.download_url}`);
        });

        await test('4. aimeat_app_get carries the same url', async () => {
            const { body } = await v1('tools/call', { name: 'aimeat_app_get', arguments: { owner: ownerName, filename } }, 101);
            const detail = JSON.parse(toolText(body));
            assert(detail.url === `http://${SUB}.${APP_HOST}:${PORT}/`, `detail url, got ${detail.url}`);
        });

        // ── Phase 3: listing reads, and never assigns ──
        console.log('\nPhase 3: listing an app resolves its address without minting one');

        await test('5. with the subdomain mapping gone, listing falls back to the path form and mints nothing', async () => {
            const before = await json('/v1/admin/subdomains', { headers: { Authorization: `Bearer ${operatorToken}` } });
            assert(before.status === 200, `admin list status ${before.status}: ${JSON.stringify(before.body)}`);
            const mapping = before.body.data.sites.find((s: any) => s.subdomain === SUB);
            assert(!!mapping, `the publish assigned "${SUB}": ${JSON.stringify(before.body.data.sites)}`);

            const del = await json(`/v1/admin/subdomains/${SUB}`, { method: 'DELETE', headers: { Authorization: `Bearer ${operatorToken}` } });
            assert(del.status === 200, `delete status ${del.status}: ${JSON.stringify(del.body)}`);

            const afterDelete = await json('/v1/admin/subdomains', { headers: { Authorization: `Bearer ${operatorToken}` } });
            const countAfterDelete = afterDelete.body.data.total;

            const { body } = await v1('tools/call', { name: 'aimeat_app_list', arguments: {} }, 102);
            const app = JSON.parse(toolText(body)).apps.find((a: any) => a.filename === filename);
            assert(app.url === `${APP_ORIGIN}/${encodeURIComponent(ownerName)}/${encodeURIComponent(filename)}`,
                `expected the shared path form, got ${app.url}`);

            // appOriginUrl would have minted a fresh mapping here. resolveAppUrls only reads, so a
            // listing of someone's whole catalogue leaves the subdomain table exactly as it found it.
            const afterList = await json('/v1/admin/subdomains', { headers: { Authorization: `Bearer ${operatorToken}` } });
            assert(afterList.body.data.total === countAfterDelete,
                `listing minted ${afterList.body.data.total - countAfterDelete} subdomain(s)`);
        });

        await test('6. an app that does not exist is an error, with no address invented', async () => {
            const { body } = await v1('tools/call', { name: 'aimeat_app_get', arguments: { owner: ownerName, filename: 'no-such-app.html' } }, 103);
            assert(body.result?.isError === true, `expected isError, got ${JSON.stringify(body.result).slice(0, 200)}`);
            assert(!toolText(body).includes(APP_HOST), `the error names no address: ${toolText(body)}`);
        });

        // ── Phase 4: the managed prompts a person picks ──
        console.log('\nPhase 4: the node offers its prompt packages as MCP prompts');

        await test('7. prompts/list offers the portal packages and leaves the service templates out', async () => {
            const { status, body } = await v1('prompts/list', {}, 200);
            assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
            const names: string[] = (body.result?.prompts ?? []).map((p: any) => p.name);
            assert(names.length > 0, `expected prompts, got ${JSON.stringify(body.result)}`);
            for (const want of ['app-builder-game', 'platform-mcp', 'manifest-architect', 'csm-builder']) {
                assert(names.includes(want), `offers ${want}; got ${names.join(', ')}`);
            }
            // The librarian and living-document templates share the `builders` group with the
            // packages above, and a person has no use for them: they take a note from a service.
            for (const internal of ['notebook-classify', 'notebook-plan', 'notebook-distribute', 'living-author']) {
                assert(!names.includes(internal), `${internal} is node machinery and stays off the picker`);
            }
            // Tier handbooks are for the model, and aimeat_handbook_get already serves them.
            assert(!names.some(n => n.startsWith('tier-')), `no tier handbooks on the picker; got ${names.join(', ')}`);
        });

        await test('8. a prompt names itself, and asks only for what the node cannot fill', async () => {
            const { body } = await v1('prompts/list', {}, 201);
            const entry = (body.result?.prompts ?? []).find((p: any) => p.name === 'platform-app-builder');
            assert(!!entry, 'platform-app-builder is offered');
            assert(typeof entry.title === 'string' && entry.title.length > 0, `has a title, got ${JSON.stringify(entry.title)}`);
            assert(typeof entry.description === 'string' && entry.description.length > 0, 'has a description');
            const args: string[] = (entry.arguments ?? []).map((a: any) => a.name);
            // node_url and node_id are things the session knows, so the person is never asked.
            assert(!args.includes('node_url') && !args.includes('node_id'), `node-known variables stay off the form; got ${args.join(', ')}`);
            // Until 2026-09-18 this also asserted agent_count and action_count as offered arguments.
            // The prompt became a short pointer to /v1/prompts/build-app and no longer declares them
            // (instruction review: it taught a registration contract that never existed), and no
            // pickable seed declares a variable the node cannot fill, so that half has no subject.
            assert(!args.includes('agent_count') && !args.includes('action_count'), `the pointer prompt asks the person for nothing but a language; got ${args.join(', ')}`);
            assert(args.includes('language'),`language is offered so a Finnish body can be asked for; got ${args.join(', ')}`);
        });

        await test('9. prompts/get returns the body with the node values already substituted', async () => {
            const { status, body } = await v1('prompts/get', { name: 'platform-mcp', arguments: {} }, 202);
            assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
            const messages = body.result?.messages ?? [];
            assert(messages.length > 0, `has messages, got ${JSON.stringify(body.result)}`);
            const text = messages[0]?.content?.text ?? '';
            assert(messages[0]?.role === 'user', `the prompt arrives as the person's turn, got ${messages[0]?.role}`);
            assert(text.includes(BASE), `node_url is filled in, got: ${text.slice(0, 200)}`);
            assert(!text.includes('{{node_url}}'), 'no placeholder is left for the person to fix');
        });

        await test('10. a prompt that does not exist is an error about the NAME, not the method', async () => {
            const { body } = await v1('prompts/get', { name: 'no-such-prompt', arguments: {} }, 203);
            assert(body.error !== undefined, `expected a JSON-RPC error, got ${JSON.stringify(body).slice(0, 200)}`);
            // -32601 is "method not found", which is what a server offering no prompts at all
            // answers. Anything else means prompts/get is served and this one name is unknown.
            assert(body.error.code !== -32601, `the server serves prompts/get: ${JSON.stringify(body.error)}`);
        });

        // ── Phase 5: the app index as an MCP App ──
        console.log('\nPhase 5: the app index is a page the host can render in the conversation');

        await test('11. aimeat_app_list points at a ui:// page, by BOTH meta keys', async () => {
            const { body } = await v1('tools/list', {}, 300);
            const tool = (body.result?.tools ?? []).find((t: any) => t.name === 'aimeat_app_list');
            assert(!!tool, 'aimeat_app_list is listed');
            const want = 'ui://aimeat/app-index.html';
            // The nested key is the one the prose names, and it is what makes a host treat the
            // tool as having a page at all. The flat key is what the host fetches by. Asserting
            // only the nested one is exactly the gap that let an empty frame ship: Claude grouped
            // the tool under "Interactive tools" and then never requested the page.
            assert(tool._meta?.ui?.resourceUri === want, `_meta.ui.resourceUri, got ${JSON.stringify(tool._meta)}`);
            assert(tool._meta?.['ui/resourceUri'] === want, `_meta["ui/resourceUri"], got ${JSON.stringify(tool._meta)}`);
        });

        await test('11b. the page is discoverable in resources/list, not only by direct read', async () => {
            const { body } = await v1('resources/list', {}, 304);
            const entry = (body.result?.resources ?? []).find((r: any) => r.uri === 'ui://aimeat/app-index.html');
            assert(!!entry, `listed among resources, got ${JSON.stringify((body.result?.resources ?? []).map((r: any) => r.uri))}`);
            assert(entry.mimeType === 'text/html;profile=mcp-app', `listed with the MCP App mime type, got ${entry.mimeType}`);
        });

        await test('12. that page is served as an MCP App resource', async () => {
            const { status, body } = await v1('resources/read', { uri: 'ui://aimeat/app-index.html' }, 301);
            assert(status === 200, `status ${status}: ${JSON.stringify(body).slice(0, 200)}`);
            const entry = (body.result?.contents ?? [])[0];
            assert(!!entry, `has contents, got ${JSON.stringify(body.result)}`);
            assert(entry.mimeType === 'text/html;profile=mcp-app', `the MCP App mime type, got ${entry.mimeType}`);
            assert(entry.text.startsWith('<!DOCTYPE html>'), 'is an HTML document');
            assert(entry.text.includes('ui/initialize'), 'speaks the MCP Apps handshake');
            assert(entry.text.includes('ui/notifications/tool-result'), 'listens for the tool result');
        });

        await test('13. the page loads nothing from anywhere (the sandbox CSP denies by default)', async () => {
            const { body } = await v1('resources/read', { uri: 'ui://aimeat/app-index.html' }, 302);
            const html: string = body.result.contents[0].text;
            // An external load would be refused by the host's deny-by-default policy and the frame
            // would render half-built, with nothing in the tool result to explain it. Declaring an
            // origin in _meta.ui.csp is the way to add one, and it is a decision worth failing over.
            for (const forbidden of ['src="http', "src='http", 'href="http', "href='http", 'src="//', '@import', 'fetch(']) {
                assert(!html.includes(forbidden), `page is self-contained; found ${forbidden}`);
            }
        });

        await test('13b. the page drives the OFFICIAL client, not a hand-written one', async () => {
            const { body } = await v1('resources/read', { uri: 'ui://aimeat/app-index.html' }, 306);
            const html: string = body.result.contents[0].text;
            // Two hand-written clients shipped before this and both failed in Claude for reasons
            // no document states, each showing an empty frame and no error. The library is the
            // only party that knows this dialect, so the guard is that it is present and used.
            assert(html.includes('globalThis.__AIMEAT_MCP_APP ='), 'the ext-apps bundle is inlined and its App exposed');
            assert(html.includes('const App = globalThis.__AIMEAT_MCP_APP'), 'the page takes App from the bundle');
            assert(html.includes('app.connect()'), 'the page lets the library run the handshake');
            assert(html.includes('ui/initialize'), 'the inlined bundle carries the handshake');
            // A page that hand-rolls the wire again would post these itself.
            assert(!html.includes("window.parent.postMessage"), 'no hand-written postMessage client');
            assert(html.length > 200_000, `the bundle is really inlined, page is ${html.length} bytes`);
        });

        await test('14. an unknown ui:// page is an error rather than an empty frame', async () => {
            const { body } = await v1('resources/read', { uri: 'ui://aimeat/no-such-page.html' }, 303);
            assert(body.error !== undefined, `expected a JSON-RPC error, got ${JSON.stringify(body).slice(0, 200)}`);
        });

        console.log('\nPhase 6: the build specification over MCP');

        // Until 2026-09-18 the handbook tool answered "Prompt not found" for build-app, because the
        // specification is code-built and the tool read managed prompts only, so a chat connected
        // over MCP built apps without it.
        // The Classic specification was retired on 2026-11-19. Its addresses stay, because prompts and
        // models carry them, and answer with the Atelier specification behind a notice that says so
        // (services/builder/classic-retired.ts).
        await test('15. tier "build-app" returns the Atelier first part behind the retired notice, the same text REST serves', async () => {
            const { body } = await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'build-app' } }, 400);
            assert(!body.result?.isError, `not an error: ${toolText(body).slice(0, 160)}`);
            const start = toolText(body);
            const rest = await fetch(`${BASE}/v1/prompts/build-app/sections/start?format=txt`).then(r => r.text());
            assert(start === rest, `the MCP part equals the REST part (${start.length} vs ${rest.length})`);
            assert(start.length < HARD_PART, `one tool result carries it: ${start.length} characters`);
            assert(start.startsWith('## This address now serves the Atelier specification'), 'it says first that Classic is retired');
            const atelierStart = await fetch(`${BASE}/v1/prompts/build-app-atelier/sections/start?format=txt`).then(r => r.text());
            assert(start.endsWith(atelierStart), 'after the notice it is the Atelier first part, unchanged');
            assert(!/### Auth Pattern|Choose the app's shape/.test(start), 'no Classic sign-in or tier section is in it');
        });

        await test('15b. a Classic part or section id answers with its Atelier place; the list is the Atelier one', async () => {
            const list = await json('/v1/prompts/build-app/sections');
            assert(list.body.data.retired === true, 'the list says the specification is retired');
            assert(list.body.data.parts.map((p: any) => p.id).join() === 'start,genre,libraries,book,patterns,screens,look,motion', `the Atelier parts: ${JSON.stringify(list.body.data.parts)}`);
            assert(list.body.data.sections.some((s: any) => s.id === 'group'), 'the platform sections are listed');
            const data = toolText((await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'build-app/data' } }, 410)).body);
            const storage = await fetch(`${BASE}/v1/prompts/build-app-atelier/sections/data-storage?format=txt`).then(r => r.text());
            assert(data === storage, 'Classic part `data` is the Atelier platform section data-storage');
            const core = await fetch(`${BASE}/v1/prompts/build-app/core?format=txt`).then(r => r.text());
            assert(core.startsWith('## This address now serves the Atelier specification'), 'the core address says so too');
        });

        await test('16. "build-app/<id>" returns the Atelier section of that id; the whole text is the paste delivery', async () => {
            const { body } = await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'build-app/group' } }, 401);
            const section = toolText(body);
            const atelier = await fetch(`${BASE}/v1/prompts/build-app-atelier/sections/group?format=txt`).then(r => r.text());
            assert(section === atelier, `the section is the Atelier one: ${section.slice(0, 60)}`);
            const fullTxt = await fetch(`${BASE}/v1/prompts/build-app?format=txt`).then(r => r.text());
            assert(fullTxt.startsWith('## This address now serves the Atelier specification') && fullTxt.includes('## When the app is ready'),
                'the whole text is the notice and the paste delivery, with how the file comes back');
            const full = await json('/v1/prompts/build-app');
            assert(full.body.data.retired === true && /^atelier-/.test(full.body.data.spec_token), `the envelope says retired and carries the Atelier token: ${full.body.data.spec_token}`);
        });

        await test('17. a Classic id with no Atelier place is an error that lists the ids there are, on both doors', async () => {
            // `shape` was the Classic section where a builder chose T1/T2/T3.
            const { body } = await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'build-app/shape' } }, 402);
            assert(body.result?.isError === true, 'MCP: isError');
            assert(toolText(body).includes('retired') && toolText(body).includes('platform'), `MCP says retired and names the real ids: ${toolText(body).slice(0, 200)}`);
            const rest = await json('/v1/prompts/build-app/sections/shape');
            assert(rest.status === 404, `REST 404, got ${rest.status}`);
            assert(String(rest.body.error?.message).includes('from-classic'), 'REST lists the real ids');
        });

        // The ATELIER specification had no MCP door until 2026-09-19. It is the track a new app is
        // built on, and a chat could not open its guide: 68 kB of text in a 207 kB HTTP answer.
        await test('17b. tier "build-app-atelier" returns its first part, which names the others and what comes before code', async () => {
            const { body } = await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'build-app-atelier' } }, 403);
            assert(!body.result?.isError, `not an error: ${toolText(body).slice(0, 160)}`);
            const start = toolText(body);
            const rest = await fetch(`${BASE}/v1/prompts/build-app-atelier/sections/start?format=txt`).then(r => r.text());
            assert(start === rest, `the MCP part equals the REST part (${start.length} vs ${rest.length})`);
            assert(start.length < HARD_PART, `one tool result carries it: ${start.length} characters`);
            const full = await json('/v1/prompts/build-app-atelier');
            assert(start.includes(full.body.data.spec_token), 'it names the Atelier spec token');
            // By level since 2026-11-08 (B): `libraries` and `patterns` always, `genre` and `book` on `fine`;
            // `screens` (the phone and the desktop) beside them since 2026-11-20.
            assert(/Read `libraries`, `patterns` and `screens` BEFORE you write any code, and on `fine` `genre` and `book` too/.test(start), 'it says which parts come before code');
        });

        await test('17c. the Atelier parts each arrive whole, and between them carry the whole specification', async () => {
            const fullTxt = await fetch(`${BASE}/v1/prompts/build-app-atelier?format=txt`).then(r => r.text());
            const list = await json('/v1/prompts/build-app-atelier/sections');
            assert(list.body.data.parts.map((p: any) => p.id).join() === 'start,genre,libraries,book,patterns,screens,look,motion', `the parts in order: ${JSON.stringify(list.body.data.parts)}`);
            let carried = 0;
            for (const p of list.body.data.parts) {
                const { body } = await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'build-app-atelier/' + p.id } }, 404);
                const text = toolText(body);
                assert(text.length === p.chars && text.length < HARD_PART, `${p.id}: ${text.length} characters, listed as ${p.chars}`);
                carried += text.length;
            }
            // The parts add one index to the text and drop nothing.
            assert(carried >= fullTxt.length, `the parts carry at least the whole text: ${carried} of ${fullTxt.length}`);
            const genre = toolText((await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'build-app-atelier/genre' } }, 405)).body);
            assert(genre.startsWith('## Start from a GENRE'), `the genre part opens at its heading: ${genre.slice(0, 60)}`);
            // A part gathers sections that are not neighbours in the whole text, so each SECTION of
            // it is what has to be found there unchanged.
            for (const section of genre.split(/\n(?=## )/)) assert(fullTxt.includes(section), `unchanged in the whole text: ${section.slice(0, 50)}`);
        });

        await test('17g. part libraries arrives with what the Design Book holds, and a search given nothing answers the same page', async () => {
            const libs = toolText((await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'build-app-atelier/book'} }, 408)).body);
            assert(libs.includes('## What the Design Book holds'), `the map is in the part: ${libs.slice(-200)}`);
            assert(/### GENRES[^\n]*\n- `genre-[a-z]+` \[(?:fixed colours|follows the theme)\]: /.test(libs), 'genres come first, each with its light');
            const rest = await fetch(`${BASE}/v1/prompts/build-app-atelier/sections/book?format=txt`).then(r => r.text());
            assert(libs === rest, `the MCP part equals the REST part (${libs.length} vs ${rest.length})`);
            // The map is joined when the part is served: inside the digested text it would change the
            // spec token with every published part, and refuse every build that was under way.
            const fullTxt = await fetch(`${BASE}/v1/prompts/build-app-atelier?format=txt`).then(r => r.text());
            assert(!fullTxt.includes('## What the Design Book holds'), 'the map is not part of the text the spec token digests');
            const bare = toolText((await v1('tools/call', { name: 'aimeat_designbook_search', arguments: {} }, 409)).body);
            assert(bare.startsWith('## What the Design Book holds'), `a search given nothing answers the page: ${bare.slice(0, 80)}`);
            const shelf = await json('/v1/designbook?limit=200');
            for (const p of shelf.body.data.parts as any[]) assert(bare.includes('`' + p.id + '`'), `the page names ${p.id}`);
            const word = toolText((await v1('tools/call', { name: 'aimeat_designbook_search', arguments: { kind: 'genre' } }, 411)).body);
            assert(word.trimStart().startsWith('{'), 'a search given a kind still answers rows');
        });

        await test('17h. the specification says how a Design Book part reaches a genre fork, and the proposal owes a line about the Book', async () => {
            // No genre mounts a mosaic, and only a mosaic draws the stored arrangement an adopt
            // writes: until this text existed the two instructions excluded each other.
            const patterns = toolText((await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'build-app-atelier/book' } }, 412)).body);
            assert(patterns.includes('THE WORKING SCREEN IS A MOSAIC INSIDE THE GENRE'), 'part patterns says where the mosaic goes in a genre fork');
            assert(/target: '#work'/.test(patterns) && patterns.includes('name="aimeat-book-parts"') && patterns.includes('id="aimeat-layout"'),
                'with the mount, the parts named in the head and the layout carried as data, which the publish records');
            assert(patterns.length < HARD_PART, `and the part still fits one tool result: ${patterns.length}`);
            const start = toolText((await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'build-app-atelier' } }, 413)).body);
            assert(start.includes('From the Design Book I take nothing, because'), 'the proposal owes the line, in both of its shapes');
        });

        await test('17i. the reasons have an MCP door: the builder is told to write down why, the queue is one search, and keep is the owner\'s word', async () => {
            const patterns = toolText((await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'build-app-atelier/book' } }, 414)).body);
            assert(patterns.includes('id="aimeat-build-notes"') && patterns.includes('NOTHING GOES INTO THE BOOK BECAUSE A BUILD IS FINISHED'),
                'the specification asks for the reasons and says when the Book hears of them');
            assert(patterns.length < HARD_PART, `the part still fits one tool result: ${patterns.length}`);
            const queue = JSON.parse(toolText((await v1('tools/call', { name: 'aimeat_designbook_search', arguments: { view: 'reasons' } }, 415)).body));
            assert(Array.isArray(queue.made) && Array.isArray(queue.passed_over) && /not measurements/.test(queue.note), `the queue answers, and says how to read it: ${JSON.stringify(Object.keys(queue))}`);
            const none = await v1('tools/call', { name: 'aimeat_designbook_keep', arguments: { filename: 'no-such-app.html' } }, 416);
            assert(none.body.result?.isError === true && /NOT_FOUND/.test(toolText(none.body)), `keeping an app that is not there is an error in words: ${toolText(none.body).slice(0, 160)}`);
            const handbook = toolText((await v1('tools/call', { name: 'aimeat_handbook_get', arguments: {} }, 417)).body);
            assert(handbook.includes('aimeat_designbook_keep'), 'the handbook every agent reads first says what to do when the person says an app turned out well');
        });

        await test('17d. an Atelier part that does not exist is an error that names the ones there are', async () => {
            const { body } = await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'build-app-atelier/no-such-part' } }, 406);
            assert(body.result?.isError === true, 'MCP: isError');
            assert(/start, genre, libraries, book, patterns, screens, look, motion/.test(toolText(body)), `it names the parts: ${toolText(body).slice(0, 200)}`);
        });

        // The platform sections (services/builder/atelier-platform.ts): what only some apps need, once
        // only in the Classic specification. Part `start` names the index, the index names each
        // section with its situation, and MCP and REST answer the same text.
        await test('17p. the Atelier platform index and a platform section arrive the same over MCP and REST', async () => {
            const start = toolText((await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'build-app-atelier' } }, 480)).body);
            assert(start.includes('- `platform` —'), 'part start names the platform index');
            const index = toolText((await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'build-app-atelier/platform' } }, 481)).body);
            assert(index.includes('- `group` —') && index.includes('- `server-side` —'), `the index names its sections: ${index.slice(0, 200)}`);
            const group = toolText((await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'build-app-atelier/group' } }, 482)).body);
            const rest = await fetch(`${BASE}/v1/prompts/build-app-atelier/sections/group?format=txt`).then(r => r.text());
            assert(group === rest && group.startsWith('## '), `section group equals REST: ${group.slice(0, 120)}`);
            assert(!/\bT[123]\b|shell-pure-client|onSession/.test(group), 'the section teaches no Classic tier or shell');
            const one = await json('/v1/prompts/build-app-atelier/sections/server-side');
            assert(one.body.data.kind === 'section' && /aimeat-extension-builder/.test(one.body.data.prompt), 'server-side is a section that names the extension skill');
            const list = await json('/v1/prompts/build-app-atelier/sections');
            const sections = list.body.data.sections as Array<{ id: string; when: string }>;
            assert(sections.some(s => s.id === 'public-intake' && s.when.length > 0), 'the list carries each section with its situation');
            const full = await fetch(`${BASE}/v1/prompts/build-app-atelier?format=txt`).then(r => r.text());
            assert(!full.includes('## Server-side work'), 'the platform sections are not in the whole text');
            const missing = await fetch(`${BASE}/v1/prompts/build-app-atelier/sections/no-such-section`);
            assert(missing.status === 404, `an unknown section is 404, got ${missing.status}`);
            // An AI that cannot connect gets the same text with a preface and the way the file comes back.
            const paste = await fetch(`${BASE}/v1/prompts/build-app-atelier?delivery=paste&format=txt`).then(r => r.text());
            assert(paste.startsWith('## Before you start: you are not connected') && paste.includes('## When the app is ready') && paste.includes(full),
                'the paste delivery wraps the whole text with the preface and the publish-by-hand section');
        });

        // The kit's reference (services/builder/atelier-kit.ts): what a builder with no browser reads
        // in place of the library's source. The index names every function, `kit-<name>` answers one.
        await test('17q. the kit reference: the index and one function arrive the same over MCP and REST', async () => {
            const index = toolText((await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'build-app-atelier/kit' } }, 483)).body);
            assert(index.startsWith('## The kit') && index.includes('- `form`') && index.includes('- `mosaic`'), `the index names the kit's functions: ${index.slice(0, 160)}`);
            assert(index.length < 24_000, `the index fits one tool result: ${index.length}`);
            const form = toolText((await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'build-app-atelier/kit-form' } }, 484)).body);
            assert(form.includes('AIMEAT.atelier.form(spec)') && form.includes('fields: FormField[]') && form.includes('@typedef {object} FormField'), `one function whole, with its options and their types: ${form.slice(0, 200)}`);
            const rest = await fetch(`${BASE}/v1/prompts/build-app-atelier/sections/kit-form?format=txt`).then(r => r.text());
            assert(rest === form, 'REST answers the same text');
            const { body } = await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'build-app-atelier/kit-no-such-part' } }, 485);
            assert(body.result?.isError === true, 'a name the kit does not have is refused');
            const platform = toolText((await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'build-app-atelier/platform' } }, 486)).body);
            assert(platform.includes('- `kit` —'), 'the platform index names the kit reference');
        });

        // The libraries beside the kit (services/builder/lib-reference.ts): sign-in, data, words, formats.
        await test('17r. the library reference: the index and the sign-in library arrive the same over MCP and REST', async () => {
            const index = toolText((await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'build-app-atelier/lib' } }, 487)).body);
            assert(index.startsWith('## The libraries beside the kit') && index.includes('`lib-auth`') && index.includes('`lib-data`'), `the index names the libraries: ${index.slice(0, 160)}`);
            const auth = toolText((await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'build-app-atelier/lib-auth' } }, 488)).body);
            assert(auth.includes('AIMEAT.auth.mountLoginButton(') && auth.includes('@property {string} displayName') && auth.includes('[onSession]'), `the login button's options and the session's shape: ${auth.slice(0, 200)}`);
            assert(auth.length < 24_000, `one tool result carries it: ${auth.length}`);
            const rest = await fetch(`${BASE}/v1/prompts/build-app-atelier/sections/lib-auth?format=txt`).then(r => r.text());
            assert(rest === auth, 'REST answers the same text');
            const { body } = await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'build-app-atelier/lib-no-such-library' } }, 489);
            assert(body.result?.isError === true, 'a library with no reference is refused');
        });

        // The feature map (guided journey P6): what this node can do, in parts an AI can read once it
        // knows the need. The same text on MCP and REST, every part one tool result.
        await test('17j. tier "features" lists the areas; each area arrives whole and equals its REST part', async () => {
            const start = toolText((await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'features' } }, 418)).body);
            const rest = await fetch(`${BASE}/v1/prompts/features/sections/start?format=txt`).then(r => r.text());
            assert(start === rest && start.includes('`features/g-1`'), `the index names its parts and equals REST: ${start.slice(0, 160)}`);
            const list = await json('/v1/prompts/features/sections');
            const parts = list.body.data.parts as Array<{ id: string; chars: number }>;
            assert(parts.length > 10 && parts[0].id === 'start', `the parts: ${parts.length}`);
            for (const p of parts) assert(p.chars > 0 && p.chars < HARD_PART, `${p.id} fits one tool result: ${p.chars}`);
            // A long area is split between features, and each part names the next one.
            for (const later of parts.filter(p => /\.\d+$/.test(p.id))) {
                const n = Number(later.id.split('.').pop());
                const prevId = n === 2 ? later.id.replace(/\.\d+$/, '') : later.id.replace(/\.\d+$/, `.${n - 1}`);
                const prev = toolText((await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: `features/${prevId}` } }, 441)).body);
                assert(prev.includes(`\`features/${later.id}\``), `${prevId} names ${later.id}: ${prev.slice(-160)}`);
            }
            const apps = toolText((await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'features/g-10' } }, 419)).body);
            assert(apps.startsWith('# Apps') && !/<[a-z]+[ >]/.test(apps), `an area in plain text, no HTML left: ${apps.slice(0, 120)}`);
            const handbook = toolText((await v1('tools/call', { name: 'aimeat_handbook_get', arguments: {} }, 420)).body);
            assert(handbook.includes('tier:\n"features"') || handbook.includes('"features"'), 'the handbook says where the map is');
            assert(handbook.includes('## On the screen, and why') && handbook.includes('/v1/profile?tab=wallet'), 'and what happens on the screen, with the links');
        });

        await test('17k. FAILURE: a feature-map part that does not exist is an error that lists the parts, on both doors', async () => {
            const { body } = await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'features/g-999' } }, 421);
            assert(body.result?.isError === true && /NOT_FOUND/.test(toolText(body)) && /start, g-1/.test(toolText(body)), `MCP: ${toolText(body).slice(0, 160)}`);
            const r = await json('/v1/prompts/features/sections/g-999');
            assert(r.status === 404 && r.body.error?.code === 'NOT_FOUND', `REST: ${r.status}`);
        });

        // The setting explanations the pages show behind a question mark (explain.<term>.* in the
        // locales): an AI reads the same words, in all three languages, to answer what a setting does.
        await test('17l. tier "settings" lists the terms by area; one term arrives in English, Finnish and Spanish and equals its REST part', async () => {
            // A long index is split between areas and each part names the next: follow them, as an AI does.
            let index = '';
            for (let tier = 'settings', i = 0; tier && i < 20; i++) {
                const text = toolText((await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier } }, 430 + i)).body);
                const rest = await fetch(`${BASE}/v1/prompts/settings/sections/${tier.split('/')[1] ?? 'start'}?format=txt`).then(r => r.text());
                assert(text === rest, `${tier} equals REST: ${text.slice(0, 200)}`);
                index += `\n${text}`;
                tier = /The list continues in `(settings\/start\.\d+)`/.exec(text)?.[1] ?? '';
            }
            assert(index.includes('`settings/ai.temperature`') && index.includes('**Temperature**'), `the index parts name the terms: ${index.length} characters read`);
            const list = await json('/v1/prompts/settings/sections');
            const parts = list.body.data.parts as Array<{ id: string; chars: number }>;
            assert(parts.length > 50 && parts[0].id === 'start' && parts.some(p => p.id === 'ai.temperature'), `the parts: ${parts.length}`);
            for (const p of parts) assert(p.chars > 0 && p.chars < HARD_PART, `${p.id} fits one tool result: ${p.chars}`);
            const temp = toolText((await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'settings/ai.temperature' } }, 424)).body);
            assert(temp.includes('Temperature') && temp.includes('Lämpötila') && temp.includes('Temperatura'), `English, Finnish and Spanish: ${temp.slice(0, 200)}`);
            assert(temp.includes('Arvoalue') && temp.includes('Ejemplos'), 'each language uses its own section words');
            const restTerm = await json('/v1/prompts/settings/sections/ai.temperature');
            assert(restTerm.status === 200 && restTerm.body.data.prompt === temp && restTerm.body.data.id === 'settings/ai.temperature', `REST equals MCP: ${restTerm.status}`);
            const handbook = toolText((await v1('tools/call', { name: 'aimeat_handbook_get', arguments: {} }, 425)).body);
            assert(handbook.includes('"settings"'), 'the handbook says where the explanations are');
        });

        await test('17m. FAILURE: a setting the explanations do not have is an error that lists the terms, on both doors', async () => {
            const { body } = await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'settings/ai.no_such_setting' } }, 426);
            // The list starts with "start" and names the terms; their order follows the locale file, so
            // the test does not hold one term next to another (the content.* terms of 2026-10-21 came first).
            assert(body.result?.isError === true && /NOT_FOUND/.test(toolText(body)) && /They have: start, /.test(toolText(body)) && /\bai\.temperature\b/.test(toolText(body)), `MCP: ${toolText(body).slice(0, 160)}`);
            const r = await json('/v1/prompts/settings/sections/ai.no_such_setting');
            assert(r.status === 404 && r.body.error?.code === 'NOT_FOUND' && /ai\.temperature/.test(r.body.error?.message ?? ''), `REST: ${r.status}`);
        });

        // Where things are on the node's own pages (services/places.ts, public/data/places.json, the
        // index the menu find reads): an AI asked "where is X" answers with the link.
        await test('17n. tier "places" gives every Settings page and its sections with links, and "places/admin" the admin pages; MCP equals REST', async () => {
            const start = toolText((await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'places' } }, 470)).body);
            const rest = await fetch(`${BASE}/v1/prompts/places/sections/start?format=txt`).then(r => r.text());
            assert(start === rest, `MCP equals REST: ${start.slice(0, 120)}`);
            assert(start.includes(`${BASE}/v1/profile?tab=agents`) && start.includes('`section=agp-connect`') && start.includes('Connect your AI'),
                `a page with its link and a section with its id: ${start.slice(0, 200)}`);
            assert(start.includes('**Shared places** (fi: Yhteiset paikat, es: Lugares compartidos)'), 'a place is named in the three languages');
            assert(start.includes('(also: MCP, Claude'), 'with the other words it is found by');
            const admin = toolText((await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'places/admin' } }, 471)).body);
            assert(admin.includes(`${BASE}/v1/admin?tab=config`) && admin.includes('q=email.smtp_host'), `the admin part names Config and a setting's link: ${admin.slice(0, 200)}`);
            const list = await json('/v1/prompts/places/sections');
            const parts = list.body.data.parts as Array<{ id: string; chars: number }>;
            assert(parts.map(p => p.id).join(',') === 'start,admin', `the parts: ${parts.map(p => p.id)}`);
            for (const p of parts) assert(p.chars > 0 && p.chars < HARD_PART, `${p.id} fits one tool result: ${p.chars}`);
            const handbook = toolText((await v1('tools/call', { name: 'aimeat_handbook_get', arguments: {} }, 472)).body);
            assert(handbook.includes('"places"'), 'the handbook says where the list of places is');
        });

        await test('17o. FAILURE: a part of the list of places that does not exist is an error that lists the parts, on both doors', async () => {
            const { body } = await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'places/nowhere' } }, 473);
            assert(body.result?.isError === true && /NOT_FOUND/.test(toolText(body)) && /places, places\/admin/.test(toolText(body)), `MCP: ${toolText(body).slice(0, 160)}`);
            const r = await json('/v1/prompts/places/sections/nowhere');
            assert(r.status === 404 && r.body.error?.code === 'NOT_FOUND' && /start, admin/.test(r.body.error?.message ?? ''), `REST: ${r.status}`);
        });

        // The guided tours of the node's own pages (services/handbooks/page-tours.ts, public/data/tours.json,
        // the index the pages walk): an AI shows a person a page with the link that starts its tour.
        await test('17s. tier "tours" gives every page with a tour and the link that starts it, "tours/<id>" its steps in three languages; MCP equals REST', async () => {
            const start = toolText((await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'tours' } }, 474)).body);
            const rest = await fetch(`${BASE}/v1/prompts/tours/sections/start?format=txt`).then(r => r.text());
            assert(start === rest, `MCP equals REST: ${start.slice(0, 120)}`);
            for (const link of ['/v1/home#tour', '/v1/home?agents=1#tour', '/v1/profile#tour', '/v1/chat#tour', '/v1/appcat#tour', '/v1/appcat?app=<owner>/<filename>#tour', '/v1/admin#tour']) {
                assert(start.includes(`${BASE}${link}`), `the list gives ${link}: ${start.slice(0, 300)}`);
            }
            // One app's page: the link names the app, and the list says how to fill it in.
            assert(start.includes('aimeat_app_list'), `the list says where an app's owner and file name come from: ${start.slice(0, 600)}`);
            const app = toolText((await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'tours/app' } }, 478)).body);
            assert(app.includes('- fi: **Takaisin listaan**') && app.includes('- en: **Open the app**'), `the app page's steps: ${app.slice(0, 400)}`);
            const agents = toolText((await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'tours/agents' } }, 475)).body);
            assert(agents.includes(`${BASE}/v1/home?agents=1#tour`), 'a tour names its own link');
            assert(agents.includes('- en: **Your agents**') && agents.includes('- fi: **Agenttisi**') && agents.includes('- es: **Tus agentes**'),
                `a step in English, Finnish and Spanish: ${agents.slice(0, 400)}`);
            assert(agents.includes('No key is revoked'), 'a step that reuses the page\'s own words reads them');
            const list = await json('/v1/prompts/tours/sections');
            const parts = list.body.data.parts as Array<{ id: string; chars: number }>;
            assert(parts.map(p => p.id).join(',') === 'start,home,agents,settings,chat,apps,app,admin', `the parts: ${parts.map(p => p.id)}`);
            for (const p of parts) assert(p.chars > 0 && p.chars < HARD_PART, `${p.id} fits one tool result: ${p.chars}`);
            const served = await fetch(`${BASE}/data/tours.json`);
            assert(served.status === 200 && Array.isArray(((await served.json()) as { tours?: unknown }).tours), 'the page reads the same index');
            const handbook = toolText((await v1('tools/call', { name: 'aimeat_handbook_get', arguments: {} }, 476)).body);
            assert(handbook.includes('"tours"'), 'the handbook says where the tours are');
        });

        await test('17t. FAILURE: a tour that does not exist is an error that lists the tours, on both doors', async () => {
            const { body } = await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'tours/nowhere' } }, 477);
            assert(body.result?.isError === true && /NOT_FOUND/.test(toolText(body)) && /tours, tours\/home/.test(toolText(body)), `MCP: ${toolText(body).slice(0, 160)}`);
            const r = await json('/v1/prompts/tours/sections/nowhere');
            assert(r.status === 404 && r.body.error?.code === 'NOT_FOUND' && /start, home, agents/.test(r.body.error?.message ?? ''), `REST: ${r.status}`);
            const proto = await json('/v1/prompts/tours/sections/constructor');
            assert(proto.status === 404, `an object's own name is not a tour: ${proto.status}`);
        });

        await test('17e. the retired Classic first part names the Atelier specification and section from-classic', async () => {
            const start = toolText((await v1('tools/call', { name: 'aimeat_handbook_get', arguments: { tier: 'build-app' } }, 407)).body);
            assert(start.startsWith('## This address now serves the Atelier specification'), `it opens with the notice: ${start.slice(0, 80)}`);
            assert(start.includes('build-app-atelier') && start.includes('from-classic'), 'it names the Atelier specification and section from-classic');
        });

        await test('17f. the template list opens with the genres and the Atelier shells, and ships no Classic shell', async () => {
            const list = await json('/v1/app-templates');
            const ids = (list.body.data.templates as any[]).map(t => t.id);
            assert(ids[0].startsWith('genre-'), `the list opens with a genre, got ${ids[0]}`);
            assert(!ids.some(id => /^shell-(pure-client|cortex|extension)$/.test(id)), 'no retired Classic shell is shipped');
            assert(ids.indexOf('genre-living') < ids.indexOf('shell-atelier'), 'every genre comes before the shells');
        });

        // Every build text says "start from the shell", and the template tools read agent
        // proposals only, so over MCP the shell did not exist.
        await test('18. aimeat_app_template_get returns a shell the node ships, with its file; the list names it', async () => {
            const got = await v1('tools/call', { name: 'aimeat_app_template_get', arguments: { id: 'shell-atelier' } }, 420);
            assert(!got.body.result?.isError, `not an error: ${toolText(got.body).slice(0, 160)}`);
            const shell = JSON.parse(toolText(got.body));
            assert(shell.source === 'node' && String(shell.content).includes('<html'), 'the shell comes with its starting file');
            const rest = await json('/v1/app-templates/shell-atelier');
            assert(rest.body.data.template.content === shell.content, 'the same file GET /v1/app-templates/:id serves');
            const listed = JSON.parse(toolText((await v1('tools/call', { name: 'aimeat_app_template_list', arguments: {} }, 421)).body));
            assert(listed.node_templates.some((t: any) => t.id === 'shell-atelier'), 'the list names the shell');
        });

        await test('18b. a shipped template too large for one answer comes in parts that join into the file', async () => {
            // The game-genre templates are 26 to 32 kB; a result that size never reaches a chat.
            const first = JSON.parse(toolText((await v1('tools/call', { name: 'aimeat_app_template_get', arguments: { id: 'genre-match' } }, 430)).body));
            assert(first.parts > 1 && first.part === 1, `it says it comes in parts: ${first.parts}`);
            assert(typeof first.how_to_read === 'string' && first.how_to_read.includes('part: 2'), 'and how to read the rest');
            let joined = '';
            for (let part = 1; part <= first.parts; part++) {
                const text = toolText((await v1('tools/call', { name: 'aimeat_app_template_get', arguments: { id: 'genre-match', part } }, 431 + part)).body);
                assert(text.length < HARD_PART, `part ${part} fits one tool result: ${text.length} characters`);
                joined += JSON.parse(text).content;
            }
            const rest = await json('/v1/app-templates/genre-match');
            assert(joined === rest.body.data.template.content, 'the parts joined are the file GET /v1/app-templates/:id serves');
            const past = await v1('tools/call', { name: 'aimeat_app_template_get', arguments: { id: 'genre-match', part: first.parts + 1 } }, 440);
            assert(past.body.result?.isError === true && toolText(past.body).includes(`1 to ${first.parts}`), `a part past the end is refused: ${toolText(past.body).slice(0, 120)}`);
        });

        await test('19. a template nobody ships or proposed is an error that names the shells', async () => {
            const { body } = await v1('tools/call', { name: 'aimeat_app_template_get', arguments: { id: 'no-such-template' } }, 422);
            assert(body.result?.isError === true, 'isError');
            assert(toolText(body).includes('shell-atelier'), `names a real shell: ${toolText(body).slice(0, 200)}`);
        });

        console.log(`\n=== ${passed} passed, ${failed} failed ===\n`);
    } finally {
        server.kill('SIGTERM');
        await new Promise(r => setTimeout(r, 300));
        cleanupDb();
    }
    if (failed > 0) process.exit(1);
}

await main();

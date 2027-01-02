/**
 * @file test/e2e-storage-write-as-owner.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E: an agent stores a file under its owner's name (owner_scope) with the permission
 *   storage:write-as-owner, on the node MCP, on POST /v1/storage and through the CLI dispatch handler.
 *
 *   WHY. An agent's upload always landed in the agent's own namespace, so an owner's file (a CV) could
 *   not be replaced from MCP at all: the owner had to press a button in an owner-only app built for it
 *   (pitfall data/owner-files-via-owner-signed-app). The permission is a new word, outside every
 *   wildcard, so no grant made before it gains anything, "Full access" included.
 *
 *   The claims, each separate:
 *     1. With the word, aimeat_storage_upload with owner_scope replaces the owner's file, inline and by
 *        the presigned upload; the owner reads the new bytes back under their own name.
 *     2. Without the word the call is refused SCOPE_DENIED, the answer names the word and the address
 *        where the person gives it, and the owner's file is unchanged. A "Full access" agent is refused too.
 *     3. Without owner_scope the agent's upload stays in its own namespace (the default is unchanged).
 *     4. POST /v1/storage takes owner_scope in the JSON body and as ?owner_scope=true with a raw body;
 *        without the word 403 SCOPE_DENIED with details.allow_url, and nothing changed.
 *     5. The CLI dispatch handler forwards owner_scope; with the word it lands under the owner,
 *        without it the route's refusal comes back.
 *     6. An agent of another owner holding the word writes under its own owner only: this owner's file
 *        is unchanged.
 *     7. The owner in person with owner_scope writes their own file: the flag adds nothing.
 *     8. A replaced file keeps the level its owner gave it when the upload names none, on every upload
 *        path; a named level is applied, and a new file takes the node's default.
 *     9. A presigned URL for the owner's file is refused once the owner took the word away; the agent's
 *        own upload URL goes on.
 *    10. A slow upload is refused when the owner takes the word away before its last byte, and a file the owner
 *        closes meanwhile stays closed with the new bytes, by the presigned URL and with a raw body.
 * @usage
 *   cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx \
 *     test/run-e2e-ci.ts --test=e2e-storage-write-as-owner
 * @version-history
 *   v1.2.0 — 2026-12-30 — Claim 10: what the owner changes while the bytes arrive.
 *   v1.1.0 — 2026-12-30 — Claims 8 and 9: the kept level, and the word asked when presigned bytes land.
 *   v1.0.0 — 2026-12-29 — Initial (pitfall data/owner-files-via-owner-signed-app).
 */
import http from 'node:http';
import { BASE, test, assert, json, finish } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { openSession, callTool, makeAgent, type McpAgent, type McpSession } from './helpers/mcp-session.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';

const WORD = 'storage:write-as-owner';
const STAMP = Date.now().toString(36).slice(-6);
const KEY = `cv/cv-${STAMP}.txt`;
const short = (v: unknown): string => String(JSON.stringify(v)).slice(0, 500);
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const FILE_SCOPES = ['storage:read', 'storage:write'];

let alice: RegisteredOwner;
let bob: RegisteredOwner;
let withWord: McpAgent;
let without: McpAgent;
let full: McpAgent;
let bobAgent: McpAgent;
let withSession: McpSession;
let withoutSession: McpSession;
let fullSession: McpSession;
let bobSession: McpSession;
/** What the owner's file holds now; every refused call is read back against it. */
let current = '';

const aliceGhii = () => alice.ghii;

/** The bytes of `key` in `owner`'s own namespace, read by that owner, or null when there is no file. */
async function ownerReads(owner: RegisteredOwner, key: string): Promise<string | null> {
    const r = await fetch(`${BASE}/v1/storage/${encodeURIComponent(key)}`, { headers: bearer(owner.token) });
    if (r.status === 404) return null;
    const text = await r.text();
    assert(r.status === 200, `owner read ${key}: ${r.status} ${text.slice(0, 300)}`);
    return text;
}

/** The owner's file is what the last successful write left. */
async function unchanged(why: string): Promise<void> {
    const now = await ownerReads(alice, KEY);
    assert(now === current, `${why}: the owner's file holds ${JSON.stringify(now)}, expected ${JSON.stringify(current)}`);
}

/** Run the CLI dispatch handler of aimeat_storage_upload as `agent` of `owner`. */
async function cliUpload(agent: McpAgent, owner: RegisteredOwner, input: Record<string, unknown>): Promise<any> {
    const def = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_storage_upload');
    assert(def !== undefined, 'aimeat_storage_upload is not in the CLI dispatch table');
    return def.handler({
        client: new AimeatClient(BASE, agent.token),
        config: { node_url: BASE, agent: agent.name, owner: owner.name },
        agentPath: encodeURIComponent(agent.name),
    }, input);
}

console.log('\n=== Files under the owner\'s name: storage:write-as-owner ===\n');

await test('setup: two owners, the owner\'s file, and agents with and without the permission', async () => {
    await registerOwner(BASE, `swoop${STAMP}`); // the first owner is the operator
    alice = await registerOwner(BASE, `swoa${STAMP}`);
    bob = await registerOwner(BASE, `swob${STAMP}`);
    const first = await json('/v1/storage', { method: 'POST', headers: bearer(alice.token), body: JSON.stringify({ key: KEY, data: b64('CV version 1'), mime_type: 'text/plain' }) });
    assert(first.status === 201, `the owner stores the file: ${first.status} ${short(first.body?.error)}`);
    current = 'CV version 1';
    assert(await ownerReads(alice, KEY) === current, 'the owner reads their file');
    withWord = await makeAgent(BASE, alice, [...FILE_SCOPES, WORD]);
    without = await makeAgent(BASE, alice, FILE_SCOPES);
    full = await makeAgent(BASE, alice, ['*']);
    bobAgent = await makeAgent(BASE, bob, [...FILE_SCOPES, WORD]);
    withSession = await openSession(BASE, withWord.token, 'swo-with');
    withoutSession = await openSession(BASE, without.token, 'swo-without');
    fullSession = await openSession(BASE, full.token, 'swo-full');
    bobSession = await openSession(BASE, bobAgent.token, 'swo-bob');
});

console.log('\nPhase 1: the node MCP');

await test('1. with the permission, an inline upload with owner_scope replaces the owner\'s file', async () => {
    const r = await callTool(withSession, 'aimeat_storage_upload', { key: KEY, data_base64: b64('CV version 2'), mime_type: 'text/plain', owner_scope: true });
    assert(!r.isError, `upload: ${r.text.slice(0, 400)}`);
    assert(r.data?.owner_gaii === aliceGhii(), `the file landed under ${r.data?.owner_gaii}, not the owner`);
    current = 'CV version 2';
    await unchanged('after the inline upload');
    assert(await ownerReads(alice, KEY) === 'CV version 2', 'the owner reads the new bytes');
});

await test('1. with the permission, the presigned upload with owner_scope lands under the owner', async () => {
    const r = await callTool(withSession, 'aimeat_storage_upload', { key: KEY, mime_type: 'text/plain', owner_scope: true });
    assert(!r.isError && typeof r.data?.upload_url === 'string', `mint: ${r.text.slice(0, 400)}`);
    const put = await fetch(String(r.data.upload_url).replace(/^(?!http)/, BASE), { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: 'CV version 3' });
    const body = await put.json() as any;
    // PUT /v1/upload/{token} answers 200 for a stored file (routes/upload-storage.ts).
    assert(put.status === 200, `put: ${put.status} ${short(body)}`);
    current = 'CV version 3';
    await unchanged('after the presigned upload');
});

await test('2. without the permission, owner_scope is refused with the word and the address, and nothing changed', async () => {
    for (const args of [
        { key: KEY, data_base64: b64('not allowed'), mime_type: 'text/plain', owner_scope: true },
        { key: KEY, mime_type: 'text/plain', owner_scope: true },
    ]) {
        const r = await callTool(withoutSession, 'aimeat_storage_upload', args);
        assert(r.isError && r.text.includes('SCOPE_DENIED') && r.text.includes(WORD), `refused: ${r.text.slice(0, 400)}`);
        assert(/https?:\/\/[^\s"]+\/v1\/(allow|profile)\?[^\s"]*agent=/.test(r.text), `no address where the person gives it: ${r.text.slice(0, 600)}`);
    }
    await unchanged('after the refused call');
    assert(await ownerReads(alice, KEY) === current, 'the owner reads the same bytes');
});

await test('2. a "Full access" agent does not hold the word: refused, nothing changed', async () => {
    const r = await callTool(fullSession, 'aimeat_storage_upload', { key: KEY, data_base64: b64('full access'), mime_type: 'text/plain', owner_scope: true });
    assert(r.isError && r.text.includes('SCOPE_DENIED') && r.text.includes(WORD), `refused: ${r.text.slice(0, 400)}`);
    await unchanged('after the Full access call');
});

await test('3. without owner_scope the upload stays in the agent\'s own namespace', async () => {
    const r = await callTool(withSession, 'aimeat_storage_upload', { key: KEY, data_base64: b64('agent copy'), mime_type: 'text/plain' });
    assert(!r.isError && r.data?.owner_gaii === withWord.gaii, `own upload: ${r.text.slice(0, 400)}`);
    await unchanged('after the agent\'s own upload');
});

console.log('\nPhase 2: POST /v1/storage');

await test('4. the JSON body takes owner_scope with the permission', async () => {
    const r = await json('/v1/storage', { method: 'POST', headers: bearer(withWord.token), body: JSON.stringify({ key: KEY, data: b64('CV version 4'), mime_type: 'text/plain', owner_scope: true }) });
    assert(r.status === 201 && r.body.data.owner_gaii === aliceGhii(), `upload: ${r.status} ${short(r.body)}`);
    current = 'CV version 4';
    await unchanged('after the REST upload');
});

await test('4. a raw body takes ?owner_scope=true with the permission', async () => {
    const r = await fetch(`${BASE}/v1/storage?key=${encodeURIComponent(KEY)}&owner_scope=true`, { method: 'POST', headers: { ...bearer(withWord.token), 'Content-Type': 'text/plain' }, body: 'CV version 5' });
    const body = await r.json() as any;
    assert(r.status === 201 && body.data.owner_gaii === aliceGhii(), `raw upload: ${r.status} ${short(body)}`);
    current = 'CV version 5';
    await unchanged('after the raw upload');
});

await test('4. without the permission 403 SCOPE_DENIED with details.allow_url, inline, presigned and raw; nothing changed', async () => {
    const inline = await json('/v1/storage', { method: 'POST', headers: bearer(without.token), body: JSON.stringify({ key: KEY, data: b64('no'), owner_scope: true }) });
    assert(inline.status === 403 && inline.body.error.code === 'SCOPE_DENIED' && inline.body.error.message.includes(WORD), `inline: ${inline.status} ${short(inline.body.error)}`);
    assert(typeof inline.body.error.details?.allow_url === 'string' && inline.body.error.details.allow_url.includes(`agent=${without.name}`), `allow_url: ${short(inline.body.error)}`);
    const minted = await json('/v1/storage', { method: 'POST', headers: bearer(without.token), body: JSON.stringify({ key: KEY, mode: 'presigned', owner_scope: true }) });
    assert(minted.status === 403 && minted.body.error.code === 'SCOPE_DENIED', `presigned: ${minted.status} ${short(minted.body.error)}`);
    const raw = await fetch(`${BASE}/v1/storage?key=${encodeURIComponent(KEY)}&owner_scope=true`, { method: 'POST', headers: { ...bearer(without.token), 'Content-Type': 'text/plain' }, body: 'no' });
    assert(raw.status === 403, `raw: ${raw.status}`);
    await unchanged('after the refused REST calls');
});

console.log('\nPhase 3: the CLI dispatch handler');

await test('5. the CLI handler forwards owner_scope: with the permission under the owner, without it refused', async () => {
    const ok = await cliUpload(withWord, alice, { key: KEY, data_base64: b64('CV version 6'), mime_type: 'text/plain', owner_scope: true });
    assert(ok.ok === true && ok.data?.owner_gaii === aliceGhii(), `cli with: ${short(ok)}`);
    current = 'CV version 6';
    await unchanged('after the CLI upload');
    const no = await cliUpload(without, alice, { key: KEY, data_base64: b64('no'), mime_type: 'text/plain', owner_scope: true });
    assert(no.ok === false && no.error?.code === 'SCOPE_DENIED', `cli without: ${short(no)}`);
    await unchanged('after the refused CLI call');
});

console.log('\nPhase 4: another owner, and the owner in person');

await test('6. an agent of another owner with the permission writes under its own owner only', async () => {
    const r = await callTool(bobSession, 'aimeat_storage_upload', { key: KEY, data_base64: b64('bob was here'), mime_type: 'text/plain', owner_scope: true });
    assert(!r.isError && r.data?.owner_gaii === bob.ghii, `bob's agent: ${r.text.slice(0, 400)}`);
    const rest = await json('/v1/storage', { method: 'POST', headers: bearer(bobAgent.token), body: JSON.stringify({ key: KEY, data: b64('bob again'), owner_scope: true }) });
    assert(rest.status === 201 && rest.body.data.owner_gaii === bob.ghii, `bob's agent over REST: ${rest.status} ${short(rest.body)}`);
    await unchanged('after the other owner\'s agent');
    assert(await ownerReads(bob, KEY) === 'bob again', 'the other owner reads the file under their own name');
});

await test('7. the owner in person with owner_scope writes their own file', async () => {
    const r = await json('/v1/storage', { method: 'POST', headers: bearer(alice.token), body: JSON.stringify({ key: KEY, data: b64('CV version 7'), owner_scope: true }) });
    assert(r.status === 201 && r.body.data.owner_gaii === aliceGhii(), `owner: ${r.status} ${short(r.body)}`);
    current = 'CV version 7';
    await unchanged('after the owner\'s own upload');
});

console.log('\nPhase 5: the level the owner gave the file, and the permission when the bytes land');

/** The level of the owner's file, as the owner reads it. */
async function levelNow(): Promise<string> {
    const r = await json(`/v1/storage/${encodeURIComponent(KEY)}?mode=handle`, { headers: bearer(alice.token) });
    assert(r.status === 200, `the owner reads the file's level: ${r.status} ${short(r.body?.error)}`);
    return r.body.data.visibility as string;
}
const put = (url: string, text: string) => fetch(url.replace(/^(?!http)/, BASE), { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: text });

await test('8. a replaced file keeps the level its owner gave it on every upload path; a named level is applied', async () => {
    const open = await json(`/v1/storage/${encodeURIComponent(KEY)}/visibility`, { method: 'PATCH', headers: bearer(alice.token), body: JSON.stringify({ visibility: 'members' }) });
    assert(open.status === 200 && await levelNow() === 'members', `the owner opens the file: ${open.status} ${short(open.body?.error)}`);

    const mcp = await callTool(withSession, 'aimeat_storage_upload', { key: KEY, data_base64: b64('CV version 8'), mime_type: 'text/plain', owner_scope: true });
    assert(!mcp.isError && await levelNow() === 'members', `inline over MCP: ${await levelNow()} ${mcp.text.slice(0, 300)}`);
    const minted = await callTool(withSession, 'aimeat_storage_upload', { key: KEY, mime_type: 'text/plain', owner_scope: true });
    const landed = await put(String(minted.data?.upload_url), 'CV version 9');
    assert(landed.status === 200 && await levelNow() === 'members', `presigned: ${landed.status} ${await levelNow()}`);
    const rest = await json('/v1/storage', { method: 'POST', headers: bearer(withWord.token), body: JSON.stringify({ key: KEY, data: b64('CV version 10'), mime_type: 'text/plain', owner_scope: true }) });
    assert(rest.status === 201 && await levelNow() === 'members', `inline over REST: ${rest.status} ${await levelNow()}`);
    const raw = await fetch(`${BASE}/v1/storage?key=${encodeURIComponent(KEY)}&owner_scope=true`, { method: 'POST', headers: { ...bearer(withWord.token), 'Content-Type': 'text/plain' }, body: 'CV version 11' });
    assert(raw.status === 201 && await levelNow() === 'members', `raw body: ${raw.status} ${await levelNow()}`);
    current = 'CV version 11';
    await unchanged('after the uploads that name no level');

    const named = await callTool(withSession, 'aimeat_storage_upload', { key: KEY, data_base64: b64('CV version 12'), mime_type: 'text/plain', visibility: 'private', owner_scope: true });
    assert(!named.isError && await levelNow() === 'private', `a named level: ${await levelNow()} ${named.text.slice(0, 300)}`);
    current = 'CV version 12';

    const fresh = `cv/new-${STAMP}.txt`;
    const first = await callTool(withSession, 'aimeat_storage_upload', { key: fresh, data_base64: b64('new'), mime_type: 'text/plain', owner_scope: true });
    assert(!first.isError && first.data?.visibility === 'private', `a new file takes the node's default: ${first.text.slice(0, 300)}`);
});

/** Send half the bytes, run `during`, send the rest: what the node answers an upload over a slow line. */
const slowly = (method: string, url: string, headers: Record<string, string>, text: string, during: () => Promise<unknown>) => new Promise<{ status: number; body: any }>((ok, bad) => {
    const req = http.request(url.replace(/^(?!http)/, BASE), { method, headers: { 'Content-Type': 'text/plain', 'Content-Length': String(text.length), ...headers } }, res => {
        const parts: Buffer[] = [];
        res.on('data', d => { parts.push(d as Buffer); });
        res.on('end', () => { const out = Buffer.concat(parts).toString(); try { ok({ status: res.statusCode!, body: JSON.parse(out) }); } catch (err) { bad(err as Error); } });
    });
    req.on('error', bad);
    req.write(text.slice(0, 4));
    void (async () => { await new Promise(r => { setTimeout(r, 300); }); await during(); req.end(text.slice(4)); })().catch(bad);
});

await test('10. what the owner does while the bytes arrive counts: a permission taken away, a file closed', async () => {
    const scopes = async (list: string[]) => {
        const r = await json(`/v1/agents/${withWord.name}/scopes`, { method: 'PATCH', headers: bearer(alice.token), body: JSON.stringify({ scopes: list }) });
        assert(r.status === 200, `the owner sets the agent's permissions: ${r.status} ${short(r.body?.error)}`);
    };
    const level = async (visibility: string) => {
        const r = await json(`/v1/storage/${encodeURIComponent(KEY)}/visibility`, { method: 'PATCH', headers: bearer(alice.token), body: JSON.stringify({ visibility }) });
        assert(r.status === 200, `the owner sets the level: ${r.status} ${short(r.body?.error)}`);
    };
    const WAYS: Array<[string, (text: string, during: () => Promise<unknown>) => Promise<{ status: number; body: any }>]> = [
        ['presigned', async (text, during) => {
            const m = await callTool(withSession, 'aimeat_storage_upload', { key: KEY, mime_type: 'text/plain', owner_scope: true });
            return slowly('PUT', String(m.data?.upload_url), {}, text, during);
        }],
        ['raw body', (text, during) => slowly('POST', `/v1/storage?key=${encodeURIComponent(KEY)}&owner_scope=true`, bearer(withWord.token), text, during)],
    ];
    for (const [way, send] of WAYS) {
        const gone = await send('written without the permission', () => scopes(FILE_SCOPES));
        assert(gone.status === (way === 'presigned' ? 401 : 403) && JSON.stringify(gone.body).includes(WORD), `${way}, the permission taken away: ${gone.status} ${short(gone.body)}`);
        await unchanged(`${way}: after the refused slow upload`);
        await scopes([...FILE_SCOPES, WORD]);

        await level('members');
        const closed = await send(`CV version 13, ${way}`, () => level('private'));
        assert(closed.status < 300 && await levelNow() === 'private', `${way}, closed during the upload: ${closed.status} ${await levelNow()}`);
        current = `CV version 13, ${way}`;
        await unchanged(`${way}: after the slow upload`);
    }
});

await test('9. an upload URL stops working for the owner\'s file when the owner takes storage:write-as-owner away; the agent\'s own upload goes on', async () => {
    const mint = async (ownerScope: boolean): Promise<string> => {
        const r = await callTool(withSession, 'aimeat_storage_upload', { key: KEY, mime_type: 'text/plain', ...(ownerScope ? { owner_scope: true } : {}) });
        assert(!r.isError && typeof r.data?.upload_url === 'string', `mint: ${r.text.slice(0, 300)}`);
        return String(r.data.upload_url);
    };
    const asOwner = await mint(true);
    const own = await mint(false);
    const less = await json(`/v1/agents/${withWord.name}/scopes`, { method: 'PATCH', headers: bearer(alice.token), body: JSON.stringify({ scopes: FILE_SCOPES }) });
    assert(less.status === 200, `the owner takes the permission away: ${less.status} ${short(less.body?.error)}`);

    const refused = await put(asOwner, 'written after the permission was gone');
    const body = await refused.json() as any;
    assert(refused.status === 401 && body.error?.code === 'TOKEN_INVALID' && String(body.error.message).includes(WORD), `the owner's file: ${refused.status} ${short(body)}`);
    await unchanged('after the refused presigned upload');
    const ownPut = await put(own, 'the agent\'s own');
    assert(ownPut.status === 200, `the agent's own file: ${ownPut.status} ${short(await ownPut.json())}`);
});

await test('cleanup: the two owners are deleted', async () => {
    for (const o of [alice, bob]) {
        const r = await json(`/v1/owners/${o.name}`, { method: 'DELETE', headers: bearer(o.token) });
        assert(r.status === 200, `delete ${o.name}: ${r.status} ${short(r.body)}`);
    }
});

finish();

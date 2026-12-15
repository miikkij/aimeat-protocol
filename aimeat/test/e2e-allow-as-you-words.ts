/**
 * @file e2e-allow-as-you-words.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E: a chat connector's agent refused saving under the person's name
 *   (memory:write-as-owner) or saying how a text was made (provenance:write) hands its person the
 *   one-press allow address, the person allows it, and the same call then works in the same session.
 *
 *   Both words are parameters of tools the agent may call (owner_scope, ai_provenance), so their
 *   refusal is written by a service, not by a route's scope check, and until 2026-12-13 it named a
 *   settings path (memory:write-as-owner) or nothing at all (provenance:write), while a missing tool
 *   permission handed the allow address (wish-yhden-painalluksen-lupalinkki-oikeuksille-provenance-write-j).
 *
 *   The claims, each separate:
 *     1. Over MCP, aimeat_memory_write with ai_provenance, aimeat_workspace_write with ai_provenance
 *        and aimeat_company_create with ai_provenance answer SCOPE_DENIED with the allow address for
 *        provenance:write and the sentence for the person; aimeat_memory_write with owner_scope
 *        answers `allow_url` for memory:write-as-owner and a how_to_fix that holds it.
 *     2. Over REST, POST /v1/memory answers `details.allow_url` for each word.
 *     3. The allow page reads both words as one press; the owner in person allows them, and exactly
 *        they are added.
 *     4. The token issued before answers 401; the refreshed token repeats the refused calls in the same
 *        MCP session and they work: the record says the person wrote it, and the owner reads the
 *        record written under their name as their own.
 * @usage
 *   cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx \
 *     test/run-e2e-ci.ts --test=e2e-allow-as-you-words
 * @version-history
 *   2026-12-15 — Rule 2b: the refused owner-scope write reads 404 for the owner, the provenance write
 *     reads back over aimeat_memory_read.
 *   v1.0.0 — 2026-12-13 — Initial (wish-yhden-painalluksen-lupalinkki-oikeuksille-provenance-write-j).
 */
import { BASE, test, assert, json, finish } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { openSession, callTool, makeAgent, type McpSession } from './helpers/mcp-session.js';
import { authorizeParams, mcpPkce, tokenParams, mcpResource } from './helpers/mcp-oauth-pkce.js';
import { SHIPPED_DEFAULT_AGENT_SCOPES } from '../src/config.js';

const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const stamp = Date.now().toString(36).slice(-6);
const AGENT = `claude-allow-${stamp}`;
const short = (v: unknown) => JSON.stringify(v).slice(0, 400);
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
/** The node's defaults and what the walk's tools reach, without either of the two words. */
const SCOPES = [...SHIPPED_DEFAULT_AGENT_SCOPES.split(','), 'organism:write', 'company:write'];
const PROV_NEED = 'need=provenance%3Awrite';
const OWNER_NEED = 'need=memory%3Awrite-as-owner';
const ALLOW_RE = /https?:\/\/[^\s"]+\/v1\/allow\?[^\s"\\]+/;

let owner: RegisteredOwner;
let clientId = '';
let refresh = '';
let staleToken = '';
let chat: McpSession;
let organismId = '';
let wsId = '';

const provWrite = () => ({ key: `notes.allow.${stamp}`, value: { text: 'Written by the person' }, ai_provenance: { level: 'original' } });
const ownerWrite = () => ({ key: `progress.allow.${stamp}`, value: { step: 1 }, owner_scope: true });
const wsWrite = () => ({ organism_id: organismId, ws: wsId, space: 'note', value: { title: 'A note', markdown: 'The person wrote this.' }, ai_provenance: { level: 'original' } });
const companyCreate = () => ({ name: `Allow Oy ${stamp}`, ai_provenance: { level: 'original' } });

/** The allow address in a refusal's text, or ''. */
const allowIn = (text: string) => (text.match(ALLOW_RE) ?? [''])[0];

console.log('\n=== Allow with one press: saving as the person and saying how a text was made ===\n');

await test('setup: an owner, a public client registered as Claude, and its agent without the two words', async () => {
    await registerOwner(BASE, `aawop${stamp}`); // the first owner is the operator
    owner = await registerOwner(BASE, `aaw${stamp}`);
    const reg = await json('/v1/mcp/register', {
        method: 'POST', body: JSON.stringify({ client_name: 'Claude', redirect_uris: [CALLBACK], token_endpoint_auth_method: 'none' }),
    });
    assert(reg.status === 201 && typeof reg.body.client_id === 'string', `register: ${reg.status} ${short(reg.body)}`);
    clientId = reg.body.client_id;
    const made = await json('/v1/agents', {
        method: 'POST', headers: bearer(owner.token),
        body: JSON.stringify({ name: AGENT, owner: owner.name, display_name: 'Claude', mode: 'workstation' }),
    });
    assert(made.status === 201, `create: ${made.status} ${short(made.body)}`);
    const saved = await json(`/v1/agents/${AGENT}/scopes`, { method: 'PATCH', headers: bearer(owner.token), body: JSON.stringify({ scopes: SCOPES }) });
    assert(saved.status === 200, `scopes: ${saved.status} ${short(saved.body)}`);
    const pkce = mcpPkce(BASE);
    const consent = await json('/v1/mcp/authorize-consent', {
        method: 'POST',
        body: JSON.stringify({ client_id: clientId, client_name: 'Claude', redirect_uri: CALLBACK, state: 's', gaii: made.body.data.agent.gaii, owner_token: owner.token, ...authorizeParams(pkce) }),
    });
    assert(consent.status === 200 && consent.body.redirect_url, `consent: ${consent.status} ${short(consent.body)}`);
    const code = new URL(consent.body.redirect_url).searchParams.get('code');
    const tok = await json('/v1/mcp/token', {
        method: 'POST', body: JSON.stringify({ grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: CALLBACK, ...tokenParams(pkce) }),
    });
    assert(tok.status === 200 && tok.body.access_token && tok.body.refresh_token, `token: ${tok.status} ${short(tok.body)}`);
    staleToken = tok.body.access_token;
    refresh = tok.body.refresh_token;
    chat = await openSession(BASE, staleToken, 'allow-as-you');
    const org = await callTool(chat, 'aimeat_organism_create', { name: `Allow org ${stamp}` });
    organismId = org.data?.id ?? org.data?.organism?.id ?? '';
    assert(!org.isError && organismId, `organism: ${org.text.slice(0, 300)}`);
    const ws = await callTool(chat, 'aimeat_workspace_create', {
        organism_id: organismId, name: 'Notes',
        manifest: {
            manifestVersion: '1.0', name: 'Notes', kind: 'project', status: 'active',
            objectTypes: [{ name: 'note', schemaRef: 'schema:note@1', namespace: 'shared.notes', backing: 'memory', writeRole: 'member', cardinality: 'many', mode: 'document' }],
        },
    });
    wsId = ws.data?.ws ?? '';
    assert(!ws.isError && wsId, `workspace: ${ws.text.slice(0, 300)}`);
});

console.log('\nPhase 1: each refusal over MCP hands the allow address');

for (const [tool, args] of [
    ['aimeat_memory_write', provWrite], ['aimeat_workspace_write', wsWrite], ['aimeat_company_create', companyCreate],
] as const) {
    await test(`1. ${tool} with ai_provenance is refused with the address for provenance:write`, async () => {
        const r = await callTool(chat, tool, args());
        assert(r.isError && r.text.includes('SCOPE_DENIED') && r.text.includes('provenance:write'), `refused: ${r.text.slice(0, 300)}`);
        const url = allowIn(r.text);
        assert(url.includes(`agent=${AGENT}`) && url.includes(PROV_NEED), `no allow address: ${r.text.slice(0, 600)}`);
        assert(r.text.includes('without naming any permission or tool'), `no sentence for the person: ${r.text.slice(0, 600)}`);
    });
}

await test('1. aimeat_memory_write with owner_scope is refused with the address for memory:write-as-owner', async () => {
    const r = await callTool(chat, 'aimeat_memory_write', ownerWrite());
    assert(r.isError && r.data?.error === 'SCOPE_DENIED', `refused: ${r.text.slice(0, 300)}`);
    const url = String(r.data?.allow_url ?? '');
    assert(url.includes(`agent=${AGENT}`) && url.includes(OWNER_NEED), `no allow_url: ${r.text.slice(0, 600)}`);
    assert(String(r.data?.how_to_fix).includes(url) && !String(r.data?.how_to_fix).includes('Settings & Controls'), `how_to_fix: ${r.data?.how_to_fix}`);
    const none = await json(`/v1/memory/${ownerWrite().key}`, { headers: bearer(owner.token) });
    assert(none.status === 404, `the refused owner-scope write stored nothing: ${none.status}`);
});

console.log('\nPhase 2: the REST refusals hand it too');

await test('2. POST /v1/memory answers details.allow_url for each word', async () => {
    const rest = await makeAgent(BASE, { name: owner.name, token: owner.token }, ['memory:read', 'memory:write']);
    const prov = await json('/v1/memory', { method: 'POST', headers: bearer(rest.token), body: JSON.stringify(provWrite()) });
    assert(prov.status === 403 && prov.body?.error?.code === 'SCOPE_DENIED', `provenance: ${prov.status} ${short(prov.body?.error)}`);
    assert(String(prov.body.error.details?.allow_url).includes(PROV_NEED) && String(prov.body.error.message).includes('/v1/allow?'), `provenance address: ${short(prov.body.error)}`);
    const own = await json('/v1/memory', { method: 'POST', headers: bearer(rest.token), body: JSON.stringify(ownerWrite()) });
    assert(own.status === 403 && own.body?.error?.code === 'SCOPE_DENIED', `owner_scope: ${own.status} ${short(own.body?.error)}`);
    assert(String(own.body.error.details?.allow_url).includes(OWNER_NEED) && String(own.body.error.message).includes('/v1/allow?'), `owner_scope address: ${short(own.body.error)}`);
});

console.log('\nPhase 3: the person allows with one press');

await test('3. the allow page reads both words as one press, and the owner allows exactly them', async () => {
    const need = 'provenance:write,memory:write-as-owner';
    const g = await json(`/v1/agents/${AGENT}/allow?need=${encodeURIComponent(need)}`, { headers: bearer(owner.token) });
    assert(g.status === 200, `read: ${g.status} ${short(g.body)}`);
    const words: any[] = g.body.data.words;
    assert(words.length === 2 && words.every((w) => w.one_press === true && w.held === false), `words: ${short(words)}`);
    const p = await json(`/v1/agents/${AGENT}/allow`, { method: 'POST', headers: bearer(owner.token), body: JSON.stringify({ scopes: need.split(',') }) });
    assert(p.status === 200 && [...p.body.data.added].sort().join(',') === 'memory:write-as-owner,provenance:write', `allow: ${p.status} ${short(p.body)}`);
});

console.log('\nPhase 4: the same calls work in the same session');

await test('4. the token issued before the press answers 401, and the refresh carries both words', async () => {
    const old = await fetch(`${BASE}/v1/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...bearer(staleToken), 'mcp-session-id': chat.sessionId ?? '', 'mcp-protocol-version': '2025-03-26' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 9001, method: 'tools/call', params: { name: 'aimeat_memory_write', arguments: provWrite() } }),
    });
    await old.text();
    assert(old.status === 401, `expected 401 for the stale token, got ${old.status}`);
    const t = await json('/v1/mcp/token', {
        method: 'POST', body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: refresh, client_id: clientId, resource: mcpResource(BASE) }),
    });
    assert(t.status === 200 && t.body.access_token, `refresh: ${t.status} ${short(t.body)}`);
    chat.token = t.body.access_token;
});

await test('4. aimeat_memory_write with ai_provenance works, and the record says the person wrote it', async () => {
    const r = await callTool(chat, 'aimeat_memory_write', provWrite());
    assert(!r.isError, `refused: ${r.text.slice(0, 300)}`);
    assert(r.data?.ai_provenance?.record?.level === 'original', `level: ${r.text.slice(0, 300)}`);
    const back = await callTool(chat, 'aimeat_memory_read', { key: provWrite().key });
    assert(!back.isError && back.text.includes('Written by the person'), `the record reads back: ${back.text.slice(0, 300)}`);
});

await test('4. aimeat_workspace_write and aimeat_company_create with ai_provenance work', async () => {
    const w = await callTool(chat, 'aimeat_workspace_write', wsWrite());
    assert(!w.isError, `workspace_write refused: ${w.text.slice(0, 300)}`);
    const c = await callTool(chat, 'aimeat_company_create', companyCreate());
    assert(!c.isError, `company_create refused: ${c.text.slice(0, 300)}`);
});

await test('4. aimeat_memory_write with owner_scope works, and the owner reads the record as theirs', async () => {
    const r = await callTool(chat, 'aimeat_memory_write', ownerWrite());
    assert(!r.isError && r.data?.wrote_as_owner === true, `refused: ${r.text.slice(0, 300)}`);
    const read = await json(`/v1/memory/${encodeURIComponent(ownerWrite().key)}`, { headers: bearer(owner.token) });
    assert(read.status === 200 && read.body.data?.value?.step === 1, `owner reads it: ${read.status} ${short(read.body)}`);
});

await test('cleanup: the owner this suite made is gone', async () => {
    const r = await json(`/v1/owners/${owner.name}`, { method: 'DELETE', headers: bearer(owner.token) });
    assert(r.status === 200, `delete: ${r.status} ${short(r.body)}`);
});

finish();

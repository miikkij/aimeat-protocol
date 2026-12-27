/**
 * @file test/e2e-memory-read-back-as-owner.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent that writes the person's own memory reads it back, or is told why not.
 *
 *   The seventh chat walk (2026-12-15): an agent with full access and memory:write-as-owner wrote an
 *   owner_scope record at visibility private over the node MCP, then read it back. aimeat_memory_read
 *   answered "Memory not found" and aimeat_memory_list did not list it, because reading a private
 *   record of the owner takes memory:read-as-owner, which full access does not carry. The answer now
 *   names that permission and where the person gives it (services/owner-scope/scope-read.ts
 *   hiddenOwnerRecordRefusal), a list says how many records it left out, and with the word granted
 *   the read returns the value. Asserted, on the node MCP and on REST:
 *     1. the write lands in the owner's namespace;
 *     2. the read back is refused READ_AS_OWNER_REQUIRED with the word and an address, and no value;
 *     3. the list leaves it out and says `omitted` 1 with the note; a cursor page counts only the hidden
 *        records of its own key range, and a record an organism's agent list hides is not counted;
 *     4. the refusal changed nothing: the owner reads the record as written;
 *     5. a key nobody holds is still a plain miss, and another owner's agent holding the word
 *        reaches nothing of this owner (the answer of a missing record);
 *     6. the owner grants memory:read-as-owner; the token made before the grant is told to renew itself
 *        (POST /v1/auth/refresh), and with the renewed token the agent reads its record back.
 *   FIRST FAIL: on the source before the change, step 2 failed with "Memory not found".
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-memory-read-back-as-owner
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial (seventh chat walk; moved here from e2e-memory-namespaces, which
 *     the line ceiling holds).
 */
import { assert, BASE, expectHiddenFromOther, expectRefusal, finish, json, test } from './helpers/harness.js';
import { connectAgentByDevice } from './helpers/agent-device.js';
import { callTool, openSession, type McpSession } from './helpers/mcp-session.js';
import { registerOwner } from './helpers/owner-login.js';

const STAMP = Date.now().toString(36).slice(-6);
const owner = `rbowner${STAMP}`;
const other = `rbother${STAMP}`;
const KEY = `walk7.${STAMP}.note`;
const VALUE = `written by the AI ${STAMP}`;
const WORDS = ['*', 'memory:write-as-owner'];

let ownerToken = '';
let otherToken = '';
let writerToken = '';
let writer: McpSession;
const bearer = (t: string) => ({ headers: { Authorization: `Bearer ${t}` } });

console.log('\n=== An agent reads back the person\'s memory it wrote, or is told why not ===\n');

await test('Setup: an owner, and an agent of theirs with full access and memory:write-as-owner, connected by device', async () => {
    ownerToken = (await registerOwner(BASE, owner)).token;
    otherToken = (await registerOwner(BASE, other)).token;
    writerToken = (await connectAgentByDevice(BASE, { owner, ownerToken, name: 'rbwriter', scopes: WORDS })).token;
    writer = await openSession(BASE, writerToken, 'e2e-memory-read-back');
});

await test('1. The agent writes the person\'s own record with owner_scope over MCP, and it lands in the owner\'s namespace', async () => {
    const w = await callTool(writer, 'aimeat_memory_write', { key: KEY, value: { note: VALUE }, owner_scope: true, visibility: 'private' });
    assert(!w.isError && String(w.data.owner_gaii).startsWith(`${owner}@`), `owner_scope write: ${w.text}`);
});

await test('2. REFUSED: reading it back names memory:read-as-owner and where the person gives it, on MCP and REST, with no value', async () => {
    const m = await callTool(writer, 'aimeat_memory_read', { key: KEY, owner_scope: true });
    assert(m.isError && m.text.startsWith('READ_AS_OWNER_REQUIRED'), `MCP read back: ${m.text}`);
    assert(m.text.includes('memory:read-as-owner') && /https?:\/\/\S+/.test(m.text), `MCP names no permission or address: ${m.text}`);
    assert(!m.text.includes(VALUE), `MCP refusal carries the value: ${m.text}`);
    const r = await json(`/v1/memory/${encodeURIComponent(KEY)}?owner_scope=true`, bearer(writerToken));
    expectRefusal(r, 403, 'READ_AS_OWNER_REQUIRED');
    assert(typeof r.body.error.details?.allow_url === 'string' && r.body.error.details.one_press === false, `REST address: ${JSON.stringify(r.body.error.details)}`);
    assert(!JSON.stringify(r.body).includes(VALUE), `REST refusal carries the value: ${JSON.stringify(r.body)}`);
});

await test('3. REFUSED: the list leaves it out and says it left one record out, on MCP and REST', async () => {
    const l = await callTool(writer, 'aimeat_memory_list', { owner_scope: true, prefix: `walk7.${STAMP}.` });
    assert(!l.isError && !(l.data.items ?? []).some((i: any) => i.key === KEY), `MCP list shows it: ${l.text}`);
    assert(l.data.omitted === 1 && String(l.data.note).includes('memory:read-as-owner'), `MCP list says nothing: ${l.text}`);
    const r = await json(`/v1/memory?owner_scope=true&include=meta&prefix=${encodeURIComponent(`walk7.${STAMP}.`)}`, bearer(writerToken));
    assert(r.status === 200 && r.body.data.items.length === 0 && r.body.data.omitted === 1, `REST list: ${r.status} ${JSON.stringify(r.body.data)}`);
});

// The change-prover's two cases (2026-12-15): `omitted` counts only what memory:read-as-owner shows.
await test('3b. A cursor page counts the hidden records of its own key range, so paging counts each one once', async () => {
    const pfx = `walk7.${STAMP}.page.`;
    for (const [k, v] of [['a', 'owner'], ['b', 'private']]) {
        const w = await json('/v1/memory', { method: 'POST', ...bearer(ownerToken), body: JSON.stringify({ key: pfx + k, value: { k }, visibility: v }) });
        assert(w.status === 201, `owner write ${k}: ${w.status}`);
    }
    const p1 = await json(`/v1/memory?owner_scope=true&include=meta&limit=1&cursor=&prefix=${encodeURIComponent(pfx)}`, bearer(writerToken));
    assert(p1.status === 200 && p1.body.data.items.length === 1 && p1.body.data.next_cursor === `${pfx}a` && p1.body.data.omitted === undefined, `REST page 1: ${JSON.stringify(p1.body.data)}`);
    const p2 = await json(`/v1/memory?owner_scope=true&include=meta&limit=1&cursor=${encodeURIComponent(`${pfx}a`)}&prefix=${encodeURIComponent(pfx)}`, bearer(writerToken));
    assert(p2.status === 200 && p2.body.data.items.length === 0 && p2.body.data.omitted === 1, `REST page 2: ${JSON.stringify(p2.body.data)}`);
    const m1 = await callTool(writer, 'aimeat_memory_list', { owner_scope: true, prefix: pfx, limit: 1, cursor: '' });
    const m2 = await callTool(writer, 'aimeat_memory_list', { owner_scope: true, prefix: pfx, limit: 1, cursor: `${pfx}a` });
    assert(m1.data.omitted === undefined && m2.data.omitted === 1, `MCP pages: ${m1.text} | ${m2.text}`);
});

await test('3c. FAILURE: records an organism that admits only listed agents hides are not counted, because the permission would not show them', async () => {
    const org = await json('/v1/organisms', { method: 'POST', ...bearer(ownerToken), body: JSON.stringify({ name: `Read back ${STAMP}`, description: 'e2e' }) });
    const orgId = org.body?.data?.id ?? org.body?.data?.organism?.id;
    assert(org.status === 201 && typeof orgId === 'string', `organism: ${org.status} ${JSON.stringify(org.body?.error)}`);
    const put = await json(`/v1/organisms/${orgId}`, { method: 'PUT', ...bearer(ownerToken), body: JSON.stringify({ agent_access: 'listed' }) });
    assert(put.status === 200, `agent_access listed: ${put.status} ${JSON.stringify(put.body?.error)}`);
    const pfx = `organism.${orgId}.shared.`;
    const w = await json('/v1/memory', { method: 'POST', ...bearer(ownerToken), body: JSON.stringify({ key: `${pfx}kept`, value: { x: 1 }, visibility: 'private' }) });
    assert(w.status === 201, `owner write: ${w.status} ${JSON.stringify(w.body?.error)}`);
    const r = await json(`/v1/memory?owner_scope=true&include=meta&prefix=${encodeURIComponent(pfx)}`, bearer(writerToken));
    assert(r.status === 200 && r.body.data.items.length === 0 && r.body.data.omitted === undefined, `REST list: ${JSON.stringify(r.body.data)}`);
    const m = await callTool(writer, 'aimeat_memory_list', { owner_scope: true, prefix: pfx });
    assert(!m.isError && m.data.omitted === undefined, `MCP list: ${m.text}`);
});

await test('4. The refusals changed nothing: the owner reads the record as the agent wrote it', async () => {
    const r = await json(`/v1/memory/${encodeURIComponent(KEY)}`, bearer(ownerToken));
    assert(r.status === 200 && r.body.data.value?.note === VALUE && r.body.data.visibility === 'private', `owner read: ${r.status} ${JSON.stringify(r.body.data)}`);
});

await test('5. FAILURE: a key nobody holds is a plain miss, and another owner\'s agent with the word reaches nothing of this owner', async () => {
    // A plain miss on either surface: the node MCP says "Memory not found", the CLI handler "NOT_FOUND: Memory key not found".
    const plainMiss = (t: string) => /not found/i.test(t) && !t.includes('READ_AS_OWNER_REQUIRED');
    const none = await callTool(writer, 'aimeat_memory_read', { key: `walk7.${STAMP}.nothing`, owner_scope: true });
    assert(none.isError && plainMiss(none.text), `absent key: ${none.text}`);
    const stranger = (await connectAgentByDevice(BASE, { owner: other, ownerToken: otherToken, name: 'rbstranger', scopes: ['memory:read', 'memory:read-as-owner'] })).token;
    expectHiddenFromOther(await json(`/v1/memory/${encodeURIComponent(KEY)}?owner_scope=true`, bearer(stranger)), 'another owner\'s agent, REST');
    const m = await callTool(await openSession(BASE, stranger, 'e2e-memory-read-back-stranger'), 'aimeat_memory_read', { key: KEY, owner_scope: true });
    assert(m.isError && plainMiss(m.text), `another owner's agent, MCP: ${m.text}`);
});

await test('6. The owner grants memory:read-as-owner, and the agent reads its record back', async () => {
    const p = await json('/v1/agents/rbwriter/scopes', { method: 'PATCH', ...bearer(ownerToken), body: JSON.stringify({ scopes: [...WORDS, 'memory:read-as-owner'] }) });
    assert(p.status === 200, `grant: ${p.status} ${JSON.stringify(p.body)}`);
    // The token predates the grant: the refusal says so and names the renewal, not the allow page again.
    const stale = await callTool(writer, 'aimeat_memory_read', { key: KEY, owner_scope: true });
    assert(stale.isError && stale.text.includes('/v1/auth/refresh') && !stale.text.includes(VALUE), `old token after the grant: ${stale.text}`);
    const renewed = await json('/v1/auth/refresh', { method: 'POST', ...bearer(writerToken) });
    assert(renewed.status === 200 && typeof renewed.body.data?.token === 'string', `renew: ${renewed.status} ${JSON.stringify(renewed.body.error)}`);
    writerToken = renewed.body.data.token;
    const back = await callTool(await openSession(BASE, writerToken, 'e2e-memory-read-back-granted'), 'aimeat_memory_read', { key: KEY, owner_scope: true });
    assert(!back.isError && back.data.value?.note === VALUE, `MCP read after the grant: ${back.text}`);
    const r = await json(`/v1/memory/${encodeURIComponent(KEY)}?owner_scope=true`, bearer(writerToken));
    assert(r.status === 200 && r.body.data.value?.note === VALUE, `REST read after the grant: ${r.status}`);
});

finish();

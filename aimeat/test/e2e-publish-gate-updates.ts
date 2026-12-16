/**
 * @file e2e-publish-gate-updates.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for new content of records and files that are public already, with the node's
 *   publish gate on (finding f-portionm2-public-bytes-replace). Asserted:
 *     - an agent without publish:public that changes a public record gets 202 with one grouped request
 *       (kind `public-update`); the public read shows the old value; its own read shows the old value
 *       and the request id; a second and third record (PATCH, aimeat_memory_write) and a bulk entry join
 *       the SAME request; the same key again replaces its item (the latest wins);
 *     - the owner approves once and every item is public with its new content;
 *     - the same for a public file's bytes, on POST /v1/storage and aimeat_storage_upload;
 *     - decline drops the held content, and the public items stay as they were;
 *     - an item the owner changed in between is skipped as outdated, and the others are applied;
 *     - two merge patches in a row wait as one change with both fields, and a full write after a
 *       patch replaces it;
 *     - the uses that stay: gate off, an agent with publish:public and the owner in person write at
 *       once; a new public record still gets its own request of kind `memory`; a write that lowers a
 *       public record to private does not wait;
 *     - erasing the owner removes the held content.
 * @version-history
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   v1.2.0 — 2026-12-13 — The owner reads each item's preview in the request and in the notice.
 *   v1.1.0 — 2026-12-13 — Two merge patches in a row: the second merges onto the first held change.
 *   v1.0.0 — 2026-12-13 — Initial (finding f-portionm2-public-bytes-replace).
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-publish-gate-updates

import { BASE, assert, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { pinnedSqlitePath, serverDbUrl } from './helpers/server-db.js';
import { createStorage, type StorageProvider } from '../src/storage/storage-factory.js';
import { sameJson } from './helpers/same-json.js';

const stamp = Date.now();

// Runtime assertions below check the HTTP contract at this untyped JSON boundary.
type Body = Record<string, any>;
const call = async (path: string, opts: { token?: string; body?: unknown; method?: string } = {}): Promise<{ status: number; body: Body }> => {
    const method = opts.method ?? (opts.body === undefined ? 'GET' : 'POST');
    const r = await json(path, {
        method,
        headers: opts.token ? { Authorization: `Bearer ${opts.token}` } : {},
        ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
    });
    return { status: r.status, body: (r.body ?? {}) as Body };
};
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const short = (v: unknown) => String(JSON.stringify(v)).slice(0, 400);

/** The database the node under test writes, to see where held content is kept. */
let storageOpened: ReturnType<typeof createStorage> | null = null;
function dbStorage(): ReturnType<typeof createStorage> {
    storageOpened ??= (async () => {
        const provider = (process.env.AIMEAT_DB ?? 'memory') as StorageProvider;
        return createStorage({ provider, sqlitePath: pinnedSqlitePath(), dbUrl: serverDbUrl() });
    })();
    return storageOpened;
}
/** How many held memory values and held files a request has under the node's own identity. */
async function heldCount(nodeId: string, requestId: string): Promise<{ memory: number; files: number }> {
    const s = await dbStorage();
    const ns = `system@${nodeId}`;
    const memory = (await s.listMemory(ns, { prefix: `publish.pending.${requestId}.` })).length;
    const files = (await s.listStorageFilesPage(ns, { prefix: `publish-pending/${requestId}/`, limit: 100 })).length;
    return { memory, files };
}

console.log('\n=== AIMEAT Publish Gate (changes to public items) E2E ===\n');

let op!: Awaited<ReturnType<typeof registerOwner>>;
let A!: Awaited<ReturnType<typeof registerOwner>>;
let E!: Awaited<ReturnType<typeof registerOwner>>;
let asker!: Awaited<ReturnType<typeof makeAgent>>;
let publisher!: Awaited<ReturnType<typeof makeAgent>>;
let eAgent!: Awaited<ReturnType<typeof makeAgent>>;
let nodeId = '';
const WORDS = ['memory:read', 'memory:write', 'memory:write-as-owner', 'storage:read', 'storage:write'];

const setGate = (value: string) => call('/v1/admin/config', { token: op.token, method: 'PUT', body: { changes: [{ path: 'visibility.publish_gate', value }] } });
/** The record as a stranger reads it. */
const anonRecord = (owner: string, key: string) => call(`/v1/memory/${encodeURIComponent(owner)}/${encodeURIComponent(key)}`);
/** The file as a stranger reads it: its bytes as text. */
const anonFile = async (owner: string, key: string): Promise<{ status: number; text: string }> => {
    const res = await fetch(`${BASE}/v1/pub/${encodeURIComponent(owner)}/${key}`);
    return { status: res.status, text: await res.text() };
};
/** An agent writes into its owner's memory. */
const agentWrite = (token: string, key: string, value: unknown, visibility = 'public') =>
    call('/v1/memory', { token, body: { key, value, visibility, owner_scope: true } });
const ownerWrite = (owner: { token: string }, key: string, value: unknown, visibility = 'public') =>
    call('/v1/memory', { token: owner.token, body: { key, value, visibility } });
const upload = (token: string, key: string, text: string, visibility = 'public') =>
    call('/v1/storage', { token, body: { key, data: b64(text), mime_type: 'text/plain', visibility } });
const decide = (id: string, decision: 'approve' | 'decline', token = A.token) =>
    call(`/v1/publish-requests/${id}/decision`, { token, method: 'POST', body: { decision } });

const k = (n: string) => `pgu.${n}.${stamp}`;
const fileKey = (n: string) => `pgu-${n}-${stamp}.txt`;

await test('Setup: an operator, owner A with an agent without publish:public and one with it, owner E with an agent', async () => {
    op = await registerOwner(BASE, `pguop${stamp}`);
    A = await registerOwner(BASE, `pgua${stamp}`);
    E = await registerOwner(BASE, `pgue${stamp}`);
    nodeId = A.ghii.slice(A.ghii.indexOf('@') + 1);
    assert(nodeId.length > 0, `node id from ${A.ghii}`);
    asker = await makeAgent(BASE, A, WORDS);
    publisher = await makeAgent(BASE, A, [...WORDS, 'publish:public']);
    eAgent = await makeAgent(BASE, E, WORDS);
});

await test('Gate off (the code default): the agent changes a public record and a public file at once', async () => {
    // The public items the rest of the suite changes, made public by their owners while the gate is off.
    for (const n of ['one', 'two', 'three', 'four', 'five', 'six', 'lower']) {
        const w = await ownerWrite(A, k(n), { v: 'original' });
        assert(w.status === 201 && w.body.data.visibility === 'public', `${n}: ${w.status} ${short(w.body)}`);
    }
    const ew = await ownerWrite(E, k('erase'), { v: 'original' });
    assert(ew.status === 201, `erase record: ${ew.status}`);
    for (const n of ['f1', 'f2']) {
        const u = await upload(asker.token, fileKey(n), 'original bytes');
        assert(u.status === 201 && u.body.data.visibility === 'public', `${n}: ${u.status} ${short(u.body)}`);
    }
    const eu = await upload(eAgent.token, fileKey('erase'), 'original bytes');
    assert(eu.status === 201, `erase file: ${eu.status}`);
    const bulk = await call('/v1/memory/bulk', { token: asker.token, body: { entries: [{ key: k('bulk'), value: { v: 'original' }, visibility: 'public' }] } });
    assert(bulk.status === 200 && bulk.body.data.created === 1, `bulk: ${bulk.status} ${short(bulk.body)}`);
    // The change itself, with the gate off: no request, the new value is public at once.
    const w = await agentWrite(asker.token, k('six'), { v: 'gate off' });
    assert(w.status === 200 && !w.body.data.publish_request, `write: ${w.status} ${short(w.body)}`);
    const r = await anonRecord(A.ghii, k('six'));
    assert(r.status === 200 && r.body.data.value.v === 'gate off', `anonymous read: ${short(r.body)}`);
});

let groupId = '';
await test('Gate on: a change to a public record answers 202 with a grouped request, the public read is unchanged', async () => {
    const g = await setGate('agents');
    assert(g.status === 200, `gate: ${g.status} ${short(g.body.error)}`);
    const w = await agentWrite(asker.token, k('one'), { v: 'first change' });
    assert(w.status === 202, `write: ${w.status} ${short(w.body)}`);
    const pr = w.body.data.publish_request;
    assert(pr && pr.kind === 'public-update' && pr.status === 'awaiting_owner' && pr.item_count === 1 && typeof pr.approve_url === 'string', `request: ${short(pr)}`);
    groupId = pr.request_id;
    const r = await anonRecord(A.ghii, k('one'));
    assert(r.status === 200 && r.body.data.value.v === 'original', `anonymous reads the old value: ${short(r.body)}`);
    const own = await call(`/v1/memory/${encodeURIComponent(k('one'))}?owner_scope=true`, { token: asker.token });
    assert(own.status === 200 && own.body.data.value.v === 'original' && own.body.data.pending_publish_request === groupId,
        `the agent's own read: ${short(own.body)}`);
});

await test('A second and a third record (PATCH, aimeat_memory_write) and a bulk entry join the same request', async () => {
    const p = await call(`/v1/memory/${encodeURIComponent(k('two'))}`, { token: asker.token, method: 'PATCH', body: { patch: { v: 'patched' }, owner_scope: true } });
    assert(p.status === 202 && p.body.data.publish_request?.request_id === groupId && p.body.data.publish_request.item_count === 2, `patch: ${p.status} ${short(p.body)}`);
    const s = await openSession(BASE, asker.token);
    const m = await callTool(s, 'aimeat_memory_write', { key: k('three'), value: { v: 'over mcp' }, visibility: 'public', owner_scope: true });
    assert(!m.isError && m.data?.publish_request?.request_id === groupId && m.data.publish_request.item_count === 3, `mcp: ${m.text.slice(0, 400)}`);
    const b = await call('/v1/memory/bulk', { token: asker.token, body: { entries: [{ key: k('bulk'), value: { v: 'bulk change' }, visibility: 'public' }] } });
    assert(b.status === 202 && (b.body.data.publish_requests as Body[] | undefined)?.some(r => r.request_id === groupId && r.key === k('bulk')), `bulk: ${b.status} ${short(b.body)}`);
    assert((await anonRecord(asker.gaii, k('bulk'))).body.data.value.v === 'original', 'the bulk record reads as before');
    // The same key again replaces its item: the latest wins, and the count stays.
    const again = await agentWrite(asker.token, k('one'), { v: 'latest change' });
    assert(again.status === 202 && again.body.data.publish_request.request_id === groupId && again.body.data.publish_request.item_count === 4, `again: ${again.status} ${short(again.body)}`);
});

await test('The owner sees one request with its four items', async () => {
    const l = await call('/v1/publish-requests', { token: A.token });
    const mine = (l.body.data.requests as Body[]).filter(r => r.kind === 'public-update' && r.state === 'awaiting_owner');
    assert(mine.length === 1 && mine[0].id === groupId, `requests: ${short(mine)}`);
    const keys = (mine[0].items as Body[]).map(i => i.key).sort();
    assert(mine[0].item_count === 4 && keys.join() === [k('bulk'), k('one'), k('three'), k('two')].sort().join(), `items: ${short(mine[0].items)}`);
    assert(String(mine[0].title).includes('4 public items'), `title: ${mine[0].title}`);
});

await test('The owner reads what each item changes to before approving: the request lists the new value, and so does the notice', async () => {
    // Until 2026-12-13 the request named each item's key, size and time and never its content, so the
    // owner approved by name (the developer asked for the preview the same day).
    const l = await call('/v1/publish-requests', { token: A.token });
    const mine = (l.body.data.requests as Body[]).find(r => r.id === groupId)!;
    const one = (mine.items as Body[]).find(i => i.key === k('one'));
    assert(typeof one?.preview === 'string' && one.preview.includes('latest change'), `the item's preview: ${short(one)}`);
    const n = await call('/v1/notifications', { token: A.token });
    const list = (n.body.data?.notifications ?? n.body.data?.items ?? []) as Body[];
    const notice = list.find(x => String(x.ref ?? '') === `publish-request:${groupId}` || String(x.link ?? '').includes(groupId) || String(x.body ?? '').includes(k('one')));
    assert(notice && String(notice.body).includes('latest change'), `the notice shows the new value: ${short(notice ?? list.slice(0, 2))}`);
});

await test('The owner approves once: all four are public with their new content', async () => {
    const d = await decide(groupId, 'approve');
    assert(d.status === 200 && d.body.data.request.state === 'approved', `approve: ${d.status} ${short(d.body)}`);
    const want: Array<[string, string, string]> = [[A.ghii, k('one'), 'latest change'], [A.ghii, k('two'), 'patched'], [A.ghii, k('three'), 'over mcp'], [asker.gaii, k('bulk'), 'bulk change']];
    for (const [ns, key, v] of want) {
        const r = await anonRecord(ns, key);
        assert(r.status === 200 && r.body.data.value.v === v, `${key}: ${short(r.body)}`);
    }
    assert(sameJson(await heldCount(nodeId, groupId), { memory: 0, files: 0 }), 'no held content stays after approval');
});

await test('The same for a public file\'s bytes, on POST /v1/storage and aimeat_storage_upload', async () => {
    const u = await upload(asker.token, fileKey('f1'), 'new bytes one');
    assert(u.status === 202 && u.body.data.publish_request?.kind === 'public-update', `upload: ${u.status} ${short(u.body)}`);
    const id = u.body.data.publish_request.request_id as string;
    const s = await openSession(BASE, asker.token);
    const m = await callTool(s, 'aimeat_storage_upload', { key: fileKey('f2'), data_base64: b64('new bytes two'), mime_type: 'text/plain', visibility: 'public' });
    assert(!m.isError && m.data?.publish_request?.request_id === id && m.data.publish_request.item_count === 2, `mcp: ${m.text.slice(0, 400)}`);
    assert((await anonFile(asker.gaii, fileKey('f1'))).text === 'original bytes', 'the public file keeps its bytes while it waits');
    assert((await heldCount(nodeId, id)).files === 2, 'two held files');
    // The owner reads each file's type, size and, for text, its start before approving.
    const listed = ((await call('/v1/publish-requests', { token: A.token })).body.data.requests as Body[]).find(r => r.id === id);
    const f1 = (listed?.items as Body[] | undefined)?.find(i => i.key === fileKey('f1'));
    assert(f1?.mime_type === 'text/plain' && String(f1.preview).includes('new bytes one'), `the file item's preview: ${short(f1)}`);
    const d = await decide(id, 'approve');
    assert(d.status === 200 && d.body.data.request.state === 'approved', `approve: ${d.status} ${short(d.body)}`);
    assert((await anonFile(asker.gaii, fileKey('f1'))).text === 'new bytes one', 'f1 has its new bytes');
    assert((await anonFile(asker.gaii, fileKey('f2'))).text === 'new bytes two', 'f2 has its new bytes');
    assert((await heldCount(nodeId, id)).files === 0, 'the held files are gone');
});

await test('Decline drops the held content, and the public items stay as they were', async () => {
    const w = await agentWrite(asker.token, k('four'), { v: 'declined change' });
    assert(w.status === 202, `write: ${w.status} ${short(w.body)}`);
    const id = w.body.data.publish_request.request_id as string;
    assert(id !== groupId, 'a decided request takes no more items: a new one opened');
    assert((await heldCount(nodeId, id)).memory === 1, 'the value is held under the node\'s own identity');
    // Another owner, and another owner's agent, decide nothing on A's request, and the held value stays.
    for (const token of [E.token, eAgent.token]) {
        const stranger = await decide(id, 'approve', token);
        assert(stranger.status === 403 || stranger.status === 404, `another account approves A's request: ${stranger.status} ${short(stranger.body)}`);
    }
    assert((await heldCount(nodeId, id)).memory === 1 && (await anonRecord(A.ghii, k('four'))).body.data.value.v === 'original', 'a stranger\'s decision changed something');
    const d = await decide(id, 'decline');
    assert(d.status === 200 && d.body.data.request.state === 'declined', `decline: ${d.status} ${short(d.body)}`);
    assert((await anonRecord(A.ghii, k('four'))).body.data.value.v === 'original', 'the public record keeps its value');
    assert((await heldCount(nodeId, id)).memory === 0, 'the held value is gone');
});

await test('An item the owner changed in between is skipped as outdated, and the others are applied', async () => {
    const a = await agentWrite(asker.token, k('four'), { v: 'agent four' });
    const b = await agentWrite(asker.token, k('five'), { v: 'agent five' });
    assert(a.status === 202 && b.status === 202 && a.body.data.publish_request.request_id === b.body.data.publish_request.request_id, `writes: ${a.status} ${b.status}`);
    const id = a.body.data.publish_request.request_id as string;
    const o = await ownerWrite(A, k('four'), { v: 'owner four' });
    assert(o.status === 200 && !o.body.data.publish_request, `the owner in person writes at once: ${o.status} ${short(o.body)}`);
    const d = await decide(id, 'approve');
    assert(d.status === 200 && d.body.data.request.state === 'approved', `approve: ${d.status} ${short(d.body)}`);
    const skipped = d.body.data.request.outcome?.skipped as string[] | undefined;
    assert(Array.isArray(skipped) && skipped.includes(k('four')) && !skipped.includes(k('five')), `skipped: ${short(d.body.data.request.outcome)}`);
    assert((await anonRecord(A.ghii, k('four'))).body.data.value.v === 'owner four', 'the owner\'s change stays');
    assert((await anonRecord(A.ghii, k('five'))).body.data.value.v === 'agent five', 'the other item is applied');
});

await test('Two merge patches in a row wait as one change with both fields; a full write after a patch replaces it', async () => {
    for (const n of ['seven', 'eight']) {
        const o = await ownerWrite(A, k(n), { a: 1, b: 1 });
        assert(o.status === 201 && o.body.data.visibility === 'public', `${n}: ${o.status} ${short(o.body)}`);
    }
    const patch = (n: string, body: unknown) => call(`/v1/memory/${encodeURIComponent(k(n))}`, { token: asker.token, method: 'PATCH', body: { patch: body, owner_scope: true } });
    const p1 = await patch('seven', { a: 2 });
    assert(p1.status === 202, `first patch: ${p1.status} ${short(p1.body)}`);
    const id = p1.body.data.publish_request.request_id as string;
    const p2 = await patch('seven', { b: 2 });
    assert(p2.status === 202 && p2.body.data.publish_request.request_id === id && p2.body.data.publish_request.item_count === 1, `second patch: ${p2.status} ${short(p2.body)}`);
    const p3 = await patch('eight', { a: 2 });
    const w = await agentWrite(asker.token, k('eight'), { c: 3 });
    assert(p3.status === 202 && w.status === 202 && w.body.data.publish_request.request_id === id && w.body.data.publish_request.item_count === 2, `eight: ${p3.status} ${w.status} ${short(w.body)}`);
    const r = await anonRecord(A.ghii, k('seven'));
    assert(r.status === 200 && r.body.data.value.a === 1 && r.body.data.value.b === 1, `the public read is unchanged while it waits: ${short(r.body)}`);
    const d = await decide(id, 'approve');
    assert(d.status === 200 && d.body.data.request.state === 'approved', `approve: ${d.status} ${short(d.body)}`);
    const seven = (await anonRecord(A.ghii, k('seven'))).body.data.value;
    assert(sameJson(seven, { a: 2, b: 2 }), `both patches are public: ${short(seven)}`);
    const eight = (await anonRecord(A.ghii, k('eight'))).body.data.value;
    assert(sameJson(eight, { c: 3 }), `the full write replaced the held patch: ${short(eight)}`);
});

await test('Kept: an agent with publish:public changes a public record at once', async () => {
    const w = await agentWrite(publisher.token, k('six'), { v: 'publisher' });
    assert(w.status === 200 && !w.body.data.publish_request, `write: ${w.status} ${short(w.body)}`);
    assert((await anonRecord(A.ghii, k('six'))).body.data.value.v === 'publisher', 'public at once');
});

await test('Kept: a new public record by the agent gets its own request of kind memory, as before', async () => {
    const w = await agentWrite(asker.token, k('new'), { v: 'new' });
    assert(w.status === 202 && w.body.data.publish_request?.kind === 'memory' && w.body.data.visibility === 'private', `write: ${w.status} ${short(w.body)}`);
});

await test('Kept: a write that lowers a public record to private does not wait', async () => {
    const w = await agentWrite(asker.token, k('lower'), { v: 'now private' }, 'private');
    assert(w.status === 200 && w.body.data.visibility === 'private' && !w.body.data.publish_request, `write: ${w.status} ${short(w.body)}`);
    assert((await anonRecord(A.ghii, k('lower'))).status !== 200, 'no longer public');
});

await test('Erasing the owner removes the held content', async () => {
    const w = await agentWrite(eAgent.token, k('erase'), { v: 'held' });
    assert(w.status === 202, `write: ${w.status} ${short(w.body)}`);
    const id = w.body.data.publish_request.request_id as string;
    const u = await upload(eAgent.token, fileKey('erase'), 'held bytes');
    assert(u.status === 202 && u.body.data.publish_request.request_id === id, `upload: ${u.status} ${short(u.body)}`);
    assert(sameJson(await heldCount(nodeId, id), { memory: 1, files: 1 }), 'held before the erasure');
    const del = await call(`/v1/owners/${E.name}`, { token: E.token, method: 'DELETE' });
    assert(del.status === 200, `erase: ${del.status} ${short(del.body)}`);
    assert(sameJson(await heldCount(nodeId, id), { memory: 0, files: 0 }), `held after the erasure: ${short(await heldCount(nodeId, id))}`);
});

await test('Cleanup: the gate back to off', async () => {
    const g = await setGate('off');
    assert(g.status === 200, `gate off: ${g.status}`);
});

finish();

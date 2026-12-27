/**
 * @file test/e2e-quota-full.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A write past a storage quota is refused, whatever the balance, and nobody pays (Jouni,
 *   2026-12-22; services/quota/quota.ts).
 *
 *   The operator gives both quotas room, people fill them, and the operator then lowers both to 1 MB, so
 *   the accounts are over their quota as an account on an updated server can be. Over REST, over MCP, as
 *   a copy, as a patch and as a bulk write a value that adds is refused 413 QUOTA_EXCEEDED with words
 *   that say how full it is and what to do, and nothing is stored. The person still reads everything,
 *   writes a value of the same size or smaller, and deletes, and what they delete makes room at once.
 *   Files the same, over REST and MCP. No wallet has a row for any of it.
 *   The operator reads how many accounts are over, over REST and MCP; another person does not.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=quota-full
 * @version-history
 *   v2.1.0 — 2026-12-22 — The bound of the bin, and who may push the oldest out of it (security review portion 34).
 *   v2.0.0 — 2026-12-22 — The refusal, in place of the charge in morsels (Jouni, 2026-12-22); it was
 *     e2e-overage-charges.ts.
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 30, decision 3).
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';
import { sameJson } from './helpers/same-json.js';

type Body = Record<string, any>;
interface Who { name: string; token: string }
interface Answer { status: number; body: Body }
const call = (path: string, opts: { token?: string; body?: unknown; method?: string } = {}): Promise<Answer> => json<Body>(path, {
    method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
    headers: opts.token ? { Authorization: `Bearer ${opts.token}` } : {},
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
});
const show = (r: Answer) => `${r.status} ${JSON.stringify(r.body).slice(0, 300)}`;
const stamp = Date.now() % 10_000_000;
const KB = 1024, MB = 1024 * KB;
const NODE = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

let op!: Who, alice!: Who, bob!: Who, carol!: Who;
let aliceAgent!: McpSession, opAgent!: McpSession;
const setting = (path: string, value: number) => call('/v1/admin/config', { token: op.token, method: 'PUT', body: { changes: [{ path, value }] } });
const text = (kb: number) => 'x'.repeat(kb * KB - 2);
const remember = (who: Who, key: string, kb: number, visibility = 'private') =>
    call('/v1/memory', { token: who.token, body: { key, value: text(kb), visibility } });
const sizeOf = async (who: Who, key: string): Promise<number> => {
    const r = await call(`/v1/memory/${key}`, { token: who.token });
    return r.status === 200 ? String(r.body.data.value).length + 2 : 0;
};
const putFile = (who: Who, key: string, kb: number) =>
    call('/v1/storage', { token: who.token, body: { key, data: Buffer.alloc(kb * KB, 7).toString('base64'), mime_type: 'image/png', visibility: 'private' } });
/** 201 for a new record or a file, 200 for a write over a record that stands. */
const stored = (r: Answer, what: string, status = 201) => assert(r.status === status, `${what}: ${show(r)}`);
/** The refusal says how full it is and what to do, and names no morsels. */
function saysItIsFull(what: string, message: string, used: string): void {
    assert(message.includes(`${used} of 1 MB is used`), `${what} does not say how full it is: ${message}`);
    assert(/Remove something/i.test(message) && /ask the operator/i.test(message), `${what} does not say what to do: ${message}`);
    assert(!/morsel|cost|pay/i.test(message), `${what} speaks of a price: ${message}`);
}
const refusedAsFull = (r: Answer, what: string, used: string): void => { expectRefusal(r, 413, 'QUOTA_EXCEEDED'); saysItIsFull(what, r.body.error.message, used); };
const wallet = async (who: Who): Promise<{ balance: number; rows: number }> => {
    const [w, t] = [await call('/v1/wallet', { token: who.token }), await call('/v1/wallet/transactions?limit=100', { token: who.token })];
    return { balance: Number(w.body.data.balance), rows: (t.body.data.transactions as Body[]).filter(x => /overage/.test(x.type)).length };
};

console.log('\n=== A storage quota that is full ===\n');

let before!: { alice: Awaited<ReturnType<typeof wallet>>; bob: Awaited<ReturnType<typeof wallet>> };

await test('setup: people fill 3 MB, and the operator lowers both quotas to 1 MB', async () => {
    op = await setupOperator(BASE, process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw', `qfop${stamp}`);
    alice = await registerOwner(BASE, `qfalice${stamp}`);
    bob = await registerOwner(BASE, `qfbob${stamp}`);
    carol = await registerOwner(BASE, `qfcarol${stamp}`);
    for (const path of ['quota.memory_mb', 'quota.storage_mb']) assert((await setting(path, 3)).status === 200, `set ${path}`);
    for (const key of ['a', 'b', 'c']) stored(await remember(alice, key, 600), key);
    stored(await call('/v1/memory', { token: alice.token, body: { key: 'notes', value: { n: 1 }, visibility: 'private' } }), 'notes');
    stored(await remember(carol, 'shared.big', 500, 'public'), 'carol\'s public record');
    for (const key of ['one.png', 'two.png']) stored(await putFile(bob, key, 900), key);
    aliceAgent = await openSession(BASE, (await makeAgent(BASE, alice, ['*'])).token, 'quota-alice');
    opAgent = await openSession(BASE, (await makeAgent(BASE, op, ['operator:admin'])).token, 'quota-op');
    before = { alice: await wallet(alice), bob: await wallet(bob) };
    for (const path of ['quota.memory_mb', 'quota.storage_mb']) assert((await setting(path, 1)).status === 200, `lower ${path}`);
});

await test('FAILURE: a person does not raise their own quota', async () => {
    expectRefusal(await call('/v1/admin/config', { token: alice.token, method: 'PUT', body: { changes: [{ path: 'quota.memory_mb', value: 1000 }] } }), 403);
});

await test('memory: a value that adds is refused over REST, MCP, as a copy, as a patch and in a bulk write, and nothing is stored', async () => {
    refusedAsFull(await remember(alice, 'new', 10), 'POST /v1/memory', '1.76 MB');
    refusedAsFull(await remember(alice, 'a', 601), 'a larger value under a key that is there', '1.76 MB');
    refusedAsFull(await call('/v1/memory/copy', { token: alice.token, body: { source_gaii: `${carol.name}@${NODE}`, key: 'shared.big' } }), 'a copy', '1.76 MB');
    refusedAsFull(await call('/v1/memory/notes', { token: alice.token, method: 'PATCH', body: { patch: { more: text(5) } } }), 'a patch', '1.76 MB');
    const mcp = await callTool(aliceAgent, 'aimeat_memory_write', { key: 'new', value: text(10), owner_scope: true });
    assert(mcp.isError && mcp.text.includes('QUOTA_EXCEEDED'), `over MCP: ${mcp.text.slice(0, 300)}`);
    saysItIsFull('aimeat_memory_write', mcp.text, '1.76 MB');
    const bulk = await call('/v1/memory/bulk', { token: alice.token, body: { entries: [{ key: 'b', value: text(600) }, { key: 'new', value: text(10) }] } });
    assert(bulk.status === 200 && bulk.body.data.updated === 1 && bulk.body.data.created === 0, `the bulk write keeps the entry that adds nothing: ${show(bulk)}`);
    assert(bulk.body.data.failed.length === 1 && bulk.body.data.failed[0].key === 'new', `and fails the one that adds: ${show(bulk)}`);
    saysItIsFull('the bulk write', bulk.body.data.failed[0].reason, '1.76 MB');
    const imported = await call('/v1/memory/import', { token: alice.token, body: { mode: 'overwrite', entries: [{ key: 'b', value: text(600) }, { key: 'new', value: text(10) }, { key: 'new2', value: text(20) }, { key: '', value: 1 }] } });
    assert(imported.status === 200 && imported.body.data.updated === 1 && imported.body.data.failed.length === 3, `the import: ${show(imported)}`);
    // The cause as figures, once for the batch, and only the entries the quota refused.
    for (const [what, r, entries, adding] of [['bulk', bulk, 1, 10 * KB], ['import', imported, 2, 30 * KB]] as const) {
        const q = r.body.data.quota;
        assert(q?.setting === 'quota.memory_mb' && q.quota_bytes === MB && q.entries === entries && q.adding_bytes === adding, `${what} says why: ${JSON.stringify(q)}`);
        assert(q.used_bytes >= 1800 * KB && q.used_bytes < 1810 * KB, `${what} says how full it is: ${JSON.stringify(q)}`);
    }
    for (const [key, size] of [['new', 0], ['shared.big', 0], ['a', 600 * KB], ['b', 600 * KB], ['c', 600 * KB]] as const) {
        assert(await sizeOf(alice, key) === size, `${key} holds ${await sizeOf(alice, key)} bytes, not ${size}`);
    }
});

await test('USE: over the quota a person reads, writes the same size again, shrinks and deletes, and a delete makes room at once', async () => {
    stored(await remember(alice, 'a', 600), 'the same size again', 200);
    stored(await remember(alice, 'a', 100), 'a smaller value', 200);
    refusedAsFull(await remember(alice, 'new', 10), 'still over the quota', '1.27 MB');
    const del = await call('/v1/memory/b', { token: alice.token, method: 'DELETE' });
    assert(del.status === 200, `delete: ${show(del)}`);
    stored(await remember(alice, 'new', 10), 'a new value after the delete');
    const fits = await call('/v1/memory/import', { token: alice.token, body: { entries: [{ key: 'imported', value: text(5) }] } });
    assert(fits.body.data.created === 1 && fits.body.data.quota === undefined, `an import that fits names no quota: ${show(fits)}`);
    stored(await call('/v1/memory/notes', { token: alice.token, method: 'PATCH', body: { patch: { more: text(5) } } }), 'the patch', 200);
    const mcp = await callTool(aliceAgent, 'aimeat_memory_write', { key: 'new2', value: text(10), owner_scope: true });
    assert(!mcp.isError, `over MCP: ${mcp.text.slice(0, 300)}`);
    assert(await sizeOf(alice, 'new2') === 10 * KB && await sizeOf(alice, 'c') === 600 * KB, 'what is there reads whole');
    const back = await call('/v1/memory/b/restore', { token: alice.token, method: 'POST', body: {} });
    refusedOutOfTheBin(back);
});

/** Putting 600 kB back over the quota is refused, and the record stays in the bin. */
function refusedOutOfTheBin(r: Answer): void {
    expectRefusal(r, 413, 'QUOTA_EXCEEDED');
    assert(/stays in the bin/.test(r.body.error.message), `the restore: ${r.body.error.message}`);
}

await test('the bin holds one more quota: the person who writes on gives up the oldest delete, and an agent without memory:purge gives up none', async () => {
    const dave = await registerOwner(BASE, `qfdave${stamp}`);
    const put = async (key: string) => stored(await remember(dave, key, 600), key);
    const remove = async (key: string) => { const r = await call(`/v1/memory/${key}`, { token: dave.token, method: 'DELETE' }); assert(r.status === 200, `delete ${key}: ${show(r)}`); };
    const binned = async () => ((await call('/v1/memory/deleted', { token: dave.token })).body.data.items as Body[]).map(i => i.key as string).filter(k => k.startsWith('d.')).sort();
    for (const key of ['d.0', 'd.1', 'd.2']) { await put(key); await remove(key); }
    assert(sameJson(await binned(), ['d.0', 'd.1', 'd.2']), `up to the bound everything is there: ${await binned()}`);
    // Two of 1 MB hold three of 600 kB, so the fourth ends the first. No write was refused.
    await put('d.3');
    assert(sameJson(await binned(), ['d.1', 'd.2']), `the oldest went: ${await binned()}`);
    expectRefusal(await call('/v1/memory/d.0/restore', { token: dave.token, method: 'POST', body: {} }), 404, 'NOT_RESTORABLE');
    await remove('d.3');

    const helper = await makeAgent(BASE, dave, ['memory:read', 'memory:write', 'memory:write-as-owner', 'memory:read-as-owner', 'memory:delete']);
    const write = (key: string) => call('/v1/memory', { token: helper.token, body: { key, value: text(300), visibility: 'private', owner_scope: true } });
    const refused = await write('d.agent');
    expectRefusal(refused, 413, 'QUOTA_EXCEEDED');
    assert(/can still be put back/.test(refused.body.error.message) && /memory:purge/.test(refused.body.error.message), `the words: ${refused.body.error.message}`);
    const session = await openSession(BASE, helper.token, 'quota-dave');
    const mcp = await callTool(session, 'aimeat_memory_write', { key: 'd.agent', value: text(300), owner_scope: true });
    assert(mcp.isError && mcp.text.includes('memory:purge'), `over MCP: ${mcp.text.slice(0, 300)}`);
    assert(sameJson(await binned(), ['d.1', 'd.2', 'd.3']) && await sizeOf(dave, 'd.agent') === 0, `nothing went and nothing was stored: ${await binned()}`);
    const back = await call('/v1/memory/d.3/restore', { token: dave.token, method: 'POST', body: {} });
    assert(back.status === 200 && await sizeOf(dave, 'd.3') === 600 * KB, `what the bin kept comes back whole: ${show(back)}`);
});

await test('files: a file that adds is refused over REST and MCP; a smaller version and a delete pass, and then there is room', async () => {
    refusedAsFull(await putFile(bob, 'three.png', 10), 'POST /v1/storage', '1.76 MB');
    refusedAsFull(await putFile(bob, 'two.png', 901), 'a larger version', '1.76 MB');
    const agent = await openSession(BASE, (await makeAgent(BASE, bob, ['*'])).token, 'quota-bob');
    // The agent's own files have a quota of their own, beside the person's.
    const upload = (key: string, kb: number) => callTool(agent, 'aimeat_storage_upload', { key, data_base64: Buffer.alloc(kb * KB, 7).toString('base64'), mime_type: 'image/png' });
    const first = await upload('mine.png', 800);
    assert(!first.isError, `the agent's first file: ${first.text.slice(0, 300)}`);
    const over = await upload('more.png', 300);
    assert(over.isError, `over MCP: ${over.text.slice(0, 300)}`);
    saysItIsFull('aimeat_storage_upload', over.text, '800 kB');
    stored(await putFile(bob, 'two.png', 800), 'a smaller version');
    assert((await call('/v1/storage/one.png', { token: bob.token, method: 'DELETE' })).status === 200, 'delete one.png');
    stored(await putFile(bob, 'three.png', 10), 'a new file after the delete');
});

await test('nobody paid: no balance moved and no wallet has a row for storage', async () => {
    const after = { alice: await wallet(alice), bob: await wallet(bob) };
    assert(sameJson(after, before) && after.alice.rows === 0 && after.bob.rows === 0, `${JSON.stringify(before)} → ${JSON.stringify(after)}`);
});

await test('the operator reads which accounts are over a quota, over REST and MCP; another person does not', async () => {
    stored(await remember(carol, 'more', 520), 'carol is just under her quota');
    assert((await setting('quota.memory_mb', 2)).status === 200, 'room for carol');
    for (const key of ['x', 'y']) stored(await remember(carol, key, 400), key);
    assert((await setting('quota.memory_mb', 1)).status === 200, 'and lower again');
    expectRefusal(await call('/v1/admin/storage-stats', { token: alice.token }), 403);
    const over = (await call('/v1/admin/storage-stats', { token: op.token })).body.data.over_quota as Body;
    const mine = (over.over as Body[]).filter(o => [alice.name, bob.name, carol.name].includes(o.account));
    // Alice and bob made room above. Carol holds the four values and the node's own records about her.
    assert(mine.length === 1 && mine[0]!.principal === `${carol.name}@${NODE}` && mine[0]!.storage_bytes === undefined, `who is over: ${JSON.stringify(over)}`);
    assert(mine[0]!.memory_bytes >= 1820 * KB && mine[0]!.memory_bytes < 1830 * KB, `and by how much: ${JSON.stringify(mine)}`);
    assert(over.accounts >= 1 && over.limits.memory_bytes === MB, `the count: ${JSON.stringify(over)}`);
    const rest = (await call('/v1/admin/stats', { token: op.token })).body.data.over_quota;
    const mcp = await callTool(opAgent, 'aimeat_admin_stats', {});
    assert(sameJson(rest, over) && !mcp.isError && sameJson(mcp.data.over_quota, over), `REST and MCP answer the same: ${mcp.text.slice(0, 300)}`);
});

await test('cleanup: the quotas are the node\'s defaults again', async () => {
    assert((await setting('quota.memory_mb', 10)).status === 200 && (await setting('quota.storage_mb', 100)).status === 200, 'set the quotas back');
});

finish();

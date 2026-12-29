/**
 * @file test/e2e-memory-count-newest.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description GET /v1/memory?count=true&newest=true (aimeat-live 1.4.0): the count moves when a key is
 *   added or removed, and `newest_updated_at` beside it moves when a record is written again in place,
 *   which is what the live library's keyPrefix gate missed (appdev pitfall
 *   realtime/live-keyprefix-misses-in-place-updates). Read as the agent, as its owner over the whole
 *   identity set, on the filtered path (tags) and under an empty prefix; without `newest` the answer is
 *   the count alone; another account's records move neither number.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx \
 *     test/run-e2e-ci.ts --test=e2e-memory-count-newest
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial: moved out of e2e-memory-full.ts, with the second account's test.
 */
import { BASE, test, assert, expectHiddenFromOther, json, finish } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, type McpAgent } from './helpers/mcp-session.js';

const STAMP = Date.now().toString(36).slice(-6);
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const Q = '/v1/memory?count=true&newest=true';

let alice: RegisteredOwner;
let bob: RegisteredOwner;
let bot: McpAgent;

console.log('\n=== The count of a key prefix, with the newest change ===\n');

await test('setup: alice with an agent, and bob', async () => {
    alice = await registerOwner(BASE, `mcna${STAMP}`);
    bob = await registerOwner(BASE, `mcnb${STAMP}`);
    bot = await makeAgent(BASE, alice, ['memory:read', 'memory:write', 'memory:delete']);
});

await test('an in-place update keeps the count and moves newest_updated_at', async () => {
    const write = await json('/v1/memory', { method: 'POST', headers: auth(bot.token), body: JSON.stringify({ key: 'newest.month', value: { items: [1] }, visibility: 'private' }) });
    assert(write.status === 201, `seed: ${write.status}`);
    const before = await json(`${Q}&prefix=newest.`, { headers: auth(bot.token) });
    assert(before.status === 200, `status ${before.status}`);
    assert(before.body.data?.count === 1, `count ${before.body.data?.count}`);
    assert(typeof before.body.data?.newest_updated_at === 'string', `newest_updated_at: ${JSON.stringify(before.body.data)}`);
    await new Promise(r => setTimeout(r, 15));
    const put = await json('/v1/memory/newest.month', { method: 'PUT', headers: auth(bot.token), body: JSON.stringify({ value: { items: [1, 2] }, version: write.body.data?.version }) });
    assert(put.status === 200, `in-place update: ${put.status} ${JSON.stringify(put.body)}`);
    const after = await json(`${Q}&prefix=newest.`, { headers: auth(bot.token) });
    assert(after.body.data?.count === 1, `the count stays 1: ${after.body.data?.count}`);
    assert(Date.parse(after.body.data?.newest_updated_at) > Date.parse(before.body.data.newest_updated_at),
        `newest_updated_at moved: ${before.body.data.newest_updated_at} -> ${after.body.data?.newest_updated_at}`);
    const read = await json('/v1/memory/newest.month', { headers: auth(bot.token) });
    assert(Date.parse(read.body.data?.updated_at) === Date.parse(after.body.data.newest_updated_at),
        `newest_updated_at is the record's own updated_at: ${read.body.data?.updated_at}`);
    // The owner's whole identity set (owner_scope) reads the agent's record on the cheap path too.
    const scoped = await json(`${Q}&owner_scope=true&prefix=newest.`, { headers: auth(alice.token) });
    assert(scoped.status === 200, `owner scope: ${scoped.status}`);
    assert(Date.parse(scoped.body.data?.newest_updated_at) >= Date.parse(after.body.data.newest_updated_at),
        `owner scope sees the agent's update: ${JSON.stringify(scoped.body.data)}`);
});

await test('another account\'s count and newest change hold nothing of it', async () => {
    const own = await json(`${Q}&owner_scope=true&prefix=newest.`, { headers: auth(bob.token) });
    assert(own.status === 200, `bob's count: ${own.status}`);
    assert(own.body.data?.count === 0 && own.body.data?.newest_updated_at === null, `bob reads ${JSON.stringify(own.body.data)}`);
    const theirs = await json(`/v1/memory/${encodeURIComponent(bot.gaii)}/newest.month`, { headers: auth(bob.token) });
    expectHiddenFromOther(theirs, 'the record of alice\'s agent, read by bob');
});

await test('?count=true without newest answers the count alone, as before', async () => {
    const { body } = await json('/v1/memory?count=true&prefix=newest.', { headers: auth(bot.token) });
    assert(body.data?.count === 1, `count ${body.data?.count}`);
    assert(!('newest_updated_at' in (body.data ?? {})), `no newest_updated_at without newest=true: ${JSON.stringify(body.data)}`);
});

await test('under a prefix with no records the answer is 0 and null', async () => {
    const { status, body } = await json(`${Q}&prefix=newest-none.`, { headers: auth(bot.token) });
    assert(status === 200, `status ${status}`);
    assert(body.data?.count === 0 && body.data?.newest_updated_at === null, `empty prefix: ${JSON.stringify(body.data)}`);
});

await test('the filtered count path (tags) answers newest_updated_at too', async () => {
    const write = await json('/v1/memory', { method: 'POST', headers: auth(bot.token), body: JSON.stringify({ key: 'newest.tagged', value: 'x', visibility: 'private', tags: ['newest-tag'] }) });
    assert(write.status === 201, `seed: ${write.status}`);
    const { body } = await json(`${Q}&prefix=newest.&tags=newest-tag`, { headers: auth(bot.token) });
    assert(body.data?.count === 1, `count ${body.data?.count}`);
    const read = await json('/v1/memory/newest.tagged', { headers: auth(bot.token) });
    assert(Date.parse(body.data?.newest_updated_at) === Date.parse(read.body.data?.updated_at),
        `newest_updated_at of the tagged record: ${JSON.stringify(body.data)} vs ${read.body.data?.updated_at}`);
    const plain = await json('/v1/memory?count=true&prefix=newest.&tags=newest-tag', { headers: auth(bot.token) });
    assert(!('newest_updated_at' in (plain.body.data ?? {})), `filtered count without newest is the count alone: ${JSON.stringify(plain.body.data)}`);
});

await test('deleted records are not counted', async () => {
    for (const key of ['newest.month', 'newest.tagged']) {
        const del = await json(`/v1/memory/${key}`, { method: 'DELETE', headers: auth(bot.token) });
        assert(del.status === 200, `delete ${key}: ${del.status}`);
    }
    const gone = await json(`${Q}&prefix=newest.`, { headers: auth(bot.token) });
    assert(gone.body.data?.count === 0 && gone.body.data?.newest_updated_at === null, `after the delete: ${JSON.stringify(gone.body.data)}`);
});

await test('cleanup: the two owners are deleted', async () => {
    for (const o of [alice, bob]) {
        const r = await json(`/v1/owners/${o.name}`, { method: 'DELETE', headers: auth(o.token) });
        assert(r.status === 200, `delete ${o.name}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    }
});

finish();

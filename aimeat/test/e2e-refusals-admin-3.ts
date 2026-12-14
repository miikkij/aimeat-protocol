/**
 * @file test/e2e-refusals-admin-3.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Refusal tests for the portal's operator routes under /v1/site, the push subscription
 *   delete and the Scheduler tab read, which no suite asserted a refusal from. The /v1/site routes
 *   (portal memory keys, the bundle import, the change log, the cache, and the stored layouts with
 *   their versions, reset, restore, delete and import) answer 403 ACCESS_DENIED to an owner who is
 *   not the operator, while the operator's same call answers 200 and a refused write leaves the
 *   stored state as it was. DELETE /v1/push/subscribe answers 403 SCOPE_DENIED to the owner's agent
 *   without push:manage and hides one owner's device from another owner; GET /v1/scheduler/tab
 *   answers 403 SCOPE_DENIED to an agent without workflow:read. Why: check:denial-coverage listed
 *   these routes as authenticated routes with no asserted refusal.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-refusals-admin-3
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial
 */
import { BASE, assert, expectHiddenFromOther, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator } from './helpers/owner-login.js';
import { makeAgent, type McpAgent } from './helpers/mcp-session.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const STAMP = Date.now().toString(36).slice(-6);
/** The code the operator gate answers to a principal whose account is not an operator account. */
const DENIED = 'ACCESS_DENIED';

interface Who { name: string; ghii: string; token: string }
const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 300);
const enc = encodeURIComponent;
/** One request as `who`. */
const call = (who: Who | McpAgent, method: string, path: string, body?: unknown) => json(path, {
    method,
    headers: { Authorization: `Bearer ${who.token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

let op: Who = { name: '', ghii: '', token: '' };      // the node operator
let bob: Who = { name: '', ghii: '', token: '' };     // an owner who is not the operator
let carol: Who = { name: '', ghii: '', token: '' };   // a second owner

console.log('\n=== Refusals: /v1/site, push and the Scheduler tab ===\n');

await test('setup: an operator and two owners who are not one', async () => {
    const o = await setupOperator(BASE, ADMIN_PW, `rf3op${STAMP}`);
    op = { name: o.name, ghii: o.ghii, token: o.token };
    const b = await registerOwner(BASE, `rf3bob${STAMP}`);
    const c = await registerOwner(BASE, `rf3carol${STAMP}`);
    assert(!b.roles.includes('operator') && !c.roles.includes('operator'), `an owner came out an operator: ${short([b.roles, c.roles])}`);
    bob = { name: b.name, ghii: b.ghii, token: b.token };
    carol = { name: c.name, ghii: c.ghii, token: c.token };
});

await test('portal memory: the key list, a key\'s delete and the bundle import are refused to a non-operator', async () => {
    const key = `portal/rf3-${STAMP}`;
    const imported = `portal/rf3-import-${STAMP}`;
    const set = await call(op, 'POST', '/v1/site/memory', { key, value: 'kept' });
    assert(set.status === 200, `set as operator: ${set.status} ${short(set.body)}`);
    const keys = async () => {
        const k = await call(op, 'GET', '/v1/site/memory-keys');
        assert(k.status === 200, `memory keys as operator: ${k.status} ${short(k.body)}`);
        return (k.body.data.keys as any[]).map(e => e.key as string);
    };

    const list = await call(bob, 'GET', '/v1/site/memory-keys');
    assert(list.status === 403 && list.body?.error?.code === DENIED, `memory keys as bob: ${list.status} ${short(list.body)}`);
    assert((await keys()).includes(key), 'the operator\'s key list does not hold the key just set');

    const del = await call(bob, 'DELETE', `/v1/site/memory/${enc(key)}`);
    assert(del.status === 403 && del.body?.error?.code === DENIED, `delete as bob: ${del.status} ${short(del.body)}`);
    assert((await keys()).includes(key), 'the key is gone after a refused delete');
    const opDel = await call(op, 'DELETE', `/v1/site/memory/${enc(key)}`);
    assert(opDel.status === 200 && opDel.body.data.deleted === true, `delete as operator: ${opDel.status} ${short(opDel.body)}`);

    const bundle = { memory: { [imported]: 'from a bundle' } };
    const imp = await call(bob, 'POST', '/v1/site/import', bundle);
    assert(imp.status === 403 && imp.body?.error?.code === DENIED, `import as bob: ${imp.status} ${short(imp.body)}`);
    assert(!(await keys()).includes(imported), 'a refused import wrote a key');
    const opImp = await call(op, 'POST', '/v1/site/import', bundle);
    assert(opImp.status === 200 && opImp.body.data.memory_keys_written === 1, `import as operator: ${opImp.status} ${short(opImp.body)}`);
    assert((await keys()).includes(imported), 'the operator\'s import is not in the key list');
    await call(op, 'DELETE', `/v1/site/memory/${enc(imported)}`);
});

await test('the portal change log and the cache refresh are refused to a non-operator', async () => {
    const entries = async () => {
        const c = await call(op, 'GET', '/v1/site/changelog?limit=100');
        assert(c.status === 200, `change log as operator: ${c.status} ${short(c.body)}`);
        const d = c.body.data;
        return JSON.stringify(Array.isArray(d) ? d : (d.entries ?? d.items ?? d));
    };
    const log = await call(bob, 'GET', '/v1/site/changelog');
    assert(log.status === 403 && log.body?.error?.code === DENIED, `change log as bob: ${log.status} ${short(log.body)}`);
    const before = await entries();
    const inv = await call(bob, 'POST', '/v1/site/cache-invalidate');
    assert(inv.status === 403 && inv.body?.error?.code === DENIED, `cache refresh as bob: ${inv.status} ${short(inv.body)}`);
    assert(await entries() === before, 'the change log moved after a refused cache refresh');
    const opInv = await call(op, 'POST', '/v1/site/cache-invalidate');
    assert(opInv.status === 200 && opInv.body.data.cache_cleared === true, `cache refresh as operator: ${opInv.status} ${short(opInv.body)}`);
});

await test('a stored layout: its versions, reset, restore, delete and import are refused to a non-operator', async () => {
    const layout = async () => {
        const l = await call(op, 'GET', '/v1/site/layout/home');
        assert(l.status === 200, `home layout: ${l.status} ${short(l.body)}`);
        return { source: l.body.data.source as string, blocks: JSON.stringify(l.body.data.layout?.blocks ?? []) };
    };
    const versionCount = async () => {
        const v = await call(op, 'GET', '/v1/site/layout/home/versions');
        assert(v.status === 200, `versions as operator: ${v.status} ${short(v.body)}`);
        return (v.body.data.versions as any[]).length;
    };
    const first = { v: 1, blocks: [{ id: 'home.nameplate', key: 'home.nameplate' }, { id: 'home.feed', key: 'home.feed', props: { limit: 4 } }] };
    const second = { v: 1, blocks: [{ id: 'home.trust', key: 'rf3-trust' }] };
    for (const l of [first, second]) {
        const put = await call(op, 'PUT', '/v1/site/layout/home', l);
        assert(put.status === 200, `layout as operator: ${put.status} ${short(put.body)}`);
    }

    const versions = await call(bob, 'GET', '/v1/site/layout/home/versions');
    assert(versions.status === 403 && versions.body?.error?.code === DENIED, `versions as bob: ${versions.status} ${short(versions.body)}`);
    const kept = await versionCount();
    assert(kept > 0, 'no kept version to restore');
    const newest = Math.max(...((await call(op, 'GET', '/v1/site/layout/home/versions')).body.data.versions as any[]).map(v => v.version as number));
    const stored = await layout();

    const restore = await call(bob, 'POST', '/v1/site/layout/home/restore', { version: newest });
    assert(restore.status === 403 && restore.body?.error?.code === DENIED, `restore as bob: ${restore.status} ${short(restore.body)}`);
    const reset = await call(bob, 'POST', '/v1/site/layout/home/reset');
    assert(reset.status === 403 && reset.body?.error?.code === DENIED, `reset as bob: ${reset.status} ${short(reset.body)}`);
    const imp = await call(bob, 'POST', '/v1/site/layout-import', { layout: { home: first } });
    assert(imp.status === 403 && imp.body?.error?.code === DENIED, `import as bob: ${imp.status} ${short(imp.body)}`);
    const del = await call(bob, 'DELETE', '/v1/site/layout/home');
    assert(del.status === 403 && del.body?.error?.code === DENIED, `delete as bob: ${del.status} ${short(del.body)}`);
    const after = await layout();
    assert(after.source === stored.source && after.blocks === stored.blocks, `the layout changed after refused writes: ${short(after)}`);
    assert(await versionCount() === kept, 'a version was kept after refused writes');

    const opRestore = await call(op, 'POST', '/v1/site/layout/home/restore', { version: newest });
    assert(opRestore.status === 200, `restore as operator: ${opRestore.status} ${short(opRestore.body)}`);
    const opImp = await call(op, 'POST', '/v1/site/layout-import', { layout: { home: first } });
    assert(opImp.status === 200 && (opImp.body.data.surfaces_written as string[]).includes('home'), `import as operator: ${opImp.status} ${short(opImp.body)}`);
    const opReset = await call(op, 'POST', '/v1/site/layout/home/reset');
    assert(opReset.status === 200, `reset as operator: ${opReset.status} ${short(opReset.body)}`);
    const opDel = await call(op, 'DELETE', '/v1/site/layout/home');
    assert(opDel.status === 200, `delete as operator: ${opDel.status} ${short(opDel.body)}`);
});

await test('a push device: the owner\'s agent without push:manage is refused its delete, another owner is answered as if it were not there', async () => {
    const endpoint = `https://fcm.googleapis.com/fcm/send/rf3-${STAMP}`;
    const sub = await call(bob, 'POST', '/v1/push/subscribe', {
        endpoint, keys: { p256dh: 'BRefusalSuiteP256dhKeyPlaceholderValue', auth: 'RefusalSuiteAuthValue' },
    });
    assert(sub.status === 201, `subscribe: ${sub.status} ${short(sub.body)}`);
    const devices = async () => {
        const l = await call(bob, 'GET', '/v1/push/subscriptions');
        assert(l.status === 200, `bob's devices: ${l.status} ${short(l.body)}`);
        return l.body.data.total as number;
    };
    assert(await devices() === 1, 'the device is not listed');

    const agent = await makeAgent(BASE, bob, ['memory:read'], `rf3push${STAMP}`);
    const r = await call(agent, 'DELETE', `/v1/push/subscribe?endpoint=${enc(endpoint)}`);
    assert(r.status === 403 && r.body?.error?.code === 'SCOPE_DENIED', `delete as bob's agent without push:manage: ${r.status} ${short(r.body)}`);
    const other = await call(carol, 'DELETE', `/v1/push/subscribe?endpoint=${enc(endpoint)}`);
    expectHiddenFromOther(other, 'carol deleting bob\'s device');
    assert(await devices() === 1, 'the device is gone after a refused delete');
    const own = await call(bob, 'DELETE', `/v1/push/subscribe?endpoint=${enc(endpoint)}`);
    assert(own.status === 200 && own.body.data.unsubscribed === true, `delete as bob: ${own.status} ${short(own.body)}`);
    assert(await devices() === 0, 'the device is still listed after its owner deleted it');
});

await test('the Scheduler tab: an agent without workflow:read is refused, one with it and the owner read it', async () => {
    const without = await makeAgent(BASE, bob, ['memory:read'], `rf3tabno${STAMP}`);
    const withRead = await makeAgent(BASE, bob, ['workflow:read'], `rf3tab${STAMP}`);
    const r = await call(without, 'GET', '/v1/scheduler/tab');
    assert(r.status === 403 && r.body?.error?.code === 'SCOPE_DENIED', `tab as an agent without workflow:read: ${r.status} ${short(r.body)}`);
    const ok = await call(withRead, 'GET', '/v1/scheduler/tab');
    assert(ok.status === 200 && Array.isArray(ok.body.data.schedules?.managed),`tab as an agent with workflow:read: ${ok.status} ${short(ok.body)}`);
    const owner = await call(bob, 'GET', '/v1/scheduler/tab');
    assert(owner.status === 200 && (owner.body.data.agents as any[]).some(a => a.name === withRead.name), `tab as bob: ${owner.status} ${short(owner.body)}`);
});

finish();

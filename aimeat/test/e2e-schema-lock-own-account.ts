/**
 * @file test/e2e-schema-lock-own-account.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A structure lock that an ordinary account sets holds that account's own records and no
 *   other account's (Core 6.6). Alice and bob use the same key names; carol is erased; the first
 *   account is the operator.
 *
 *   OWN     — alice's lock holds what alice, her agent and an app of hers write, on every write path
 *             (create, update, bulk, import, patch, copy) and on MCP.
 *   OTHER   — bob, his agent and his app write any shape under the same keys, on the same paths; bob is
 *             told nothing of alice's lock, not by key, in the list or in a refusal; he sets a lock of his
 *             own on the same pattern, and each account keeps its own shape.
 *   CORTEX  — two accounts activate a cortex that locks the same family; one deactivation leaves the other.
 *             The operator's agent updates the operator's cortex and package, and their locks still hold
 *             every account. One cortex or one package cannot take an account over the limit of locks.
 *   NODE    — a lock the operator sets holds every account, and an account cannot set a lock under it.
 *   OPERATOR — reads and removes one account's lock by naming the account; nobody else may name one.
 *   LEAVING — an account's locks are in its data export and go with the account; the next holder of the
 *             name writes freely.
 * @structure setup · own · other · cortex · node · operator · leaving
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-schema-lock-own-account
 * @version-history
 *   v1.1.0 — 2026-12-25 — The limit is 5000: one cortex sets 4900 locks, and the next ones are refused.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { assert, BASE, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { appTokenByGrant } from './helpers/app-grant.js';
import { callTool, makeAgent, openSession, type McpAgent, type McpSession } from './helpers/mcp-session.js';

const stamp = Date.now().toString(36);
const enc = encodeURIComponent;
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const show = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body).slice(0, 400)}`;

const FAMILY = `notes${stamp}`;
/** Alice's shape: one text field named title, and no other field. */
const ALICE_SHAPE = { type: 'object', required: ['title'], properties: { title: { type: 'string' } } };
const BOB_SHAPE = { type: 'object', required: ['n'], properties: { n: { type: 'number' } } };
const FITS_ALICE = { title: 'soup' };
const FITS_BOB = { n: 1 };

const lock = (token: string, key: string, schema: unknown, applyTo: 'exact' | 'prefix' = 'prefix') =>
  json(`/v1/memory/${enc(key)}/schema`, { method: 'PUT', headers: auth(token), body: JSON.stringify({ schema, apply_to: applyTo, schema_mode: 'strict' }) });
const unlock = (token: string, key: string, query = '') =>
  json(`/v1/memory/${enc(key)}/schema${query}`, { method: 'DELETE', headers: auth(token) });
const lockAt = async (key: string, token?: string, query = '') =>
  (await json(`/v1/memory/${enc(key)}/schema${query}`, token ? { headers: auth(token) } : {})).body.data;
const listed = async (token?: string, query = '') =>
  ((await json(`/v1/schemas?prefix=${enc(FAMILY)}${query}`, token ? { headers: auth(token) } : {})).body.data?.schemas ?? []) as Array<{ key: string; apply_to: string; locked_by: string }>;
const post = (path: string, token: string, body: unknown, method = 'POST') => json(path, { method, headers: auth(token), body: JSON.stringify(body) });
const write = (token: string, key: string, value: unknown, visibility = 'private') => post('/v1/memory', token, { key, value, visibility });
const valueOf = async (token: string, key: string) => (await json(`/v1/memory/${enc(key)}`, { headers: auth(token) })).body.data?.value;

let op: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner;
let aliceBot: McpAgent, bobBot: McpAgent;
let aliceMcp: McpSession, bobMcp: McpSession;
let aliceApp = '', bobApp = '';

console.log('\n=== A structure lock holds its own account (Core 6.6) ===\n');

await test('Setup: the operator, alice and bob, each with an agent and an app', async () => {
  op = await registerOwner(BASE, `slaop${stamp}`);
  alice = await registerOwner(BASE, `slaalice${stamp}`);
  bob = await registerOwner(BASE, `slabob${stamp}`);
  assert(op.roles.includes('operator') && !alice.roles.includes('operator') && !bob.roles.includes('operator'), 'the roles are not the ones the cases need');
  const words = ['memory:read', 'memory:write'];
  aliceBot = await makeAgent(BASE, alice, words);
  bobBot = await makeAgent(BASE, bob, words);
  aliceMcp = await openSession(BASE, aliceBot.token);
  bobMcp = await openSession(BASE, bobBot.token);
  aliceApp = await appTokenByGrant(BASE, { owner: alice.name, ownerToken: alice.token, filename: `sla${stamp}.html`, scope: 'memory:read memory:write' });
  bobApp = await appTokenByGrant(BASE, { owner: bob.name, ownerToken: bob.token, filename: `sla${stamp}.html`, scope: 'memory:read memory:write' });
});

// ── OWN ──
console.log('\nAlice\'s lock holds alice\'s own records');

await test('alice, her agent and her app are held to her lock; what fits is stored', async () => {
  const set = await lock(alice.token, FAMILY, ALICE_SHAPE);
  assert(set.status === 200, `alice's lock: ${show(set)}`);
  for (const [who, token] of [['alice', alice.token], ['her agent', aliceBot.token], ['her app', aliceApp]] as const) {
    const key = `${FAMILY}.${who.replace(/\W/g, '')}`;
    expectRefusal(await write(token, key, FITS_BOB), 422, 'SCHEMA_VALIDATION_FAILED');
    const good = await write(token, key, FITS_ALICE);
    assert(good.status === 201, `${who} stores what fits: ${show(good)}`);
    expectRefusal(await post(`/v1/memory/${enc(key)}`, token, { value: FITS_BOB, version: good.body.data?.version ?? 1 }, 'PUT'), 422, 'SCHEMA_VALIDATION_FAILED');
    assert((await valueOf(token, key))?.title === 'soup', `${who}: the refused update changed the record`);
  }
});

await test('bulk, import, patch and copy hold to alice\'s lock too, and so does MCP', async () => {
  for (const path of ['/v1/memory/bulk', '/v1/memory/import']) {
    const key = `${FAMILY}.batch${path.slice(-4)}`;
    const r = await post(path, alice.token, { mode: 'overwrite', entries: [{ key, value: FITS_BOB }] });
    assert(await valueOf(alice.token, key) === undefined, `${path} stored what alice's lock refuses: ${show(r)}`);
  }
  const patched = await post(`/v1/memory/${enc(`${FAMILY}.alice`)}`, alice.token, { patch: { title: 7 } }, 'PATCH');
  expectRefusal(patched, 422, 'SCHEMA_VALIDATION_FAILED');
  assert((await valueOf(alice.token, `${FAMILY}.alice`))?.title === 'soup', 'the refused patch changed the record');
  const pub = await write(bobBot.token, `${FAMILY}.offered`, FITS_BOB, 'public');
  assert(pub.status === 201, `bob's agent offers a record: ${show(pub)}`);
  expectRefusal(await post('/v1/memory/copy', aliceBot.token, { source_gaii: bobBot.gaii, key: `${FAMILY}.offered` }), 422, 'SCHEMA_VALIDATION_FAILED');
  const mcp = await callTool(aliceMcp, 'aimeat_memory_write', { key: `${FAMILY}.mcp`, value: FITS_BOB });
  assert(mcp.isError && mcp.text.includes('SCHEMA_VALIDATION_FAILED'), `MCP write: ${mcp.text.slice(0, 300)}`);
});

// ── OTHER ──
console.log('\nAlice\'s lock does not reach bob');

await test('bob, his agent and his app store any shape under the same keys, on every write path', async () => {
  for (const [who, token] of [['bob', bob.token], ['his agent', bobBot.token], ['his app', bobApp]] as const) {
    const key = `${FAMILY}.${who.replace(/\W/g, '')}`;
    const made = await write(token, key, FITS_BOB);
    assert(made.status === 201, `${who}: ${show(made)}`);
    assert((await valueOf(token, key))?.n === 1, `${who} reads it back`);
  }
  for (const path of ['/v1/memory/bulk', '/v1/memory/import']) {
    const key = `${FAMILY}.batch${path.slice(-4)}`;
    const r = await post(path, bob.token, { mode: 'overwrite', entries: [{ key, value: FITS_BOB }] });
    assert((await valueOf(bob.token, key))?.n === 1, `${path}: ${show(r)}`);
  }
  const patched = await post(`/v1/memory/${enc(`${FAMILY}.bob`)}`, bob.token, { patch: { extra: 'x' } }, 'PATCH');
  assert(patched.status === 200 && (await valueOf(bob.token, `${FAMILY}.bob`))?.extra === 'x', `patch: ${show(patched)}`);
  const mcp = await callTool(bobMcp, 'aimeat_memory_write', { key: `${FAMILY}.mcp`, value: FITS_BOB });
  assert(!mcp.isError, `MCP write: ${mcp.text.slice(0, 300)}`);
});

await test('bob is told nothing of alice\'s lock: by key, in the list, or when he removes a lock he does not have', async () => {
  const seen = await lockAt(`${FAMILY}.x`, alice.token);
  assert(seen.has_schema === true && seen.locked_by === alice.name, `alice reads her own: ${JSON.stringify(seen)}`);
  assert((await listed(alice.token)).length === 1, 'alice\'s own list has her lock');
  for (const [who, token] of [['bob', bob.token], ['his agent', bobBot.token], ['nobody signed in', undefined]] as const) {
    assert((await lockAt(`${FAMILY}.x`, token)).has_schema === false, `${who} reads alice's lock by key`);
    assert((await listed(token)).length === 0, `${who} finds alice's lock in the list`);
  }
  const mcp = await callTool(bobMcp, 'aimeat_csm', { action: 'lock_get', key: `${FAMILY}.x` });
  assert(mcp.data?.has_schema === false, `MCP lock_get: ${mcp.text.slice(0, 200)}`);
  const none = await unlock(bob.token, FAMILY);
  expectRefusal(none, 404, 'NO_SCHEMA');
  assert(!JSON.stringify(none.body).includes(alice.name), 'the refusal names alice');
  assert((await lockAt(`${FAMILY}.x`, alice.token)).has_schema === true, 'alice\'s lock is gone');
});

await test('bob sets his own lock on the same pattern; each account keeps its own shape, and removing one leaves the other', async () => {
  const mine = await lock(bob.token, FAMILY, BOB_SHAPE);
  assert(mine.status === 200 && mine.body.data.locked_by === bob.name, `bob's lock: ${show(mine)}`);
  const deeper = await callTool(bobMcp, 'aimeat_csm', { action: 'lock_set', key: `${FAMILY}.deep`, schema: { type: 'string' }, apply_to: 'exact' });
  assert(!deeper.isError, `bob's agent locks one key: ${deeper.text.slice(0, 300)}`);
  expectRefusal(await write(bob.token, `${FAMILY}.two`, FITS_ALICE), 422, 'SCHEMA_VALIDATION_FAILED');
  assert((await write(bob.token, `${FAMILY}.two`, FITS_BOB)).status === 201, 'bob stores bob\'s shape');
  expectRefusal(await write(bob.token, `${FAMILY}.deep`, FITS_BOB), 422, 'SCHEMA_VALIDATION_FAILED');
  assert((await write(alice.token, `${FAMILY}.two`, FITS_ALICE)).status === 201, 'alice stores alice\'s shape');
  expectRefusal(await write(alice.token, `${FAMILY}.three`, FITS_BOB), 422, 'SCHEMA_VALIDATION_FAILED');
  const gone = await unlock(bob.token, FAMILY);
  assert(gone.status === 200, `bob removes his: ${show(gone)}`);
  assert((await write(bob.token, `${FAMILY}.four`, FITS_ALICE)).status === 201, 'bob writes freely again');
  expectRefusal(await write(alice.token, `${FAMILY}.four`, FITS_BOB), 422, 'SCHEMA_VALIDATION_FAILED');
  assert((await unlock(bobBot.token, `${FAMILY}.deep`)).status === 200, 'bob\'s agent removes its lock');
});

// ── CORTEX ──
console.log('\nA cortex locks the family of whoever activates it');

await test('alice and bob activate a cortex on the same family; bob\'s deactivation leaves alice\'s lock', async () => {
  const family = `${FAMILY}cx`;
  const manifest = (who: RegisteredOwner, field: string) => ['apiVersion: cortex.aimeat.org/v1', 'kind: Extension', 'metadata:', `  name: sla-${field}-${stamp}`, `  namespace: ${who.name}`,
    'spec:', '  version: "1.0.0"', '  description: "A lock of its own"', '  components:', '    - type: schema', '      name: shape', `      key_pattern: "${family}:*"`,
    '      apply_to: prefix', '      schema:', '        type: object', `        required: [${field}]`, '        properties:', `          ${field}:`, '            type: string'].join('\n') + '\n';
  for (const [who, field] of [[alice, 'aa'], [bob, 'bb']] as const) {
    const put = await post('/v1/cortex', who.token, { manifest: manifest(who, field) });
    assert(put.status === 201, `install: ${show(put)}`);
    const on = await post(`/v1/cortex/${enc(put.body.data.extension?.name ?? put.body.data.name ?? `sla-${field}-${stamp}`)}/activate`, who.token, {});
    assert(on.status === 200, `activate for ${who.name}: ${show(on)}`);
  }
  assert((await write(alice.token, `${family}:1`, { aa: 'x' })).status === 201, 'alice stores her shape');
  assert((await write(bob.token, `${family}:1`, { bb: 'x' })).status === 201, 'bob stores his shape');
  expectRefusal(await write(bob.token, `${family}:2`, { aa: 'x' }), 422, 'SCHEMA_VALIDATION_FAILED');
  const off = await post(`/v1/cortex/${enc(`sla-bb-${stamp}`)}/deactivate`, bob.token, {});
  assert(off.status === 200, `deactivate: ${show(off)}`);
  assert((await write(bob.token, `${family}:2`, { aa: 'x' })).status === 201, 'bob\'s lock went with his cortex');
  expectRefusal(await write(alice.token, `${family}:2`, { bb: 'x' }), 422, 'SCHEMA_VALIDATION_FAILED');
});

await test('the operator activates bob\'s cortex: its lock holds bob\'s records alone, and bob turns it off and on himself', async () => {
  const family = `${FAMILY}op`, name = `sla-op-${stamp}`;
  const put = await post('/v1/cortex', bob.token, { manifest: ['apiVersion: cortex.aimeat.org/v1', 'kind: Extension', 'metadata:', `  name: ${name}`, `  namespace: ${bob.name}`,
    'spec:', '  version: "1.0.0"', '  description: "Bob\'s lock, turned on by the operator"', '  components:', '    - type: schema', '      name: shape', `      key_pattern: "${family}:*"`,
    '      apply_to: prefix', '      schema:', '        type: object', '        required: [bb]', '        properties:', '          bb:', '            type: string'].join('\n') + '\n' });
  assert(put.status === 201, `install: ${show(put)}`);
  const on = await post(`/v1/cortex/${enc(name)}/activate`, op.token, {});
  assert(on.status === 200, `the operator activates it: ${show(on)}`);
  assert((await write(alice.token, `${family}:1`, { aa: 'x' })).status === 201, 'bob\'s cortex holds alice');
  expectRefusal(await write(bob.token, `${family}:1`, { aa: 'x' }), 422, 'SCHEMA_VALIDATION_FAILED');
  assert((await lockAt(`${family}:1`, bob.token)).account === bob.name, 'the lock is on bob\'s records');
  for (const verb of ['deactivate', 'activate'] as const) {
    const r = await post(`/v1/cortex/${enc(name)}/${verb}`, bob.token, {});
    assert(r.status === 200, `bob: ${verb}: ${show(r)}`);
    const w = await write(bob.token, `${family}:${verb}`, { aa: 'x' });
    assert(w.status === (verb === 'activate' ? 422 : 201), `a write after ${verb}: ${show(w)}`);
  }
  const off = await post(`/v1/cortex/${enc(name)}/deactivate`, op.token, {});
  assert(off.status === 200, `the operator deactivates it: ${show(off)}`);
  assert((await write(bob.token, `${family}:2`, { aa: 'x' })).status === 201, 'the lock went with the operator\'s deactivation');
});

/** A cortex whose schema components lock these patterns, as `name` in `owner`'s namespace. */
const lockingCortex = (owner: string, name: string, version: string, patterns: string[]) => JSON.stringify({ apiVersion: 'cortex.aimeat.org/v1', kind: 'Extension',
  metadata: { name, namespace: owner }, spec: { version, description: 'Locks key families', components: patterns.map((key_pattern, i) =>
    ({ type: 'schema', name: `s${i}`, key_pattern, apply_to: 'prefix', schema: ALICE_SHAPE })) } });

await test('the operator\'s cortex and package still hold every account after the operator\'s agent updates them', async () => {
  const bot = await makeAgent(BASE, op, ['memory:read', 'memory:write', 'cortex:read', 'cortex:write', 'packages:write', 'packages:install-code']);
  const holdsBob = async (family: string, when: string) => {
    expectRefusal(await write(bob.token, `${family}:1`, FITS_BOB), 422, 'SCHEMA_VALIDATION_FAILED');
    const at = await lockAt(`${family}:1`, bob.token);
    assert(at.has_schema === true && at.account === null, `${when}: bob reads the lock that holds him: ${JSON.stringify(at)}`);
  };

  const direct = `${FAMILY}rd`, name = `sla-rd-${stamp}`;
  assert((await post('/v1/cortex', op.token, { manifest: lockingCortex(op.name, name, '1.0.0', [`${direct}:*`]) })).status === 201, 'the operator installs a cortex');
  assert((await post(`/v1/cortex/${enc(name)}/activate`, op.token, {})).status === 200, 'the operator activates it');
  await holdsBob(direct, 'after the activation');
  const again = await post(`/v1/cortex/${enc(name)}`, bot.token, { manifest: lockingCortex(op.name, name, '1.0.1', [`${direct}:*`]) }, 'PUT');
  assert(again.status === 200, `the agent redeploys it: ${show(again)}`);
  await holdsBob(direct, 'after the redeploy');

  const packed = `${FAMILY}pk`;
  const parts = (version: string) => [{ id: 'cx', type: 'cortex', label: 'cx', dependencies: [],
    content: JSON.stringify({ manifest: lockingCortex(op.name, `sla-pk-${stamp}`, version, [`${packed}:*`]), libs: {} }) }];
  const made = await post('/v1/packages', op.token, { name: `slapk${stamp}`, description: 'Locks a family', category: 'utility', visibility: 'private', components: parts('1.0.0') });
  assert(made.status === 201, `publish: ${show(made)}`);
  const group = made.body.data.packageGroupId as string;
  const inst = await post(`/v1/packages/${enc(group)}/install`, op.token, { label: 'locks' });
  assert(inst.status === 201, `the operator installs it: ${show(inst)}`);
  await holdsBob(packed, 'after the install');
  await new Promise(r => setTimeout(r, 1100));   // a version is named by the second it was made
  const next = await post(`/v1/packages/${enc(group)}/versions`, op.token, { changelog: 'two', status: 'published', visibility: 'private', components: parts('1.0.1') });
  assert(next.status === 201, `the next version: ${show(next)}`);
  const mine = await json(`/v1/instances?packageGroupId=${enc(group)}`, { headers: auth(op.token) });
  const id = ((mine.body.data.instances ?? mine.body.data) as any[]).find(i => i.packageGroupId === group)?.id as string;
  const moved = await post(`/v1/instances/${enc(id)}/apply-migration`, bot.token, { targetVersion: next.body.data.version, components: [{ componentId: 'cx', action: 'replace' }] });
  assert(moved.status === 200, `the agent updates the package: ${show(moved)}`);
  await holdsBob(packed, 'after the update');

  for (const family of [direct, packed]) assert((await unlock(op.token, `${family}:*`)).status === 200, `the operator removes the lock on ${family}`);
  assert((await write(bob.token, `${packed}:1`, FITS_BOB)).status === 201, 'bob writes freely after it');
});

await test('one cortex sets thousands of locks, and neither one cortex nor the cortexes of one package together take bob over the limit of 5000', async () => {
  const held = 4900;
  const many = (n: number, at: string) => Array.from({ length: n }, (_, i) => `${FAMILY}m${at}.k${i}`);
  const own = async () => ((await json(`/v1/schemas?prefix=${enc(`${FAMILY}m`)}`, { headers: auth(bob.token) })).body.data.schemas as unknown[]).length;
  // Without a shape of their own, so that thousands of parts fit in one manifest (cortex.max_lib_size_kb, 512 kB).
  const most = `sla-most-${stamp}`;
  const manifest = JSON.stringify({ apiVersion: 'cortex.aimeat.org/v1', kind: 'Extension', metadata: { name: most, namespace: bob.name },
    spec: { version: '1.0.0', description: 'Locks thousands of keys', components: many(held, 'a').map((key_pattern, i) => ({ type: 'schema', name: `s${i}`, key_pattern, schema: {} })) } });
  const put = await post('/v1/cortex', bob.token, { manifest });
  assert(put.status === 201, `bob installs it: ${show(put)}`);
  const on = await post(`/v1/cortex/${enc(most)}/activate`, bob.token, {});
  assert(on.status === 200, `bob activates it: ${show(on)}`);
  assert(await own() === held, `one activation stores ${held} locks, not ${await own()}`);

  const name = `sla-many-${stamp}`;
  assert((await post('/v1/cortex', bob.token, { manifest: lockingCortex(bob.name, name, '1.0.0', many(101, 'd')) })).status === 201, 'bob installs one more');
  const full = await post(`/v1/cortex/${enc(name)}/activate`, bob.token, {});
  expectRefusal(full, 413, 'QUOTA_EXCEEDED');
  assert(/can hold 5000 /.test(full.body.error.message), `the refusal names the number: ${show(full)}`);
  assert(await own() === held, 'the refused activation left locks');

  const cx = (id: string) => ({ id, type: 'cortex', label: id, dependencies: [],
    content: JSON.stringify({ manifest: lockingCortex(bob.name, `sla-${id}-${stamp}`, '1.0.0', many(60, id)), libs: {} }) });
  const made = await post('/v1/packages', bob.token, { name: `slamany${stamp}`, description: 'Many locks', category: 'utility', visibility: 'private', components: [cx('b'), cx('c')] });
  assert(made.status === 201, `publish: ${show(made)}`);
  expectRefusal(await post(`/v1/packages/${enc(made.body.data.packageGroupId)}/install`, bob.token, { label: 'many' }), 413, 'QUOTA_EXCEEDED');
  assert(await own() === held, 'the refused install left locks');
  const off = await post(`/v1/cortex/${enc(most)}/deactivate`, bob.token, {});
  assert(off.status === 200, `bob turns the cortex off: ${show(off)}`);
  assert(await own() === 0, 'the cortex left locks when it was turned off');
});

// ── NODE ──
console.log('\nA lock the operator sets holds every account');

await test('the operator\'s lock holds alice and bob, both read it, and neither locks a key under it', async () => {
  const key = `${FAMILY}node`;
  const set = await lock(op.token, key, ALICE_SHAPE);
  assert(set.status === 200, `the operator's lock: ${show(set)}`);
  for (const who of [alice, bob]) {
    expectRefusal(await write(who.token, `${key}.a`, FITS_BOB), 422, 'SCHEMA_VALIDATION_FAILED');
    assert((await write(who.token, `${key}.a`, FITS_ALICE)).status === 201, `${who.name} stores what fits`);
    assert((await lockAt(`${key}.a`, who.token)).has_schema === true, `${who.name} reads the lock that holds them`);
    expectRefusal(await lock(who.token, `${key}.a`, {}, 'exact'), 403, 'SCHEMA_LOCKED_BY_OTHER');
    expectRefusal(await lock(who.token, key, {}), 403, 'SCHEMA_LOCKED_BY_OTHER');
    expectRefusal(await unlock(who.token, key), 403, 'NOT_SCHEMA_OWNER');
  }
  assert((await unlock(op.token, key)).status === 200, 'the operator removes it');
  assert((await write(bob.token, `${key}.b`, FITS_BOB)).status === 201, 'bob writes freely after it');
});

// ── OPERATOR ──
console.log('\nThe operator and one account\'s lock');

await test('only the operator names another account; the removal is in that account\'s own record', async () => {
  expectRefusal(await json(`/v1/memory/${enc(`${FAMILY}.x`)}/schema?account=${alice.name}`, { headers: auth(bob.token) }), 403);
  expectRefusal(await unlock(bob.token, FAMILY, `?account=${alice.name}`), 403);
  const mcp = await callTool(bobMcp, 'aimeat_csm', { action: 'lock_get', key: `${FAMILY}.x`, account: alice.name });
  assert(mcp.isError && !mcp.text.includes('"title"'), `bob's agent named alice: ${mcp.text.slice(0, 200)}`);
  assert((await lockAt(`${FAMILY}.x`, op.token)).has_schema === false, 'alice\'s lock does not hold the operator\'s own records');
  assert((await lockAt(`${FAMILY}.x`, op.token, `?account=${alice.name}`)).locked_by === alice.name, 'the operator reads alice\'s lock by naming her');
  const unnamed = await unlock(op.token, FAMILY);
  expectRefusal(unnamed, 404, 'NO_SCHEMA');
  assert(/name that account/.test(unnamed.body.error.message), `the operator is told to name the account: ${show(unnamed)}`);
  const gone = await unlock(op.token, FAMILY, `?account=${alice.name}`);
  assert(gone.status === 200, `the operator removes alice's lock: ${show(gone)}`);
  assert((await write(alice.token, `${FAMILY}.five`, FITS_BOB)).status === 201, 'alice writes freely after it');
  const trail = await json('/v1/account/events?limit=200', { headers: auth(alice.token) });
  assert((trail.body.data.events as any[]).some(e => e.kind === 'operator_acted' && e.data?.area === 'schema'), 'alice is not told that the operator removed her lock');
});

// ── LEAVING ──
console.log('\nAn account that leaves takes its locks with it');

await test('carol\'s lock is in her export and goes with her account; the next carol writes freely', async () => {
  const name = `slacarol${stamp}`;
  const carol = await registerOwner(BASE, name);
  assert((await lock(carol.token, FAMILY, ALICE_SHAPE)).status === 200, 'carol\'s lock');
  const out = await json(`/v1/owners/${name}/export`, { headers: auth(carol.token) });
  assert(out.status === 200 && JSON.stringify(out.body).includes(FAMILY), `the export has no lock: ${out.status}`);
  const del = await json(`/v1/owners/${name}`, { method: 'DELETE', headers: auth(carol.token) });
  assert(del.status === 200, `erase carol: ${show(del)}`);
  const next = await registerOwner(BASE, name);
  assert((await listed(next.token)).length === 0, 'the next carol holds the first one\'s lock');
  assert((await write(next.token, `${FAMILY}.x`, FITS_BOB)).status === 201, 'the first carol\'s lock holds the next one');
  assert((await listed(op.token, `&account=${name}`)).length === 0, 'a row of the first carol is left');
});

console.log('\nCleanup');
for (const who of [alice, bob]) await json(`/v1/owners/${who.name}`, { method: 'DELETE', headers: auth(who.token) });

finish();

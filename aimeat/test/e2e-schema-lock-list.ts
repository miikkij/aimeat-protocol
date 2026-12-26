/**
 * @file test/e2e-schema-lock-list.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who sees which schema locks in GET /v1/schemas (services/schema-lock/internal/shown.ts).
 *
 *   Alice and bob do not know each other; carol is in alice's organism; the first account is the
 *   operator. The rows name account holders and organism ids, so:
 *   STRANGER — a request with no sign-in and the shared anonymous token are answered as before, with the
 *             node's own locks and the operator's alone; bob and his agent see nothing of alice's locks,
 *             her organism's or her private CSM's.
 *   USE     — bob's list has the node's locks, the operator's and his own; alice, her agent and carol see
 *             the organism's; a public CSM's row is in every signed-in caller's list; the operator sees every node-wide
 *             lock.
 *   ONE KEY — a program without a sign-in still reads the schema of an organism's record type by its key,
 *             and what it builds from it is stored; aimeat_csm lock_get answers bob the same way.
 * @structure setup · stranger · use · one key
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-schema-lock-list
 * @version-history
 *   v1.1.0 — 2026-12-26 — The list answers without a sign-in.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { assert, BASE, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpAgent } from './helpers/mcp-session.js';

const stamp = Date.now().toString(36);
const enc = encodeURIComponent;
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const show = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body).slice(0, 400)}`;
const SHAPE = { type: 'object', required: ['title'], properties: { title: { type: 'string' } } };

const lock = (token: string, key: string) => json(`/v1/memory/${enc(key)}/schema`, {
  method: 'PUT', headers: auth(token), body: JSON.stringify({ schema: SHAPE, apply_to: 'prefix', schema_mode: 'open' }),
});
const listFor = async (token?: string) => {
  const r = await json('/v1/schemas', token ? { headers: auth(token) } : {});
  assert(r.status === 200, `the list: ${show(r)}`);
  return r.body.data.schemas as Array<{ key: string; locked_by: string; account: string | null }>;
};
const keysFor = async (token: string) => (await listFor(token)).map(s => s.key);

let op: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner, carol!: RegisteredOwner;
let aliceBot: McpAgent, bobBot: McpAgent;
let org = '';
const NODE_KEY = `sllnode${stamp}`;
const ALICE_KEY = `sllalice${stamp}`;
const BOB_KEY = `sllbob${stamp}`;
let orgKey = '', publicCsm = '', privateCsm = '';

console.log('\n=== Who sees which schema locks in the list ===\n');

await test('Setup: the operator, alice with an organism that carol is in, and bob', async () => {
  op = await registerOwner(BASE, `sllop${stamp}`);
  alice = await registerOwner(BASE, `sllalice${stamp}`);
  bob = await registerOwner(BASE, `sllbob${stamp}`);
  carol = await registerOwner(BASE, `sllcarol${stamp}`);
  assert(op.roles.includes('operator') && !alice.roles.includes('operator') && !bob.roles.includes('operator'), 'the roles are not the ones the cases need');
  aliceBot = await makeAgent(BASE, alice, ['memory:read', 'memory:write']);
  bobBot = await makeAgent(BASE, bob, ['memory:read', 'memory:write']);

  const made = await json('/v1/organisms', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name: `Sll ${stamp}`, description: 'x', type: 'project', join_policy: 'open', visibility: 'public' }) });
  assert(made.status === 201, `the organism: ${show(made)}`);
  org = made.body.data.organism?.id ?? made.body.data.id;
  const joined = await json(`/v1/organisms/${org}/join`, { method: 'POST', headers: auth(carol.token), body: '{}' });
  assert(joined.status === 201, `carol joins: ${show(joined)}`);

  orgKey = `organism.${org}.shared.sll`;
  for (const [who, key] of [[op, NODE_KEY], [alice, ALICE_KEY], [bob, BOB_KEY], [alice, orgKey]] as const) {
    const r = await lock(who.token, key);
    assert(r.status === 200, `the lock on ${key}: ${show(r)}`);
  }
  for (const visibility of ['public', 'private'] as const) {
    const yaml = `csm: "1.0"\nservice:\n  name: sll${visibility}${stamp}\n  type: data\n  description: Rows\ndata_schema:\n  required:\n    t: { type: number }\n`;
    const r = await fetch(`${BASE}/v1/csm?visibility=${visibility}`, { method: 'POST', headers: { 'Content-Type': 'text/yaml', ...auth(alice.token) }, body: yaml });
    const body = await r.json() as any;
    assert(r.status === 201, `the ${visibility} CSM: ${show({ status: r.status, body })}`);
    if (visibility === 'public') publicCsm = `csm.${body.data.csm.name}`; else privateCsm = `csm.${body.data.csm.name}`;
  }
});

console.log('\nA stranger');

await test('a request with no sign-in and the shared anonymous token read the node\'s and the operator\'s locks, and no other\'s', async () => {
  const anon = await json('/v1/auth/anonymous', { method: 'POST' });
  const token = anon.body?.data?.token as string | undefined;
  for (const [who, t] of [['no sign-in', undefined], ...(token ? [['the anonymous token', token] as const] : [])] as const) {
    const rows = await listFor(t);
    assert(rows.some(r => r.key === NODE_KEY) && rows.some(r => r.locked_by.startsWith('system@')), `${who} misses a lock of the node's: ${rows.map(r => r.key).join(', ')}`);
    for (const key of [ALICE_KEY, BOB_KEY, orgKey, publicCsm, privateCsm]) assert(!rows.some(r => r.key === key), `${who} sees ${key}`);
    const text = JSON.stringify(rows);
    for (const name of [alice.name, bob.name, carol.name, org]) assert(!text.includes(name), `${who} reads ${name}`);
    const asked = await json(`/v1/schemas?account=${alice.name}`, t ? { headers: auth(t) } : {});
    assert(!JSON.stringify(asked.body).includes(ALICE_KEY), `${who} reads alice's locks by naming her: ${show(asked)}`);
  }
});

await test('bob and his agent see no lock, name or organism of alice\'s', async () => {
  for (const [who, token] of [['bob', bob.token], ['bob\'s agent', bobBot.token]] as const) {
    const rows = await listFor(token);
    for (const key of [ALICE_KEY, orgKey, privateCsm]) assert(!rows.some(r => r.key === key), `${who} sees ${key}`);
    assert(!JSON.stringify(rows).includes(org), `${who} sees the id of alice's organism`);
    assert(rows.every(r => !r.locked_by.includes(alice.name) || r.key === publicCsm), `${who} sees a lock alice holds: ${JSON.stringify(rows.filter(r => r.locked_by.includes(alice.name)))}`);
  }
  const his = await lock(bob.token, orgKey);
  expectRefusal(his, 403);
  assert((await keysFor(alice.token)).includes(orgKey), 'the organism\'s lock is there after bob\'s attempt');
});

console.log('\nThe designed use');

await test('bob sees his own lock, the operator\'s, the node\'s and a public CSM\'s', async () => {
  const rows = await listFor(bob.token);
  assert(rows.find(r => r.key === BOB_KEY)?.account === bob.name, 'his own lock is there, as his account\'s');
  assert(rows.find(r => r.key === NODE_KEY)?.account === null, 'the operator\'s is there, as every account\'s');
  assert(rows.some(r => r.locked_by.startsWith('system@')), 'the node\'s own locks are there');
  assert(rows.some(r => r.key === publicCsm), 'the public CSM\'s lock is there');
  assert((await keysFor(bobBot.token)).includes(BOB_KEY), 'his agent sees his lock too');
});

await test('alice, her agent and carol see the organism\'s lock; carol leaves and sees it no more', async () => {
  for (const [who, token] of [['alice', alice.token], ['her agent', aliceBot.token], ['carol', carol.token]] as const) {
    assert((await keysFor(token)).includes(orgKey), `${who} does not see the lock of the organism`);
  }
  assert((await keysFor(alice.token)).includes(privateCsm), 'alice does not see the lock of her private CSM');
  const left = await json(`/v1/organisms/${org}/leave`, { method: 'POST', headers: auth(carol.token), body: '{}' });
  assert(left.status === 200, `carol leaves: ${show(left)}`);
  assert(!(await keysFor(carol.token)).includes(orgKey), 'carol sees the lock of an organism she left');
});

await test('the operator sees every node-wide lock, and one account\'s by naming it', async () => {
  const keys = await keysFor(op.token);
  assert(keys.includes(orgKey) && keys.includes(NODE_KEY) && !keys.includes(ALICE_KEY), `the operator's list: ${keys.length} rows`);
  const named = await json(`/v1/schemas?account=${alice.name}`, { headers: auth(op.token) });
  assert((named.body.data.schemas as Array<{ key: string }>).some(s => s.key === ALICE_KEY), 'the operator reads alice\'s by naming her');
});

console.log('\nOne lock by its key');

await test('a program without a sign-in reads the shape of an organism\'s record type, and a record built from it is stored', async () => {
  const key = `${orgKey}.r1`;
  const read = await json(`/v1/memory/${enc(key)}/schema`);
  assert(read.status === 200 && read.body.data.has_schema === true, `the schema without a sign-in: ${show(read)}`);
  const value = Object.fromEntries((read.body.data.schema.required as string[]).map(f => [f, 'soup']));
  const bad = await json('/v1/memory', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ key, value: {}, visibility: 'private' }) });
  expectRefusal(bad, 422, 'SCHEMA_VALIDATION_FAILED');
  const good = await json('/v1/memory', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ key, value, visibility: 'private' }) });
  assert(good.status === 201, `the record built from the schema: ${show(good)}`);
  const back = await json(`/v1/memory/${enc(key)}`, { headers: auth(alice.token) });
  assert(back.body.data?.value?.title === 'soup', `read back: ${show(back)}`);
});

await test('aimeat_csm lock_get answers bob\'s agent the operator\'s lock, and alice\'s as no lock', async () => {
  const session = await openSession(BASE, bobBot.token);
  const nodes = await callTool(session, 'aimeat_csm', { action: 'lock_get', key: `${NODE_KEY}.a` });
  assert(nodes.data?.has_schema === true && nodes.data.schema?.properties?.title, `the operator's lock: ${JSON.stringify(nodes).slice(0, 300)}`);
  const hers = await callTool(session, 'aimeat_csm', { action: 'lock_get', key: `${ALICE_KEY}.a` });
  assert(hers.data?.has_schema === false && Object.keys(hers.data).length === 2, `alice's lock: ${JSON.stringify(hers).slice(0, 300)}`);
});

finish();

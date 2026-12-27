/**
 * @file test/e2e-install-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How many cortexes and extensions one account and one node hold (services/quota/install-quotas.ts).
 *   That five full accounts leave room for a sixth extension account, and that an account with 100
 *   cortexes installs the next one on a node set to 500, is held at the real numbers by
 *   test/unit/install-limits.test.ts.
 *
 *   Alice, bob and carol do not know each other; the first account is the operator.
 *   NODE-WIDE — the operator's own number is the limit as it is: carol alone installs up to it, and past
 *               it everybody is refused. 0 refuses every new install, and what is installed works.
 *   FILL      — with a number per account too, carol is refused and bob and the operator still install.
 *   UPGRADE   — alice installed three before the limit became two: she updates and activates what she
 *               has, and only a fourth new one is refused, by POST, PUT and the MCP tool alike.
 *   USE       — bob installs up to the limit; the operator installs past it; the settings read back.
 *   EXTENSIONS — the upgrade, the use, the operator's number and 0 again, on POST and PUT /v1/extensions.
 * @structure setup · node-wide · fill · upgrade · use · settings · extensions
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-install-limits
 * @version-history
 *   v1.2.0 — 2026-12-26 — The automatic value is -1, 0 refuses every new install, and beside a node-wide
 *     number an account has no cortex limit of its own unless the operator sets one.
 *   v1.1.0 — 2026-12-25 — The same for extensions.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { assert, BASE, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';

const stamp = Date.now().toString(36);
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const show = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body).slice(0, 400)}`;

const manifest = (name: string, version = '1.0.0') => `apiVersion: cortex.aimeat.org/v1
kind: Extension
metadata:
  name: ${name}
  namespace: community
  description: "Install limit fixture"
  author: e2e
spec:
  version: "${version}"
  components:
    - type: prompt
      name: hello
      content: "Say hello"
`;
const install = (who: RegisteredOwner, name: string) => json('/v1/cortex', {
  method: 'POST', headers: auth(who.token), body: JSON.stringify({ manifest: manifest(name) }), retry429: false,
});
const put = (who: RegisteredOwner, name: string, version: string) => json(`/v1/cortex/${name}`, {
  method: 'PUT', headers: auth(who.token), body: JSON.stringify({ manifest: manifest(name, version) }), retry429: false,
});
const setSetting = async (path: string, value: number) => {
  const r = await json('/v1/admin/config', { method: 'PUT', headers: auth(op.token), body: JSON.stringify({ changes: [{ path, value }] }) });
  assert(r.status === 200, `${path} = ${value}: ${show(r)}`);
};
const held = async () => {
  const r = await json('/v1/cortex', { headers: auth(op.token) });
  const rows = (r.body?.data?.extensions ?? []) as Array<{ name: string; installed_by: string }>;
  const shipped = rows.filter(x => x.installed_by.startsWith('system@')).length;
  return { shipped, people: rows.length - shipped };
};

let op!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner, carol!: RegisteredOwner;
const name = (who: string, n: number) => `ilim${who}${n}${stamp}`;

console.log('\n=== How many cortexes one account and one node hold ===\n');

await test('Setup: the operator, and three accounts that do not know each other; alice installs three cortexes', async () => {
  op = await registerOwner(BASE, `ilimop${stamp}`);
  alice = await registerOwner(BASE, `ilimalice${stamp}`);
  bob = await registerOwner(BASE, `ilimbob${stamp}`);
  carol = await registerOwner(BASE, `ilimcarol${stamp}`);
  assert(op.roles.includes('operator') && [alice, bob, carol].every(o => !o.roles.includes('operator')), 'the roles are not the ones the cases need');
  for (let i = 1; i <= 3; i++) {
    const r = await install(alice, name('a', i));
    assert(r.status === 201, `alice's cortex ${i}: ${show(r)}`);
  }
});

console.log('\nThe operator\'s node-wide number');

await test('it is the limit as it is: carol alone installs up to it, and past it the node refuses everybody by name', async () => {
  const { shipped, people } = await held();
  assert(shipped > 1 && people === 3, `the node ships ${shipped}, people hold ${people}`);
  await setSetting('cortex.max_installed', people + 3);
  for (const i of [1, 2, 3]) {
    const r = await install(carol, name('c', i));
    assert(r.status === 201, `carol's ${i}: ${show(r)}`);
  }
  for (const [who, n] of [[carol, name('c', 4)], [bob, name('b', 1)], [op, name('o', 1)]] as const) expectRefusal(await install(who, n), 413, 'QUOTA_EXCEEDED');
});

await test('0 refuses every new cortex, and alice updates one she has', async () => {
  await setSetting('cortex.max_installed', 0);
  const r = await json('/v1/admin/config', { headers: auth(op.token) });
  assert(r.body.data.schema['cortex.max_installed'].value === 0, '0 reads back');
  for (const [who, n] of [[alice, name('a', 4)], [bob, name('b', 1)], [op, name('o', 1)]] as const) expectRefusal(await install(who, n), 413, 'QUOTA_EXCEEDED');
  const updated = await put(alice, name('a', 1), '1.0.1');
  assert(updated.status === 200, `alice's update: ${show(updated)}`);
  expectRefusal(await json(`/v1/cortex/${encodeURIComponent(`${alice.name}/${name('a', 1)}`)}`, {
    method: 'PUT', headers: auth(bob.token), body: JSON.stringify({ manifest: manifest(name('a', 1), '9.9.9') }), retry429: false,
  }), 403);
  const kept = await json(`/v1/cortex/${name('a', 1)}`, { headers: auth(alice.token) });
  assert(kept.body.data?.version === '1.0.1', `alice's version after bob's attempt: ${show(kept)}`);
});

console.log('\nOne account cannot fill the node');

await test('with a number per account, carol is refused, and bob and the operator still install', async () => {
  const { people } = await held();
  await setSetting('cortex.max_installed', people + 2);
  await setSetting('cortex.max_per_owner', 3);
  expectRefusal(await install(carol, name('c', 4)), 429, 'CORTEX_LIMIT');
  const his = await install(bob, name('b', 1));
  assert(his.status === 201, `bob, who holds nothing, is refused: ${show(his)}`);
  const theirs = await install(op, name('o', 1));
  assert(theirs.status === 201, `the operator is refused: ${show(theirs)}`);
  await setSetting('cortex.max_installed', -1);
});

console.log('\nAn account that is past its limit already');

await test('the limit becomes two: alice updates and activates the three she has, and a fourth is refused', async () => {
  await setSetting('cortex.max_per_owner', 2);
  for (let i = 1; i <= 3; i++) {
    const updated = await put(alice, name('a', i), '1.1.0');
    assert(updated.status === 200, `the update of ${i}: ${show(updated)}`);
    const on = await json(`/v1/cortex/${name('a', i)}/activate`, { method: 'POST', headers: auth(alice.token), body: '{}' });
    assert(on.status === 200, `the activation of ${i}: ${show(on)}`);
  }
  expectRefusal(await install(alice, name('a', 4)), 429, 'CORTEX_LIMIT');
  expectRefusal(await put(alice, name('a', 4), '1.0.0'), 429, 'CORTEX_LIMIT');
  const bot = await makeAgent(BASE, alice, ['cortex:write', 'memory:read', 'memory:write']);
  const viaTool = await callTool(await openSession(BASE, bot.token), 'aimeat_cortex_install', { manifest: manifest(name('a', 4)) });
  assert(viaTool.isError && JSON.stringify(viaTool).includes('Maximum 2 cortex extensions per owner'), `the tool: ${JSON.stringify(viaTool).slice(0, 300)}`);
  const list = await json('/v1/cortex', { headers: auth(alice.token) });
  const hers = (list.body.data.extensions as Array<{ name: string }>).filter(x => x.name.startsWith('ilima') && x.name.endsWith(stamp)).length;
  assert(hers === 3, `alice still has three, and the list shows ${hers}`);
  const gone = await json(`/v1/cortex/${name('a', 4)}`, { headers: auth(alice.token) });
  assert(gone.status === 404, `the refused one was stored: ${show(gone)}`);
});

await test('she uninstalls two and installs one again', async () => {
  for (const i of [2, 3]) {
    const r = await json(`/v1/cortex/${name('a', i)}`, { method: 'DELETE', headers: auth(alice.token) });
    assert(r.status === 200, `the uninstall of ${i}: ${show(r)}`);
  }
  const r = await install(alice, name('a', 5));
  assert(r.status === 201, `a place is free: ${show(r)}`);
});

console.log('\nThe designed use');

await test('bob installs up to the limit, and the operator past it', async () => {
  const second = await install(bob, name('b', 2));
  assert(second.status === 201, `bob's second: ${show(second)}`);
  expectRefusal(await install(bob, name('b', 3)), 429, 'CORTEX_LIMIT');
  for (const i of [2, 3, 4]) {
    const r = await install(op, name('o', i));
    assert(r.status === 201, `the operator's ${i}: ${show(r)}`);
  }
});

await test('the settings: 0 per account leaves new installs to the operator; both go back to -1, automatic, and nothing goes under it', async () => {
  await setSetting('cortex.max_per_owner', 0);
  expectRefusal(await install(bob, name('b', 3)), 429, 'CORTEX_LIMIT');
  const theirs = await install(op, name('o', 5));
  assert(theirs.status === 201, `the operator at 0 per account: ${show(theirs)}`);
  for (const path of ['cortex.max_per_owner', 'cortex.max_installed']) {
    await setSetting(path, -1);
    const bad = await json('/v1/admin/config', { method: 'PUT', headers: auth(op.token), body: JSON.stringify({ changes: [{ path, value: -2 }] }) });
    assert(bad.status === 400, `${path} = -2 is refused: ${show(bad)}`);
    const r = await json('/v1/admin/config', { headers: auth(op.token) });
    assert(r.body.data.schema[path].value === -1, `${path} reads back: ${JSON.stringify(r.body.data.schema[path])}`);
  }
  const third = await install(bob, name('b', 3));
  assert(third.status === 201, `bob, once both are automatic: ${show(third)}`);
});

console.log('\nExtensions');

const extBody = (extName: string, version = '1.0.0') => JSON.stringify({
  manifest: JSON.stringify({
    metadata: { name: extName, version, description: 'install limit fixture', author: 'e2e' },
    actions: [{ id: 'run', method: 'POST', path: '/run', script: 'run' }],
  }),
  scripts: { run: 'export default async function(ctx, input){ return { ok: true }; }' },
});
const installExt = (who: RegisteredOwner, extName: string) =>
  json('/v1/extensions', { method: 'POST', headers: auth(who.token), body: extBody(extName), retry429: false });

await test('the node-wide number for extensions: 0 refuses everybody a new one, and -1 is automatic', async () => {
  const reads = async (value: number) => {
    const entry = (await json('/v1/admin/config', { headers: auth(op.token) })).body.data.schema['extensions.max_installed'];
    assert(entry.value === value, `reads back: ${JSON.stringify(entry)}`);
  };
  await setSetting('extensions.max_installed', 0);
  await reads(0);
  for (const [who, n] of [[alice, name('xa', 1)], [bob, name('xb', 1)], [op, name('xo', 1)]] as const) expectRefusal(await installExt(who, n), 409, 'LIMIT_EXCEEDED');
  await setSetting('extensions.max_installed', -1);
  await reads(-1);
});

await test('alice has three when the limit becomes two: she updates and activates them, and only a fourth is refused', async () => {
  for (let i = 1; i <= 3; i++) {
    const r = await installExt(alice, name('xa', i));
    assert(r.status === 201, `alice's extension ${i}: ${show(r)}`);
  }
  await setSetting('extensions.max_per_owner', 2);
  for (let i = 1; i <= 3; i++) {
    const updated = await json(`/v1/extensions/${name('xa', i)}`, { method: 'PUT', headers: auth(alice.token), body: extBody(name('xa', i), '1.1.0') });
    assert(updated.status === 200, `the update of ${i}: ${show(updated)}`);
    const on = await json(`/v1/extensions/${name('xa', i)}/activate`, { method: 'POST', headers: auth(alice.token), body: '{}' });
    assert(on.status === 200, `the activation of ${i}: ${show(on)}`);
    const ran = await json(`/v1/ext/${name('xa', i)}/run`, { method: 'POST', headers: auth(alice.token), body: '{}' });
    assert(ran.status === 200, `the call of ${i}: ${show(ran)}`);
  }
  expectRefusal(await installExt(alice, name('xa', 4)), 429, 'EXTENSION_LIMIT');
});

await test('bob installs up to the limit, and the operator past it, in person and by an agent', async () => {
  for (const i of [1, 2]) {
    const r = await installExt(bob, name('xb', i));
    assert(r.status === 201, `bob's ${i}: ${show(r)}`);
  }
  expectRefusal(await installExt(bob, name('xb', 3)), 429, 'EXTENSION_LIMIT');
  for (const i of [1, 2, 3]) {
    const r = await installExt(op, name('xo', i));
    assert(r.status === 201, `the operator's ${i}: ${show(r)}`);
  }
  const bot = await makeAgent(BASE, op, ['ext:write', 'memory:read']);
  const r = await json('/v1/extensions', { method: 'POST', headers: auth(bot.token), body: extBody(name('xo', 4)), retry429: false });
  assert(r.status === 201, `the operator's agent: ${show(r)}`);
});

await test('a number the operator sets is the limit as it is; back at -1 there is room again', async () => {
  const r = await json('/v1/extensions', { headers: auth(op.token) });
  const people = ((r.body?.data?.extensions ?? []) as Array<{ installedBy?: string; installed_by?: string }>)
    .filter(x => !String(x.installed_by ?? x.installedBy).startsWith('system@')).length;
  assert(people >= 9, `the node lists ${people} extensions`);
  await setSetting('extensions.max_installed', people);
  expectRefusal(await installExt(carol, name('xc', 1)), 409, 'LIMIT_EXCEEDED');
  await setSetting('extensions.max_installed', -1);
  const now = await installExt(carol, name('xc', 1));
  assert(now.status === 201, `carol, once the number is -1: ${show(now)}`);
  const hers = await json(`/v1/extensions/${name('xc', 1)}`, { headers: auth(carol.token) });
  assert(hers.status === 200 && hers.body.data?.extension?.name === name('xc', 1), `carol reads it: ${show(hers)}`);
  await setSetting('extensions.max_per_owner', 100);
});

finish();

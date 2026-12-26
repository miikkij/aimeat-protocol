/**
 * @file test/e2e-cortex-parts-visibility.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who reads what an activated cortex makes: its seed data, prompts and vocabularies (memory
 *   records), its actions and its boards. Alice installs; bob and carol are strangers to her; the first
 *   account is the operator, who turns cortex.private_parts on after the first section.
 *
 *   OFF     — the default: the parts of a private cortex are public after an install, an activation, a
 *             change of visibility, a redeploy, a package update and a restore from a backup.
 *   OLDER   — those cortexes keep their public parts through all of it when the setting is turned on,
 *             until alice sets the visibility: `private` closes them although they are private already.
 *   PRIVATE — installed while it is on: bob, carol and a caller with no sign-in read none of the parts,
 *             by address or in a list; alice and her agent read and list them, also at the address a
 *             public cortex uses. A package update keeps what the cortex had.
 *   PUBLIC  — a public cortex works as with the setting off: everybody reads its parts.
 *   CHANGE  — alice changes the visibility and the parts move with it, both ways; a seed record she
 *             edited stays hers and closed, and an uninstall leaves it.
 *   OFF AGAIN — what is private stays private, also after a restore.
 * @structure setup · off · older · private · public · change · off again · cleanup
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-cortex-parts-visibility
 * @version-history
 *   v1.2.0 — 2026-12-26 — GET /v1/catalogue, its action list and its action by id: alice and her agent see her
 *     private action, no stranger does.
 *   v1.1.0 — 2026-12-26 — The setting cortex.private_parts: the default, turning it on over older cortexes,
 *     and package update and restore with it off and on.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { assert, BASE, expectHiddenFromOther, finish, json, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpAgent } from './helpers/mcp-session.js';

const stamp = Date.now().toString(36);
const enc = encodeURIComponent;
const auth = (token?: string): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {});
const show = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body).slice(0, 300)}`;

let op!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner, carol!: RegisteredOwner;
let aliceBot!: McpAgent, bobBot!: McpAgent;

const manifest = (name: string, version = '1.0.0') => `apiVersion: cortex.aimeat.org/v1
kind: Extension
metadata:
  name: ${name}
  namespace: community
  description: "Parts fixture"
  author: e2e
spec:
  version: "${version}"
  components:
    - type: seed-data
      entries:
        - key: "${name}.seed"
          value: { text: "seed ${version}" }
        - key: "${name}.edited"
          value: { text: "seed ${version}" }
    - type: prompt
      name: ask
      content: "Prompt ${version} of ${name}"
    - type: ontology
      name: words
      concepts:
        soup: { label: "Soup" }
    - type: action
      name: cook
      description: "Action of ${name}"
      input_schema: { type: object, properties: {} }
    - type: board-template
      name: talk
      title: "Board of ${name}"
      visibility: public
      seed_posts:
        - title: "First"
          body: "First post of ${name}"
`;

const post = (path: string, token: string, body: unknown = {}, method = 'POST') => json(path, { method, headers: auth(token), body: JSON.stringify(body) });
const memoryKeys = (name: string) => [`${name}.seed`, `${name}.edited`, `__cortex__/${name}/prompts/ask`, `__cortex__/${name}/ontology/words`];
const actionId = (name: string) => `cortex-${name}-cook`;
const boardId = (name: string) => `cortex-${name}-talk`;
const readAt = (key: string, token?: string, owner = alice.name) => json(`/v1/memory/${enc(owner)}/${enc(key)}`, { headers: auth(token) });

/** Every part of alice's cortex this caller reaches, by its address and in the list that shows it. */
async function partsSeen(name: string, token?: string): Promise<string[]> {
  const seen: string[] = [];
  for (const key of memoryKeys(name)) {
    for (const owner of [alice.name, alice.ghii]) {
      if ((await readAt(key, token, owner)).status === 200) seen.push(`${owner}/${key}`);
    }
  }
  const id = actionId(name);
  const actions = await json('/v1/actions?per_page=200', { headers: auth(token) });
  if (JSON.stringify(actions.body).includes(id)) seen.push(`list:${id}`);
  if ((await json(`/v1/actions/${enc(alice.ghii)}/${enc(id)}`, { headers: auth(token) })).status === 200) seen.push(id);
  const boards = await json('/v1/boards', { headers: auth(token) });
  if (JSON.stringify(boards.body).includes(boardId(name))) seen.push(`list:${boardId(name)}`);
  const posts = await json(`/v1/boards/${boardId(name)}/posts`, { headers: auth(token) });
  if (JSON.stringify(posts.body).includes(`First post of ${name}`)) seen.push(boardId(name));
  return seen;
}

const STRANGERS = () => [['bob', bob.token], ['carol', carol.token], ['bob\'s agent', bobBot.token], ['a caller with no sign-in', undefined]] as const;

/** What strangers reach of the cortex: empty when its parts are private. */
async function leaks(name: string): Promise<string> {
  const out: string[] = [];
  for (const [who, token] of STRANGERS()) for (const part of await partsSeen(name, token)) out.push(`${who} reaches ${part}`);
  return out.join(', ');
}

/** The parts of the cortex, each at the address and in the list where a public cortex shows it. */
const allParts = (name: string) => [
  ...memoryKeys(name).map(k => `${alice.name}/${k}`), `list:${actionId(name)}`, actionId(name), `list:${boardId(name)}`, boardId(name),
];
const isBoard = (part: string) => part.includes('-talk');

/** The parts alice does not reach there: empty for every cortex of hers, whatever its visibility. */
async function hersMissing(name: string): Promise<string> {
  const seen = await partsSeen(name, alice.token);
  return allParts(name).filter(p => !seen.includes(p)).join(', ');
}

/** The parts a stranger does not reach: empty when they are public. A board needs a sign-in to read. */
async function closedTo(name: string): Promise<string> {
  const asBob = await partsSeen(name, bob.token);
  const asNobody = await partsSeen(name);
  return [
    ...allParts(name).filter(p => !asBob.includes(p)).map(p => `bob: ${p}`),
    ...allParts(name).filter(p => !isBoard(p) && !asNobody.includes(p)).map(p => `no sign-in: ${p}`),
  ].join(', ');
}

async function install(name: string): Promise<void> {
  const made = await post('/v1/cortex', alice.token, { manifest: manifest(name) });
  assert(made.status === 201, `install: ${show(made)}`);
}

async function activate(name: string): Promise<void> {
  const on = await post(`/v1/cortex/${name}/activate`, alice.token);
  assert(on.status === 200, `activate: ${show(on)}`);
}

/** An update of an active cortex takes it down and activates it again. */
async function update(name: string, version: string): Promise<void> {
  const up = await post(`/v1/cortex/${name}`, alice.token, { manifest: manifest(name, version) }, 'PUT');
  assert(up.status === 200, `update: ${show(up)}`);
}

async function setVisibility(name: string, visibility: 'public' | 'private'): Promise<void> {
  const set = await post(`/v1/cortex/${name}/visibility`, alice.token, { visibility });
  assert(set.status === 200 && set.body.data?.visibility === visibility, `visibility: ${show(set)}`);
}

async function uninstall(name: string): Promise<void> {
  const gone = await json(`/v1/cortex/${name}`, { method: 'DELETE', headers: auth(alice.token) });
  assert(gone.status === 200, `uninstall ${name}: ${show(gone)}`);
}

async function privateParts(on: boolean): Promise<void> {
  const r = await post('/v1/admin/config', op.token, { changes: [{ path: 'cortex.private_parts', value: on }] }, 'PUT');
  assert(r.status === 200, `cortex.private_parts = ${on}: ${show(r)}`);
}

/** Alice's backup of everything of hers, as the ZIP the node gives. */
async function backup(): Promise<string> {
  const res = await fetch(`${BASE}/v1/apps/backup`, { headers: auth(alice.token) });
  assert(res.status === 200, `backup: ${res.status}`);
  return Buffer.from(await res.arrayBuffer()).toString('base64');
}

/** The cortex is uninstalled, comes back from the backup and is activated. */
async function restoreFrom(zip: string, name: string): Promise<void> {
  await uninstall(name);
  assert((await partsSeen(name, alice.token)).length === 0, `parts of ${name} are left after the uninstall`);
  const r = await post('/v1/apps/backup/restore', alice.token, { zip_base64: zip, selections: [], extensions: [{ name }] });
  assert(r.status === 200 && r.body.data.extensions_created.includes(name), `restore: ${show(r)}`);
  await activate(name);
}

interface Pack { group: string; instance: string; cortex: string }
let packCount = 0;
const packParts = (version: string) => [{
  id: 'cx', type: 'cortex', label: 'cx', dependencies: [], content: JSON.stringify({ manifest: manifest(`cpv-pack-${stamp}`, version), libs: {} }),
}];

/** Alice publishes a package with a cortex part and installs it. */
async function installPack(): Promise<Pack> {
  const made = await post('/v1/packages', alice.token, {
    name: `cpvpk${++packCount}${stamp}`, description: 'A cortex', category: 'utility', visibility: 'private', components: packParts('1.0.0'),
  });
  assert(made.status === 201, `publish: ${show(made)}`);
  const group = made.body.data.packageGroupId as string;
  const inst = await post(`/v1/packages/${enc(group)}/install`, alice.token, { label: 'pack' });
  assert(inst.status === 201, `install the package: ${show(inst)}`);
  const cortex = (inst.body.data.installedComponents as Array<{ type: string; registeredAs: string }>).find(c => c.type === 'cortex')?.registeredAs;
  assert(cortex, `no cortex among the parts: ${show(inst)}`);
  return { group, instance: inst.body.data.id as string, cortex };
}

async function updatePack(p: Pack, version: string): Promise<void> {
  await new Promise(r => setTimeout(r, 1100));   // a version is named by the second it was made
  const next = await post(`/v1/packages/${enc(p.group)}/versions`, alice.token, { changelog: version, status: 'published', visibility: 'private', components: packParts(version) });
  assert(next.status === 201, `version ${version}: ${show(next)}`);
  const moved = await post(`/v1/instances/${enc(p.instance)}/apply-migration`, alice.token, {
    targetVersion: next.body.data.version, components: [{ componentId: 'cx', action: 'replace' }],
  });
  assert(moved.status === 200, `the package update: ${show(moved)}`);
  const prompt = await readAt(`__cortex__/${p.cortex}/prompts/ask`, alice.token);
  assert(String(prompt.body.data?.value?.content).startsWith(`Prompt ${version} `), `the prompt after the update: ${show(prompt)}`);
}

/** Who reads the prompt the package's cortex made: everybody, or alice alone. */
async function packReaders(p: Pack): Promise<string> {
  const out: string[] = [];
  for (const [who, token] of [['alice', alice.token], ...STRANGERS()] as const) {
    let reads = false;
    for (const owner of [alice.name, alice.ghii]) reads ||= (await readAt(`__cortex__/${p.cortex}/prompts/ask`, token, owner)).status === 200;
    if (reads) out.push(who);
  }
  return out.join(', ');
}
const EVERYBODY = () => ['alice', ...STRANGERS().map(([who]) => who)].join(', ');

const PRIVATE = `cpv-a-${stamp}`;
const PUBLIC = `cpv-b-${stamp}`;
const OLDER = `cpv-c-${stamp}`;
const BY_AGENT = `cpv-d-${stamp}`;
const OLDER_PUBLIC = `cpv-e-${stamp}`;
const BACKED = `cpv-f-${stamp}`;
let olderPack!: Pack, olderZip = '';

console.log('\n=== Who reads the parts of a cortex ===\n');

await test('Setup: the operator, alice and her agent, bob and his agent, carol', async () => {
  op = await registerOwner(BASE, `cpvop${stamp}`);
  alice = await registerOwner(BASE, `cpvalice${stamp}`);
  bob = await registerOwner(BASE, `cpvbob${stamp}`);
  carol = await registerOwner(BASE, `cpvcarol${stamp}`);
  assert(op.roles.includes('operator') && !alice.roles.includes('operator') && !bob.roles.includes('operator'), 'the roles are not the ones the cases need');
  aliceBot = await makeAgent(BASE, alice, ['memory:read', 'catalogue:read', 'cortex:write']);
  bobBot = await makeAgent(BASE, bob, ['memory:read', 'catalogue:read']);
});

console.log('The setting is off, the default');

await test('The parts of a private cortex are public after its activation, a redeploy and a change of visibility, as before', async () => {
  const setting = (await json('/v1/admin/config', { headers: auth(op.token) })).body.data.schema['cortex.private_parts'];
  assert(setting?.value === false, `the default: ${JSON.stringify(setting)}`);
  await install(OLDER);
  await activate(OLDER);
  const first = await closedTo(OLDER);
  assert(first === '', `after the activation, not reached: ${first}`);
  await update(OLDER, '1.0.1');
  await setVisibility(OLDER, 'private');
  const set = await closedTo(OLDER);
  assert(set === '', `after private on the private one, not reached: ${set}`);
  await setVisibility(OLDER, 'public');
  await setVisibility(OLDER, 'private');
  const back = await closedTo(OLDER);
  assert(back === '', `after public and private again, not reached: ${back}`);
  const missing = await hersMissing(OLDER);
  assert(missing === '', `alice does not reach ${missing}`);
  await install(OLDER_PUBLIC);
  await activate(OLDER_PUBLIC);
  await setVisibility(OLDER_PUBLIC, 'public');
  const open = await closedTo(OLDER_PUBLIC);
  assert(open === '', `of the public one, not reached: ${open}`);
});

await test('So is the prompt of a package\'s cortex, after the install and after an update', async () => {
  olderPack = await installPack();
  const installed = await packReaders(olderPack);
  assert(installed === EVERYBODY(), `after the install, readers: ${installed}`);
  await updatePack(olderPack, '1.0.1');
  const updated = await packReaders(olderPack);
  assert(updated === EVERYBODY(), `after the update, readers: ${updated}`);
});

await test('So are the parts of a cortex restored from a backup', async () => {
  await install(BACKED);
  await activate(BACKED);
  olderZip = await backup();
  await restoreFrom(olderZip, BACKED);
  const closed = await closedTo(BACKED);
  assert(closed === '', `not reached: ${closed}`);
});

console.log('The operator turns the setting on');

await test('The cortexes installed before it keep their parts public, through another activation and a redeploy too', async () => {
  await privateParts(true);
  for (const name of [OLDER, OLDER_PUBLIC, BACKED]) {
    const closed = await closedTo(name);
    assert(closed === '', `${name}, not reached: ${closed}`);
  }
  const off = await post(`/v1/cortex/${OLDER}/deactivate`, alice.token);
  assert(off.status === 200, `deactivate: ${show(off)}`);
  await activate(OLDER);
  const again = await closedTo(OLDER);
  assert(again === '', `after another activation, not reached: ${again}`);
  await update(OLDER, '1.0.2');
  const updated = await closedTo(OLDER);
  assert(updated === '', `after the redeploy, not reached: ${updated}`);
  const missing = await hersMissing(OLDER);
  assert(missing === '', `alice does not reach ${missing}`);
});

await test('An update of the package installed before it keeps the prompt public', async () => {
  await updatePack(olderPack, '1.0.2');
  const updated = await packReaders(olderPack);
  assert(updated === EVERYBODY(), `after the update, readers: ${updated}`);
});

await test('A restore of the cortex backed up before it gives it back with public parts', async () => {
  await restoreFrom(olderZip, BACKED);
  const closed = await closedTo(BACKED);
  assert(closed === '', `not reached: ${closed}`);
});

await test('Alice sets the older ones to private, the private one too: their parts close to everybody else and stay hers', async () => {
  for (const name of [OLDER, OLDER_PUBLIC]) {
    await setVisibility(name, 'private');
    const seen = await leaks(name);
    assert(seen === '', seen);
    const missing = await hersMissing(name);
    assert(missing === '', `alice does not reach ${missing}`);
  }
  await setVisibility(OLDER, 'public');
  const closed = await closedTo(OLDER);
  assert(closed === '', `public again, not reached: ${closed}`);
});

console.log('A private cortex');

await test('Alice activates a private cortex: two strangers, an agent and a caller with no sign-in reach none of its parts', async () => {
  await install(PRIVATE);
  await activate(PRIVATE);
  const seen = await leaks(PRIVATE);
  assert(seen === '', seen);
});

await test('Alice reads and lists every part of it, also at the address a public cortex uses', async () => {
  const missing = await hersMissing(PRIVATE);
  assert(missing === '', `alice does not reach ${missing}`);
  const own = await json(`/v1/memory/${enc(`${PRIVATE}.seed`)}`, { headers: auth(alice.token) });
  assert(own.status === 200 && own.body.data?.value?.text === 'seed 1.0.0', `her own key: ${show(own)}`);
});

await test('The action search over MCP lists the action to alice\'s agent and not to bob\'s', async () => {
  const mine = await callTool(await openSession(BASE, aliceBot.token), 'aimeat_catalogue_search', { search: PRIVATE });
  assert(JSON.stringify(mine).includes(actionId(PRIVATE)), `alice's agent: ${JSON.stringify(mine).slice(0, 300)}`);
  const theirs = await callTool(await openSession(BASE, bobBot.token), 'aimeat_catalogue_search', { search: PRIVATE });
  assert(!JSON.stringify(theirs).includes(actionId(PRIVATE)), `bob's agent: ${JSON.stringify(theirs).slice(0, 300)}`);
});

await test('The catalogue lists and opens the action for alice and her agent, and for no stranger', async () => {
  const id = actionId(PRIVATE);
  const seenAt = async (token?: string): Promise<string> => {
    const out: string[] = [];
    // A search is read from the storage, a whole list from the cache.
    for (const list of [`/v1/catalogue?search=${PRIVATE}`, '/v1/catalogue?per_page=50', '/v1/catalogue/actions?per_page=50']) {
      const r = await json(list, { headers: auth(token) });
      assert(r.status === 200, `${list}: ${show(r)}`);
      if (JSON.stringify(r.body.data.actions).includes(id)) out.push(list);
    }
    const one = await json(`/v1/catalogue/${enc(id)}`, { headers: auth(token) });
    if (one.status === 200) out.push('by id');
    else assert(one.status === 404 && one.body.error?.code === 'ACTION_NOT_FOUND', `by id: ${show(one)}`);
    return out.join(', ');
  };
  const all = [`/v1/catalogue?search=${PRIVATE}`, '/v1/catalogue?per_page=50', '/v1/catalogue/actions?per_page=50', 'by id'].join(', ');
  // Alice asks first, so a cached answer of hers would show in the strangers' answers.
  for (const [who, token] of [['alice', alice.token], ['alice\'s agent', aliceBot.token]] as const) {
    const seen = await seenAt(token);
    assert(seen === all, `${who} sees it only at: ${seen}`);
  }
  for (const [who, token] of STRANGERS()) {
    const seen = await seenAt(token);
    assert(seen === '', `${who} sees it at: ${seen}`);
  }
});

await test('Alice edits a seed record and updates the cortex twice: her edit stays, the other seed is the new one', async () => {
  const edit = await post('/v1/memory', alice.token, { key: `${PRIVATE}.edited`, value: { text: 'mine' }, visibility: 'owner' });
  assert(edit.status === 200, `edit: ${show(edit)}`);
  await update(PRIVATE, '1.0.1');
  await update(PRIVATE, '1.0.2');
  const kept = await readAt(`${PRIVATE}.edited`, alice.token);
  assert(kept.body.data?.value?.text === 'mine', `the edited seed: ${show(kept)}`);
  const fresh = await readAt(`${PRIVATE}.seed`, alice.token);
  assert(fresh.body.data?.value?.text === 'seed 1.0.2', `the other seed: ${show(fresh)}`);
  const seen = await leaks(PRIVATE);
  assert(seen === '', seen);
});

await test('Alice\'s agent installs and activates a private cortex: its parts are the account\'s, and bob reaches none', async () => {
  const made = await post('/v1/cortex', aliceBot.token, { manifest: manifest(BY_AGENT) });
  assert(made.status === 201, `install: ${show(made)}`);
  const on = await post(`/v1/cortex/${BY_AGENT}/activate`, aliceBot.token);
  assert(on.status === 200, `activate: ${show(on)}`);
  const holder = aliceBot.gaii;
  for (const key of memoryKeys(BY_AGENT)) {
    const hers = await readAt(key, alice.token, holder);
    assert(hers.status === 200, `alice at ${key} of her agent: ${show(hers)}`);
    for (const [who, token] of STRANGERS()) {
      const got = await readAt(key, token, holder);
      expectHiddenFromOther(got, `${who} at ${key}`);
    }
  }
  const action = `/v1/actions/${enc(holder)}/${enc(actionId(BY_AGENT))}`;
  assert((await json(action, { headers: auth(alice.token) })).status === 200, 'alice does not read the action of her agent');
  assert((await json(action, { headers: auth(bob.token) })).status === 404, 'bob reads the action');
  const seen = await leaks(BY_AGENT);
  assert(seen === '', seen);
  const gone = await json(`/v1/cortex/${BY_AGENT}`, { method: 'DELETE', headers: auth(alice.token) });
  assert(gone.status === 200, `uninstall: ${show(gone)}`);
  assert((await readAt(`${BY_AGENT}.seed`, alice.token, holder)).status === 404, 'the seed record is left after the uninstall');
});

console.log('A public cortex');

await test('Alice activates a public cortex: everybody reads its parts, as before', async () => {
  await install(PUBLIC);
  await setVisibility(PUBLIC, 'public');
  await activate(PUBLIC);
  const closed = await closedTo(PUBLIC);
  assert(closed === '', `not reached: ${closed}`);
  const missing = await hersMissing(PUBLIC);
  assert(missing === '', `alice does not reach ${missing}`);
});

console.log('A package with a cortex');

await test('Alice installs one: the prompt is hers alone, also after an update, and an update keeps it public once she opened it', async () => {
  const pack = await installPack();
  const installed = await packReaders(pack);
  assert(installed === 'alice', `after the install, readers: ${installed}`);
  await updatePack(pack, '1.0.1');
  const updated = await packReaders(pack);
  assert(updated === 'alice', `after the update, readers: ${updated}`);
  await setVisibility(pack.cortex, 'public');
  await updatePack(pack, '1.0.2');
  const open = await packReaders(pack);
  assert(open === EVERYBODY(), `after she opened it and updated, readers: ${open}`);
});

console.log('Alice changes the visibility');

await test('Alice makes the private cortex public: its parts open, and the record she edited stays closed', async () => {
  await setVisibility(PRIVATE, 'public');
  const closed = await closedTo(PRIVATE);
  assert(closed === '', `not reached: ${closed}`);
  const open = await readAt(`${PRIVATE}.edited`, bob.token);
  assert(open.body.data?.value?.text === 'seed 1.0.2', `bob reads the seed and not her edit: ${show(open)}`);
  const hers = await readAt(`${PRIVATE}.edited`, bob.token, alice.ghii);
  assert(hers.status === 404, `bob at her own record: ${show(hers)}`);
  const own = await json(`/v1/memory/${enc(`${PRIVATE}.edited`)}`, { headers: auth(alice.token) });
  assert(own.body.data?.value?.text === 'mine', `alice's edit: ${show(own)}`);
});

await test('Alice makes the public cortex private: nobody else reaches its parts, and she still does', async () => {
  await setVisibility(PUBLIC, 'private');
  const seen = await leaks(PUBLIC);
  assert(seen === '', seen);
  const missing = await hersMissing(PUBLIC);
  assert(missing === '', `alice does not reach ${missing}`);
});

console.log('The operator turns the setting off again');

await test('A cortex that was private keeps its parts private, through a redeploy and a restore too', async () => {
  const zip = await backup();
  await restoreFrom(zip, PUBLIC);
  const restored = await leaks(PUBLIC);
  assert(restored === '', `restored while it is on: ${restored}`);
  await privateParts(false);
  await update(PUBLIC, '1.0.1');
  const seen = await leaks(PUBLIC);
  assert(seen === '', `after the redeploy: ${seen}`);
  await restoreFrom(zip, PUBLIC);
  const again = await leaks(PUBLIC);
  assert(again === '', `after the restore: ${again}`);
  const missing = await hersMissing(PUBLIC);
  assert(missing === '', `alice does not reach ${missing}`);
});

console.log('Cleanup');

await test('Alice uninstalls them: the parts go, and the record she edited stays', async () => {
  for (const name of [PRIVATE, PUBLIC, OLDER, OLDER_PUBLIC, BACKED]) await uninstall(name);
  for (const name of [PUBLIC, OLDER, OLDER_PUBLIC, BACKED]) {
    const left = await partsSeen(name, alice.token);
    assert(left.length === 0, `after the uninstall alice still reaches ${left.join(', ')}`);
  }
  const own = await json(`/v1/memory/${enc(`${PRIVATE}.edited`)}`, { headers: auth(alice.token) });
  assert(own.status === 200 && own.body.data?.value?.text === 'mine', `alice's edit after the uninstall: ${show(own)}`);
  for (const who of [alice, bob, carol]) await json(`/v1/owners/${who.name}`, { method: 'DELETE', headers: auth(who.token) });
});

finish();

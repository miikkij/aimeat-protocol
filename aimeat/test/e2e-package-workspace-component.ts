/**
 * @file test/e2e-package-workspace-component.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A package whose install bundle makes a place for the installer (NextGen 2026-12 #11),
 *   on the runner's node, with the seeded example package "business-starter" (one shared place, one
 *   workspace with example rows, no app). Routes: POST /v1/packages/:groupId/install,
 *   GET /v1/instances (`sets`), POST /v1/set-installs/:setId/clear-examples, DELETE /v1/set-installs/:setId;
 *   MCP: aimeat_package_instances (`sets`) and aimeat_package_instance_set (`set_id`, `clear_examples`,
 *   `remove`, `dry_run`). The services are services/install/set-view.ts and set-remove.ts.
 *
 *   Designed use: the dry run makes nothing; the install makes the place with its example rows and
 *   says what to do next; installing the same set again continues it and makes no second place; the
 *   removal takes the place whole while it holds only examples; after a person writes a row of their
 *   own, clearing the examples and removing the install keep that row and its place.
 *   Refusals: an agent without packages:write cannot install or remove; an agent with packages:write
 *   but without organism:write and memory:purge cannot remove an install that deletes data, and
 *   nothing is removed; another owner neither sees nor removes the install (404); an unknown set id
 *   is 404; set_id with neither clear_examples nor remove is INVALID_INPUT.
 *   Languages: the place, its workspace, readme and example rows are in the language of the owner's
 *   account, whoever installs (the owner, their agent over MCP, the operator's install set); a second
 *   install after a language change makes nothing twice and still knows the examples.
 * @version-history
 *   v1.4.0 — 2026-12-23 — 18 to 22: the bundle's texts in the language of the owner's account.
 *   v1.3.0 — 2026-12-20 — 17: a package that makes no place reads "makes no shared place", and a place
 *     the person deleted reads "gone", on REST and MCP.
 *   v1.2.0 — 2026-12-15 — 16: a package with no example rows reads `fill: none` with a next step that
 *     says nothing is written yet and names the fill skill, on REST and MCP (ninth walk, 15.12).
 *   v1.1.0 — 2026-12-07 — 15: a package whose place key another package of the owner already made is
 *     planned with `joins` naming that place, and installs into it; a key of its own plans a new place.
 *   v1.0.1 — 2026-12-06 — The list is read from GET /v1/instances `sets`; GET /v1/set-installs is gone,
 *     and a test asserts it answers 404.
 *   v1.0.0 — 2026-12-06 — Initial (NextGen 2026-12 #11, wish-toimialapaketit-kampaamo-remonttifirma-tilitoimisto).
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-package-workspace-component
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpSession } from './helpers/mcp-session.js';
import { sameJson } from './helpers/same-json.js';

type Body = Record<string, any>;

const GROUP = 'business-starter::system';
const stamp = Date.now().toString(36).slice(-6);
const authed = (token: string) => ({ Authorization: `Bearer ${token}` });
const get = (path: string, token: string) => json(path, { headers: authed(token) });
const post = (path: string, token: string, body: unknown = {}) => json(path, { method: 'POST', headers: authed(token), body: JSON.stringify(body) });
const del = (path: string, token: string) => json(path, { method: 'DELETE', headers: authed(token) });
const install = (token: string, body: Body = {}) => post(`/v1/packages/${encodeURIComponent(GROUP)}/install`, token, body);
const show = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body).slice(0, 400)}`;

let alice = { name: '', token: '' };
let aliceGhii = '';
let bob = { name: '', token: '' };
let readAgent: McpSession;
let writeAgent: McpSession;
let writeAgentToken = '';

/** The caller's set installs of business-starter. */
async function mySets(token: string): Promise<Body[]> {
  const r = await get('/v1/instances', token);
  assert(r.status === 200, `instances ${show(r)}`);
  return ((r.body.data.sets ?? []) as Body[]).filter(s => s.group_id === GROUP);
}
const organismExists = async (id: string, token: string): Promise<boolean> => (await get(`/v1/organisms/${id}`, token)).status === 200;
const rowsOf = async (orgId: string, ws: string, space: string, token: string): Promise<Body[]> => {
  const r = await get(`/v1/organisms/${orgId}/workspace/rows/${space}?ws=${ws}`, token);
  assert(r.status === 200, `rows ${space}: ${show(r)}`);
  return r.body.data.rows as Body[];
};

console.log('\n=== AIMEAT place package sets E2E ===\n');

await test('Setup: alice, bob, an agent of alice that reads packages and one that installs them', async () => {
  const a = await registerOwner(BASE, `psalice${stamp}`); alice = { name: a.name, token: a.token }; aliceGhii = a.ghii;
  const b = await registerOwner(BASE, `psbob${stamp}`); bob = { name: b.name, token: b.token };
  readAgent = await openSession(BASE, (await makeAgent(BASE, alice, ['packages:read'])).token, 'sets-reader');
  const w = await makeAgent(BASE, alice, ['packages:read', 'packages:write']);
  writeAgentToken = w.token;
  writeAgent = await openSession(BASE, w.token, 'sets-writer');
});

await test('1. the seeded package is published and says it makes a place', async () => {
  const r = await get(`/v1/packages/${encodeURIComponent(GROUP)}`, alice.token);
  assert(r.status === 200, `package ${show(r)}`);
  const tab = await get('/v1/packages/tab', alice.token);
  assert(tab.status === 200, `tab ${show(tab)}`);
  const all = [...(tab.body.data.packages?.packages ?? []), ...(tab.body.data.available?.packages ?? [])] as Body[];
  const pkg = all.find(p => p.packageGroupId === GROUP);
  assert(pkg && Array.isArray(pkg.places) && pkg.places.length > 0, `the tab names the places the package makes: ${JSON.stringify(pkg?.places)}`);
});

await test('2. the dry run answers the plan and makes nothing', async () => {
  const r = await install(alice.token, { dry_run: true });
  assert(r.status === 200 && r.body.data.set === true, `dry run ${show(r)}`);
  assert((await mySets(alice.token)).length === 0, 'a dry run made a set install');
});

await test('3. an agent without packages:write cannot install, over REST', async () => {
  const reader = await makeAgent(BASE, alice, ['packages:read']);
  const r = await install(reader.token);
  assert(r.status === 403, `install by a reader ${show(r)}`);
  assert((await mySets(alice.token)).length === 0, 'the refused install made a set install');
});

let setId = '';
let placeId = '';
let wsId = '';
await test('4. the install makes the place with its example rows and says what to do next', async () => {
  const r = await install(alice.token);
  assert(r.status === 201 && r.body.data.set === true, `install ${show(r)}`);
  const d = r.body.data;
  assert(d.continued === false && typeof d.set_id === 'string' && d.set_id.length > 0, `set_id ${d.set_id} continued ${d.continued}`);
  assert(d.fill === 'examples' && typeof d.next_step === 'string' && d.next_step.length > 0, `fill ${d.fill} next ${d.next_step}`);
  const place = d.places?.[0];
  assert(place?.name === 'My business' && place.workspaces?.[0]?.name === 'Business basics', `places ${JSON.stringify(d.places).slice(0, 300)}`);
  setId = d.set_id; placeId = place.id; wsId = place.workspaces[0].id;
  assert(place.workspaces[0].examples_left === 8 && place.workspaces[0].own_rows === 0, `examples ${JSON.stringify(place.workspaces[0]).slice(0, 300)}`);
  assert(await organismExists(placeId, alice.token), 'the place does not exist');
  const services = await rowsOf(placeId, wsId, 'service', alice.token);
  assert(services.length === 4 && services.some(s => s.body?.name === 'Basic service'), `service rows ${JSON.stringify(services).slice(0, 300)}`);
});

await test('5. installing the same set again continues it: same set, same place, no second copy', async () => {
  const r = await install(alice.token);
  assert(r.status === 201 && r.body.data.continued === true, `second install ${show(r)}`);
  assert(r.body.data.set_id === setId && r.body.data.places?.[0]?.id === placeId, `second install made another: ${r.body.data.set_id} ${r.body.data.places?.[0]?.id}`);
  const sets = await mySets(alice.token);
  assert(sets.length === 1, `set installs after two installs: ${sets.length}`);
  assert((await rowsOf(placeId, wsId, 'service', alice.token)).length === 4, 'the second install wrote the example rows twice');
  const orgs = await get(`/v1/organisms?member=${encodeURIComponent(aliceGhii)}&per_page=100`, alice.token);
  assert(orgs.status === 200, `organisms ${show(orgs)}`);
  const named = JSON.stringify(orgs.body).split('"My business"').length - 1;
  assert(named === 1, `places named "My business" among alice's: ${named}`);
});

await test('6. the agent reads the set install over MCP, with its place and its state', async () => {
  const t = await callTool(readAgent, 'aimeat_package_instances', {});
  assert(!t.isError, `instances ${t.text.slice(0, 300)}`);
  const s = (t.data.sets as Body[] | undefined)?.find(x => x.set_id === setId);
  assert(s && s.fill === 'examples' && s.places?.[0]?.id === placeId && typeof s.removal?.summary === 'string', `sets ${t.text.slice(0, 400)}`);
});

await test('7. another owner neither sees nor removes nor clears the install (404)', async () => {
  assert((await mySets(bob.token)).length === 0, 'bob sees a set install');
  expectRefusal(await del(`/v1/set-installs/${encodeURIComponent(setId)}`, bob.token), 404, 'NOT_FOUND');
  expectRefusal(await post(`/v1/set-installs/${encodeURIComponent(setId)}/clear-examples`, bob.token), 404, 'NOT_FOUND');
  assert(await organismExists(placeId, alice.token), 'bob removed alice\'s place');
});

await test('8. wrong input: an unknown set id is 404, set_id with no act is INVALID_INPUT', async () => {
  expectRefusal(await del('/v1/set-installs/no-such-set', alice.token), 404, 'NOT_FOUND');
  // The list has one route, GET /v1/instances `sets`; the second one is gone.
  assert((await get('/v1/set-installs', alice.token)).status === 404, 'GET /v1/set-installs still answers');
  const t = await callTool(writeAgent, 'aimeat_package_instance_set', { set_id: setId });
  assert(t.isError && t.text.startsWith('INVALID_INPUT'), `set_id alone ${t.text.slice(0, 200)}`);
});

await test('9. an agent without packages:write cannot remove; one with it but without the delete words is refused and nothing goes', async () => {
  const reader = await makeAgent(BASE, alice, ['packages:read']);
  const r = await del(`/v1/set-installs/${encodeURIComponent(setId)}`, reader.token);
  assert(r.status === 403, `remove by a reader ${show(r)}`);
  const plan = await callTool(writeAgent, 'aimeat_package_instance_set', { set_id: setId, remove: true, dry_run: true });
  assert(!plan.isError && plan.data.dry_run === true && plan.data.removal?.places?.some((p: Body) => p.id === placeId), `dry run ${plan.text.slice(0, 400)}`);
  const t = await callTool(writeAgent, 'aimeat_package_instance_set', { set_id: setId, remove: true });
  assert(t.isError && t.text.startsWith('SCOPE_DENIED') && /organism:write/.test(t.text) && /memory:purge/.test(t.text), `remove ${t.text.slice(0, 300)}`);
  const rest = await del(`/v1/set-installs/${encodeURIComponent(setId)}`, writeAgentToken);
  expectRefusal(rest, 403, 'SCOPE_DENIED');
  assert(await organismExists(placeId, alice.token) && (await mySets(alice.token)).length === 1, 'a refused removal removed something');
});

await test('10. the owner removes the install: the place goes whole while it holds only examples', async () => {
  const r = await del(`/v1/set-installs/${encodeURIComponent(setId)}`, alice.token);
  assert(r.status === 200 && r.body.data.dry_run === false, `remove ${show(r)}`);
  assert(r.body.data.removed?.places === 1, `removed ${JSON.stringify(r.body.data.removed)}`);
  assert(!(await organismExists(placeId, alice.token)), 'the place is still there');
  assert((await mySets(alice.token)).length === 0, 'the install record is still there');
});

let ownRowId = '';
await test('11. a new install after the removal makes a new place; a row of the person\'s own is counted', async () => {
  const r = await install(alice.token);
  assert(r.status === 201 && r.body.data.continued === false, `install after removal ${show(r)}`);
  setId = r.body.data.set_id; placeId = r.body.data.places[0].id; wsId = r.body.data.places[0].workspaces[0].id;
  const add = await post(`/v1/organisms/${placeId}/workspace/rows/customer?ws=${wsId}`, alice.token, { body: { name: 'Dave Own', contact: 'dave@example.test' } });
  assert(add.status === 200 || add.status === 201, `own row ${show(add)}`);
  const own = (await rowsOf(placeId, wsId, 'customer', alice.token)).find(x => x.body?.name === 'Dave Own');
  assert(own, 'the own row is not there');
  ownRowId = own.rowId;
  const s = (await mySets(alice.token)).find(x => x.set_id === setId)!;
  assert(s.fill === 'partly' && s.own_rows === 1 && s.examples_left === 8, `state ${JSON.stringify({ fill: s.fill, own: s.own_rows, left: s.examples_left })}`);
});

await test('12. clearing the examples over MCP takes only the examples; the own row stays', async () => {
  const t = await callTool(writeAgent, 'aimeat_package_instance_set', { set_id: setId, clear_examples: true });
  assert(!t.isError && t.data.removed === 8 && t.data.examples_left === 0 && t.data.fill === 'filled', `clear ${t.text.slice(0, 300)}`);
  const customers = await rowsOf(placeId, wsId, 'customer', alice.token);
  assert(customers.length === 1 && customers[0]!.rowId === ownRowId, `customers after clearing: ${JSON.stringify(customers).slice(0, 300)}`);
});

await test('13. removing the install keeps the place that holds the person\'s own row, and says so', async () => {
  const dry = await json(`/v1/set-installs/${encodeURIComponent(setId)}?dry_run=true`, { method: 'DELETE', headers: authed(alice.token) });
  assert(dry.status === 200 && dry.body.data.dry_run === true, `dry ${show(dry)}`);
  assert(dry.body.data.removal.places.length === 0 && dry.body.data.removal.kept.some((k: Body) => k.why === 'own_content'), `plan ${JSON.stringify(dry.body.data.removal).slice(0, 400)}`);
  const r = await del(`/v1/set-installs/${encodeURIComponent(setId)}`, alice.token);
  assert(r.status === 200 && r.body.data.removed?.places === 0, `remove ${show(r)}`);
  assert(await organismExists(placeId, alice.token), 'the place with an own row was removed');
  assert((await rowsOf(placeId, wsId, 'customer', alice.token)).some(x => x.rowId === ownRowId), 'the own row was removed');
  assert((await mySets(alice.token)).length === 0, 'the install record is still there');
});

await test('14. a second install under its own name is a separate place (the count in 5 sees places), and it removes cleanly', async () => {
  const first = await install(alice.token);
  assert(first.status === 201, `install ${show(first)}`);
  const second = await install(alice.token, { new_install_name: 'Second shop' });
  assert(second.status === 201 && second.body.data.continued === false && second.body.data.places[0].id !== first.body.data.places[0].id, `second named install ${show(second)}`);
  const orgs = await get(`/v1/organisms?member=${encodeURIComponent(aliceGhii)}&per_page=100`, alice.token);
  const named = JSON.stringify(orgs.body).split('"My business"').length - 1;
  assert(named >= 2, `two installs, places named "My business": ${named}`);
  for (const d of [first.body.data, second.body.data]) {
    const r = await del(`/v1/set-installs/${encodeURIComponent(d.set_id)}`, alice.token);
    assert(r.status === 200 && r.body.data.removed?.places === 1, `remove ${d.set_id}: ${show(r)}`);
  }
});

await test('15. a package whose place key another package already made: the dry run names that place under `joins`, and the install adds its workspace there', async () => {
  const starter = await install(alice.token);
  assert(starter.status === 201, `starter install ${show(starter)}`);
  const starterPlace = starter.body.data.places[0];
  // A package of alice's own whose bundle names the place key "business", as business-starter does,
  // and one whose key is its own.
  const bundleWith = (key: string, wsKey: string) => JSON.stringify({
    spec: 'aimeat.install-bundle/1', name: `Joiner ${key}`, packages: [], agents: [],
    organisms: [{ key, name: 'My salon', workspaces: [{ key: wsKey, name: 'Salon', manifest: { manifestVersion: '1.0', id: '', name: 'Salon', kind: 'project', status: 'active', objectTypes: [{ name: 'page', namespace: 'shared.pages', mode: 'document', backing: 'memory', writeRole: 'member' }] } }] }],
  });
  const publish = (name: string, key: string) => post('/v1/packages', alice.token, {
    name, description: 'A place package for the join test', category: 'business', visibility: 'private',
    components: [{ id: 'install-bundle', type: 'memory', label: 'What the install makes', content: bundleWith(key, `${name}-ws`), dependencies: [] }],
  });
  const joinName = `joiner${stamp}`;
  const ownName = `ownkey${stamp}`;
  for (const [n, k] of [[joinName, 'business'], [ownName, `own-${stamp}`]] as const) {
    const p = await publish(n, k);
    assert(p.status === 201, `publish ${n} ${show(p)}`);
  }
  const plan = (name: string) => post(`/v1/packages/${encodeURIComponent(`${name}::${alice.name}`)}/install`, alice.token, { dry_run: true });
  const joining = await plan(joinName);
  const jp = joining.body.data?.plan?.places?.[0] ?? joining.body.data?.places?.[0];
  assert(joining.status === 200 && jp?.joins?.id === starterPlace.id && jp.joins.name === 'My business' && jp.name === 'My business', `the plan names the place it joins: ${show(joining)}`);
  const own = await plan(ownName);
  const op = own.body.data?.plan?.places?.[0] ?? own.body.data?.places?.[0];
  assert(own.status === 200 && op && !op.joins && op.name === 'My salon', `a key of its own makes a new place: ${show(own)}`);
  const done = await post(`/v1/packages/${encodeURIComponent(`${joinName}::${alice.name}`)}/install`, alice.token, {});
  assert(done.status === 201 && done.body.data.places?.[0]?.id === starterPlace.id, `the install joined the place the plan named: ${show(done)}`);
  for (const d of [done.body.data, starter.body.data]) {
    const r = await del(`/v1/set-installs/${encodeURIComponent(d.set_id)}`, alice.token);
    assert(r.status === 200, `remove ${d.set_id}: ${show(r)}`);
  }
});

await test('16. a package with no example rows: right after the install nothing is written, and the next step says so on REST and MCP', async () => {
  const name = `noexamples${stamp}`;
  const bundle = JSON.stringify({
    spec: 'aimeat.install-bundle/1', name: 'No examples', packages: [], agents: [],
    organisms: [{ key: `bare-${stamp}`, name: 'Bare place', workspaces: [{ key: 'notes', name: 'Notes', manifest: { manifestVersion: '1.0', id: '', name: 'Notes', kind: 'project', status: 'active', objectTypes: [{ name: 'page', namespace: 'shared.pages', mode: 'document', backing: 'memory', writeRole: 'member' }] } }] }],
  });
  const p = await post('/v1/packages', alice.token, {
    name, description: 'A place package with no example rows', category: 'business', visibility: 'private',
    components: [{ id: 'install-bundle', type: 'memory', label: 'What the install makes', content: bundle, dependencies: [] }],
  });
  assert(p.status === 201, `publish ${show(p)}`);
  const group = `${name}::${alice.name}`;
  const r = await post(`/v1/packages/${encodeURIComponent(group)}/install`, alice.token, {});
  assert(r.status === 201 && r.body.data.set === true, `install ${show(r)}`);
  // Read back as the person's AI reads it: the list on REST, and the agent's tool over MCP.
  const s = ((await get('/v1/instances', alice.token)).body.data.sets as Body[]).find(x => x.set_id === r.body.data.set_id)!;
  const fresh = (x: Body | undefined) => x?.fill === 'none' && x.example_rows === 0 && x.own_rows === 0 && x.own_records === 0
    && /^Nothing is written yet in "Bare place"/.test(x.next_step) && x.next_step.includes('aimeat-package-fill') && !/holds your owner's own details/.test(x.next_step);
  assert(fresh(s), `REST state ${JSON.stringify({ fill: s?.fill, next: s?.next_step })}`);
  const t = await callTool(readAgent, 'aimeat_package_instances', {});
  const m = (t.data.sets as Body[] | undefined)?.find(x => x.set_id === r.body.data.set_id);
  assert(!t.isError && fresh(m), `MCP state ${JSON.stringify({ fill: m?.fill, next: m?.next_step })}`);
  const gone = await del(`/v1/set-installs/${encodeURIComponent(r.body.data.set_id)}`, alice.token);
  assert(gone.status === 200 && gone.body.data.removed?.places === 1, `remove ${show(gone)}`);
});

await test('17. a package that makes no place reads "makes no shared place", never "gone"; a place deleted by hand reads "gone", on REST and MCP', async () => {
  const name = `noplace${stamp}`;
  const p = await post('/v1/packages', alice.token, {
    name, description: 'A package whose install makes no place', category: 'business', visibility: 'private',
    components: [{ id: 'install-bundle', type: 'memory', label: 'What the install makes', content: JSON.stringify({ spec: 'aimeat.install-bundle/1', name: 'No place', packages: [], agents: [], organisms: [] }), dependencies: [] }],
  });
  assert(p.status === 201, `publish ${show(p)}`);
  const r = await post(`/v1/packages/${encodeURIComponent(`${name}::${alice.name}`)}/install`, alice.token, {});
  assert(r.status === 201 && r.body.data.set === true, `install ${show(r)}`);
  const noPlace = (x: Body | undefined) => Array.isArray(x?.places) && x!.places.length === 0
    && /^This package makes no shared place or workspace/.test(x!.next_step) && !/gone/.test(x!.next_step);
  const s = ((await get('/v1/instances', alice.token)).body.data.sets as Body[]).find(x => x.set_id === r.body.data.set_id);
  assert(noPlace(s), `REST state ${JSON.stringify({ places: s?.places, next: s?.next_step })}`);
  const t = await callTool(readAgent, 'aimeat_package_instances', {});
  const m = (t.data.sets as Body[] | undefined)?.find(x => x.set_id === r.body.data.set_id);
  assert(!t.isError && noPlace(m), `MCP state ${JSON.stringify({ places: m?.places, next: m?.next_step })}`);
  const removed = await del(`/v1/set-installs/${encodeURIComponent(r.body.data.set_id)}`, alice.token);
  assert(removed.status === 200, `remove ${show(removed)}`);

  // The other case: the install made a place, and the person deleted it on the Shared places page.
  const bare = await post(`/v1/packages/${encodeURIComponent(`noexamples${stamp}::${alice.name}`)}/install`, alice.token, {});
  assert(bare.status === 201 && bare.body.data.places?.[0]?.id, `install ${show(bare)}`);
  const dropped = await del(`/v1/organisms/${bare.body.data.places[0].id}`, alice.token);
  assert(dropped.status === 200 || dropped.status === 204, `delete place ${show(dropped)}`);
  const after = ((await get('/v1/instances', alice.token)).body.data.sets as Body[]).find(x => x.set_id === bare.body.data.set_id);
  assert(after?.places?.length === 1 && after.places[0].exists === false && /^The places this install made are gone/.test(after.next_step), `REST state ${JSON.stringify({ places: after?.places, next: after?.next_step })}`);
  const t2 = await callTool(readAgent, 'aimeat_package_instances', {});
  const m2 = (t2.data.sets as Body[] | undefined)?.find(x => x.set_id === bare.body.data.set_id);
  assert(!t2.isError && /^The places this install made are gone/.test(String(m2?.next_step)), `MCP state ${JSON.stringify({ next: m2?.next_step })}`);
  const cleared = await del(`/v1/set-installs/${encodeURIComponent(bare.body.data.set_id)}`, alice.token);
  assert(cleared.status === 200, `remove ${show(cleared)}`);
});

// ── Languages ────────────────────────────────────────────────────────────────────────────────────

/** What an install of business-starter made, as its owner reads it back. */
async function madeFor(owner: { token: string }, place: Body): Promise<Body> {
  const org = await get(`/v1/organisms/${place.id}`, owner.token);
  assert(org.status === 200, `organism ${show(org)}`);
  const ws = place.workspaces[0];
  const read = await get(`/v1/organisms/${place.id}/workspace?ws=${ws.id}`, owner.token);
  assert(read.status === 200, `workspace ${show(read)}`);
  const bodies = async (space: string) => Object.fromEntries((await rowsOf(place.id, ws.id, space, owner.token)).map(r => [r.rowId, r.body]));
  const o = org.body.data.organism ?? org.body.data;
  return {
    place: o.name, description: o.description, workspace: ws.name,
    manifestName: read.body.data.manifest?.name, summary: read.body.data.manifest?.summary, readme: String(read.body.data.readme ?? ''),
    business: await bodies('business'), service: await bodies('service'), customer: await bodies('customer'),
  };
}
/** Everything of `m` that no language changes: row ids, field names, numbers and ways to reach somebody. */
const fixedParts = (m: Body) => Object.fromEntries(['business', 'service', 'customer'].map(space => [space,
  Object.fromEntries(Object.entries(m[space] as Body).map(([id, b]) => [id, Object.fromEntries(Object.entries(b as Body).sort().map(([k, v]) => [k, typeof v === 'number' || ['email', 'phone', 'contact'].includes(k) ? v : '']))]).sort())]));
const setLanguage = async (o: { token: string }, locale: string) => {
  const r = await json('/v1/ghii', { method: 'PUT', headers: authed(o.token), body: JSON.stringify({ locale }) });
  assert(r.status === 200, `language ${show(r)}`);
};

let finn: RegisteredOwner;
let finnInstall: Body;
let english: Body;
await test('18. an owner with English, and one with no language, get the English place they always got', async () => {
  const en = await registerOwner(BASE, `psen${stamp}`, { body: { locale: 'en' } });
  const none = await registerOwner(BASE, `psnone${stamp}`);
  for (const o of [en, none]) {
    const r = await install(o.token);
    assert(r.status === 201, `install ${show(r)}`);
    const m = await madeFor(o, r.body.data.places[0]);
    assert(m.place === 'My business' && m.workspace === 'Business basics' && m.manifestName === 'Business basics', `names ${JSON.stringify(m).slice(0, 300)}`);
    assert(m.description === 'A place of your own for the basics of your business. Only you read it until you invite somebody.', `description ${m.description}`);
    assert(m.readme.startsWith('# Business basics\n\nThe basics of one business in one place:') && m.readme.endsWith('Ask your AI to replace them with your own details.'), `readme ${m.readme}`);
    assert(m.service['basic-service'].name === 'Basic service' && m.service['basic-service'].price_eur === 49 && m.customer.alice.notes === 'City bike. Comes in every spring.', `rows ${JSON.stringify(m.service)}`);
    english = m;
  }
});

await test('19. a Finnish owner sees the Finnish names before the install, and gets the place, workspace, readme and rows in Finnish', async () => {
  finn = await registerOwner(BASE, `psfi${stamp}`, { body: { locale: 'fi', email: `psfi${stamp}@example.test` } });
  const sheet = (await get(`/v1/packages/${encodeURIComponent(GROUP)}`, finn.token)).body.data.sheet;
  assert(sheet.places[0].name === 'Oma yritykseni' && sheet.places[0].workspaces[0].name === 'Yrityksen perustiedot', `sheet ${JSON.stringify(sheet.places).slice(0, 300)}`);
  const tab = (await get('/v1/packages/tab', finn.token)).body.data;
  const offered = [...(tab.packages?.packages ?? []), ...(tab.available?.packages ?? [])].find((p: Body) => p.packageGroupId === GROUP);
  assert(offered?.places?.[0]?.name === 'Oma yritykseni', `tab ${JSON.stringify(offered?.places).slice(0, 300)}`);
  const plan = await install(finn.token, { dry_run: true });
  assert(plan.status === 200 && plan.body.data.places?.[0]?.name === 'Oma yritykseni' && plan.body.data.problems.length === 0, `plan ${show(plan)}`);
  const r = await install(finn.token);
  assert(r.status === 201, `install ${show(r)}`);
  finnInstall = r.body.data;
  const m = await madeFor(finn, finnInstall.places[0]);
  assert(m.place === 'Oma yritykseni' && m.workspace === 'Yrityksen perustiedot' && m.manifestName === 'Yrityksen perustiedot', `names ${JSON.stringify(m).slice(0, 300)}`);
  assert(/^Oma paikkasi/.test(m.description) && /^Kuka olet/.test(m.summary) && m.readme.startsWith('# Yrityksen perustiedot\n'), `texts ${JSON.stringify([m.description, m.summary, m.readme])}`);
  assert(m.service['basic-service'].name === 'Perushuolto' && m.customer.bob.notes === 'Pyysi tarjouksen täyshuollosta.' && m.business.business.name === 'Esimerkkipaja', `rows ${JSON.stringify(m.service)}`);
  assert(sameJson(fixedParts(m), fixedParts(english)), `ids, fields and numbers changed: ${JSON.stringify(fixedParts(m))}`);
});

await test('20. a Spanish owner whose agent installs it over MCP gets it in Spanish', async () => {
  const es = await registerOwner(BASE, `pses${stamp}`, { body: { locale: 'es' } });
  const agent = await openSession(BASE, (await makeAgent(BASE, { name: es.name, token: es.token }, ['packages:read', 'packages:write', 'organism:write'])).token, 'sets-es');
  const seen = await callTool(agent, 'aimeat_package_get', { group_id: GROUP });
  assert(!seen.isError && seen.data.sheet?.places?.[0]?.name === 'Mi negocio', `get ${seen.text.slice(0, 300)}`);
  const t = await callTool(agent, 'aimeat_package_install', { group_id: GROUP });
  assert(!t.isError, `install ${t.text.slice(0, 400)}`);
  const place = (await mySets(es.token))[0]!.places[0];
  const m = await madeFor(es, place);
  assert(m.place === 'Mi negocio' && m.workspace === 'Lo básico del negocio' && /^Quién eres/.test(m.summary) && m.readme.startsWith('# Lo básico del negocio\n'), `names ${JSON.stringify(m).slice(0, 400)}`);
  assert(m.service['basic-service'].name === 'Servicio básico' && m.customer.alice.name === 'Alice Ejemplo', `rows ${JSON.stringify(m.service)}`);
  assert(sameJson(fixedParts(m), fixedParts(english)), `ids, fields and numbers changed: ${JSON.stringify(fixedParts(m))}`);
});

await test('21. a second install after a language change makes nothing twice, changes nothing, and still knows the examples', async () => {
  const before = await madeFor(finn, finnInstall.places[0]);
  await setLanguage(finn, 'es');
  const plan = await install(finn.token, { dry_run: true });
  const planned = plan.body.data.places?.[0];
  assert(planned?.exists === true, `the plan knows the place: ${show(plan)}`);
  assert(planned.name === 'Oma yritykseni' && planned.workspaces?.[0]?.name === 'Yrityksen perustiedot' && /^Oma paikkasi/.test(planned.description), `the plan names the place as it is: ${JSON.stringify(planned).slice(0, 300)}`);
  const r = await install(finn.token);
  assert(r.status === 201 && r.body.data.continued === true && r.body.data.set_id === finnInstall.set_id && r.body.data.places[0].id === finnInstall.places[0].id, `second install ${show(r)}`);
  const ws = r.body.data.places[0].workspaces[0];
  assert(r.body.data.places[0].workspaces.length === 1 && ws.id === finnInstall.places[0].workspaces[0].id && ws.examples_left === 8 && ws.own_rows === 0, `workspace ${JSON.stringify(ws).slice(0, 300)}`);
  assert(sameJson(await madeFor(finn, r.body.data.places[0]), before), 'the second install changed what the first one made');
  const orgs = await get(`/v1/organisms?member=${encodeURIComponent(finn.ghii)}&per_page=100`, finn.token);
  const names = ((orgs.body.data.organisms ?? orgs.body.data) as Body[]).map(o => o.name);
  assert(names.filter(n => ['My business', 'Oma yritykseni', 'Mi negocio'].includes(n)).length === 1, `places ${JSON.stringify(names)}`);
  // The examples are known by what was written, so the removal takes the place whole.
  const gone = await del(`/v1/set-installs/${encodeURIComponent(finnInstall.set_id)}`, finn.token);
  assert(gone.status === 200 && gone.body.data.removed?.places === 1, `remove ${show(gone)}`);
});

await test('22. the operator\'s install set writes in the language of the owner it installs for; a bundle that names a row it does not have is refused', async () => {
  const operator = await setupOperator(BASE, process.env.AIMEAT_ADMIN_PASSWORD ?? '', `psop${stamp}`);
  await setLanguage(operator, 'es');
  await setLanguage(finn, 'fi');
  const r = await post('/v1/install-sets/apply', operator.token, {
    install_set: { spec: 'aimeat.install-set/1', bundle: { group_id: GROUP }, owner: { name: finn.name, email: `psfi${stamp}@example.test`, welcome: false } },
  });
  assert(r.status === 201, `apply ${show(r)}`);
  const place = (await mySets(finn.token))[0]!.places[0];
  const m = await madeFor(finn, place);
  assert(m.place === 'Oma yritykseni' && m.service['full-service'].name === 'Täyshuolto', `operator install ${JSON.stringify(m).slice(0, 300)}`);

  const bad = await post('/v1/packages', alice.token, {
    name: `badtexts${stamp}`, description: 'Texts for a row that is not there', category: 'business', visibility: 'private',
    components: [{ id: 'install-bundle', type: 'memory', label: 'What the install makes', dependencies: [], content: JSON.stringify({
      spec: 'aimeat.install-bundle/1', name: 'Bad texts', packages: [], agents: [], organisms: [{ key: 'shed', name: 'Shed', workspaces: [] }],
      texts: { fi: { organisms: { barn: { name: 'Lato' } } } },
    }) }],
  });
  assert(bad.status === 400 && /texts\.fi\.organisms has \\?"barn\\?"/.test(JSON.stringify(bad.body.error).replaceAll('\\\\', '\\')), `bad texts ${show(bad)}`);
});

await test('Cleanup: alice deletes the place she kept', async () => {
  const r = await del(`/v1/organisms/${placeId}`, alice.token);
  assert(r.status === 200 || r.status === 204, `delete place ${show(r)}`);
});

finish();

/**
 * @file e2e-package-dependencies.ts
 * @description A package names another package in `expects.packages`, and its install uses that
 *   package's extension copy instead of making one of its own
 *   (src/services/packages/install/package-dependencies.ts; wish-a-package-install-reuses-an-
 *   extension-the-same-author-s-earl).
 *
 *   WHY THIS SUITE. Every install registers its parts under names of its own, so several packages of
 *   one product that each carried the same extension each got a copy, and the product's state split
 *   across them. The author now puts the shared extension in a package of its own and the other
 *   packages name it. This suite proves the designed use and the edges around it on real content:
 *   - a dry run says the core package would be installed first, and installs nothing;
 *   - the first app package installs the core once, and its app calls the core's extension copy;
 *   - a second app package uses the same copy and installs nothing more;
 *   - with more than one core copy an install asks which one, by the install names, and installs
 *     nothing; naming one uses it, and the install records it;
 *   - a core copy in use cannot be removed until the installs that use it are;
 *   - a copy the owner forked into their own version is never used;
 *   - an older install that carried its own copy moves onto a core copy at its next update (the only
 *     one, or the one named when there are more), and its own copy stays installed;
 *   - each install of a set has its own core copy: a second install of the set under a name gets its
 *     own apps and core, installing the set again without a name makes nothing, and a package of the
 *     set installed on its own asks which core by the set installs' names;
 *   - refusals: a package that needs itself, a package naming one this node does not have, and
 *     another owner whose install would need a core package they may not see: nothing is installed;
 *     another owner cannot remove the core install (403).
 * @structure
 *   - Setup: owner alice publishes a core package (one extension) and two app packages naming it
 *   - Phase 1: dry run, first install, second install
 *   - Phase 2: more than one core copy: the install asks; a named copy; removal; a forked copy
 *   - Phase 3: an older install moves onto a core copy at update, asked when there are several
 *   - Phase 4: refusals
 *   - Phase 5: each install of a set has its own core copy
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=package-dependencies
 * @version-history
 *   2026-12-26 — Another account's removal of the install answers 404, as for one that does not exist.
 *   2026-12-26 — Phase 5: a set install an agent asks for and the owner approves has its own core copy
 *     (coherence review of portion 73, C1).
 *   2026-12-15 — Rule 2b: the refused removal leaves the copy listed, the two removals read back gone,
 *     and the refused install of a set package adds no install.
 *   v1.1.0 — 2026-12-05 — Which copy: the set install's own, the named one or the only one; a choice is
 *     asked; a forked copy is not used (package-dependencies.ts v1.1.0). Phases 2, 3 and 5.
 *   v1.0.0 — 2026-12-05 — Initial.
 */

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { registerOwner } from './helpers/owner-login.js';
import { BASE, test, assert, json, expectRefusal, finish, expectHiddenFromOther } from './helpers/harness.js';

ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

const authed = (token: string) => ({ Authorization: `Bearer ${token}` });

const stamp = Date.now() % 1000000;
const ALICE = `depalice${stamp}`;
const BOB = `depbob${stamp}`;
const EXT = `depext${stamp}`;
const CORE = `depcore${stamp}`;
const APP_A = `depappa${stamp}`;
const APP_B = `depappb${stamp}`;
const OLD = `depold${stamp}`;
let aliceToken = '';
let bobToken = '';
let coreGroup = '';
let aGroup = '';
let bGroup = '';
let coreInstance = '';
let coreExt = '';

const EXT_MANIFEST = [
    'metadata:',
    `  name: ${EXT}`,
    '  version: 1.0.0',
    '  description: The product state every app of the product reads',
    '  author: e2e',
    'actions:',
    '  - id: ping',
    '    method: POST',
    '    path: /ping',
    '    script: ping',
].join('\n');
const extension = () => ({
    id: 'ext-core', type: 'extension', label: 'Core service', dependencies: [],
    content: JSON.stringify({ manifest: EXT_MANIFEST, scripts: { ping: 'export default async function(){ return { pong: true }; }' } }),
});
const app = (id: string) => ({
    id, type: 'app', label: id, dependencies: [],
    content: `<!DOCTYPE html><html><head><title>${id}</title></head><body><h1>${id}</h1>`
        + `<script>fetch('/v1/ext/${EXT}/ping', { method: 'POST' });</script></body></html>`,
});
const needs = (...groups: string[]) => JSON.stringify({ expects: { cortex: [], extensions: [], packs: [], packages: groups } });

async function publish(token: string, name: string, components: unknown[], manifest?: string, visibility = 'private'): Promise<string> {
    const r = await json('/v1/packages', {
        method: 'POST', headers: authed(token),
        body: JSON.stringify({ name, description: `${name}, a dependencies fixture`, category: 'utility', visibility, components, ...(manifest ? { manifest } : {}) }),
    });
    assert(r.status === 201, `publish ${name}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.data.packageGroupId as string;
}
const install = (token: string, groupId: string, extra: Record<string, unknown> = {}) => json(`/v1/packages/${encodeURIComponent(groupId)}/install`, {
    method: 'POST', headers: authed(token), body: JSON.stringify({ label: groupId.split('::')[0], ...extra }),
});
async function instancesOf(token: string, groupId: string): Promise<any[]> {
    const r = await json(`/v1/instances?packageGroupId=${encodeURIComponent(groupId)}&status=installed&limit=50`, { headers: authed(token) });
    assert(r.status === 200, `instances of ${groupId}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.data.instances as any[];
}
const registered = (instance: any, type: string): string => instance.installedComponents.find((c: any) => c.type === type)?.registeredAs;
async function appSource(token: string, owner: string, filename: string): Promise<string> {
    const res = await fetch(`${BASE}/v1/apps/${owner}/${encodeURIComponent(filename)}`, { headers: authed(token) });
    assert(res.status === 200, `read app ${filename}: ${res.status}`);
    return res.text();
}
/** The token of a new agent of `owner` with exactly `scopes`. */
async function agentToken(token: string, owner: string, name: string, scopes: string[]): Promise<string> {
    const reg = await json('/v1/agents', { method: 'POST', headers: authed(token), body: JSON.stringify({ name, owner, capabilities: ['memory'], scopes }) });
    assert(reg.status === 201, `agent ${name}: ${reg.status} ${JSON.stringify(reg.body.error)}`);
    const gaii = reg.body.data.agent.gaii as string;
    const timestamp = new Date().toISOString();
    const signature = Buffer.from(await ed.signAsync(new TextEncoder().encode(gaii + timestamp), Buffer.from(reg.body.data.private_key, 'base64'))).toString('base64');
    const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp, signature }) });
    assert(tok.status === 200, `agent token: ${tok.status}`);
    return tok.body.data.token as string;
}
const extensionExists = async (token: string, name: string) => (await json(`/v1/extensions/${encodeURIComponent(name)}`, { headers: authed(token) })).status === 200;

console.log('\n=== AIMEAT A package uses another package\'s extension copy E2E ===\n');

await test('Setup: alice publishes a core package with one extension and two app packages that name it', async () => {
    aliceToken = (await registerOwner(BASE, ALICE)).token;
    bobToken = (await registerOwner(BASE, BOB)).token;
    coreGroup = await publish(aliceToken, CORE, [extension()]);
    aGroup = await publish(aliceToken, APP_A, [app('app-a.html')], needs(coreGroup), 'public');
    bGroup = await publish(aliceToken, APP_B, [app('app-b.html')], needs(coreGroup));
    const read = await json(`/v1/packages/${encodeURIComponent(aGroup)}`, { headers: authed(aliceToken) });
    assert(read.status === 200, `read A: ${read.status}`);
});

console.log('\nPhase 1 — One copy for every package that names the core');

await test('A dry run says the core package would be installed first, and installs nothing', async () => {
    const dry = await install(aliceToken, aGroup, { dry_run: true });
    assert(dry.status === 200, `dry run: ${dry.status} ${JSON.stringify(dry.body)}`);
    const deps = dry.body.data.dependencies as any[];
    assert(Array.isArray(deps) && deps.length === 1 && deps[0].group_id === coreGroup && deps[0].installs === true && deps[0].instance_id === null,
        `dependencies: ${JSON.stringify(deps)}`);
    assert((await instancesOf(aliceToken, coreGroup)).length === 0, 'the dry run installed no core');
});

await test('The first app package installs the core once, and its app calls the core\'s extension copy', async () => {
    const r = await install(aliceToken, aGroup);
    assert(r.status === 201, `install A: ${r.status} ${JSON.stringify(r.body)}`);
    const deps = r.body.data.dependencies as any[];
    const cores = await instancesOf(aliceToken, coreGroup);
    assert(cores.length === 1, `one core install: ${cores.length}`);
    coreInstance = cores[0].id;
    coreExt = registered(cores[0], 'extension');
    assert(deps?.[0]?.instance_id === coreInstance && deps[0].installs === true, `dependencies: ${JSON.stringify(deps)}`);
    assert(!!coreExt && coreExt !== EXT, `the core extension has an install name: ${coreExt}`);
    assert(!r.body.data.installedComponents.some((c: any) => c.type === 'extension'), 'A registered no extension of its own');
    const html = await appSource(aliceToken, ALICE, registered(r.body.data, 'app'));
    assert(html.includes(`/v1/ext/${coreExt}/ping`) && !html.includes(`/v1/ext/${EXT}/ping`), 'A\'s app calls the core copy');
});

await test('A second app package uses the same copy and installs nothing more', async () => {
    const r = await install(aliceToken, bGroup);
    assert(r.status === 201, `install B: ${r.status} ${JSON.stringify(r.body)}`);
    const deps = r.body.data.dependencies as any[];
    assert(deps?.[0]?.instance_id === coreInstance && deps[0].installs === false, `dependencies: ${JSON.stringify(deps)}`);
    assert((await instancesOf(aliceToken, coreGroup)).length === 1, 'still one core install');
    const html = await appSource(aliceToken, ALICE, registered(r.body.data, 'app'));
    assert(html.includes(`/v1/ext/${coreExt}/ping`), 'B\'s app calls the same core copy');
});

console.log('\nPhase 2 — More than one core copy: the install asks; a forked copy is never used');

let secondCore = '';
let secondExt = '';
let bWithSecond = '';
await test('With a second core copy, an app install asks which one by the install names, and installs nothing', async () => {
    const again = await install(aliceToken, coreGroup, { label: 'Second company' });
    assert(again.status === 201, `core again: ${again.status} ${JSON.stringify(again.body)}`);
    secondCore = again.body.data.id;
    secondExt = registered(again.body.data, 'extension');
    assert(!!secondExt && secondExt !== coreExt, `a second copy with its own name: ${secondExt} vs ${coreExt}`);
    const before = (await instancesOf(aliceToken, bGroup)).length;
    const dry = await install(aliceToken, bGroup, { dry_run: true });
    const entry = dry.body.data?.dependencies?.[0];
    assert(dry.status === 200 && entry?.choices?.length === 2 && entry.refusal?.code === 'DEPENDENCY_CHOICE_NEEDED', `dry run lists the choices: ${JSON.stringify(dry.body.data?.dependencies)}`);
    const r = await install(aliceToken, bGroup);
    expectRefusal(r, 409, 'DEPENDENCY_CHOICE_NEEDED');
    const labels = (r.body.error?.details?.choices?.[0]?.instances ?? []).map((i: any) => i.label);
    assert(labels.includes('Second company') && labels.includes(`${CORE} instance`), `the choices by install name: ${JSON.stringify(r.body.error?.details)}`);
    assert((await instancesOf(aliceToken, bGroup)).length === before, 'nothing installed');
});

await test('An install that names a copy uses it, and its record keeps the choice', async () => {
    const r = await install(aliceToken, bGroup, { dependency_instances: { [coreGroup]: secondCore } });
    assert(r.status === 201, `install B with a choice: ${r.status} ${JSON.stringify(r.body)}`);
    bWithSecond = r.body.data.id;
    assert(r.body.data.dependencyInstances?.[coreGroup] === secondCore, `the record keeps it: ${JSON.stringify(r.body.data.dependencyInstances)}`);
    const html = await appSource(aliceToken, ALICE, registered(r.body.data, 'app'));
    assert(html.includes(`/v1/ext/${secondExt}/ping`) && !html.includes(`/v1/ext/${coreExt}/ping`), 'the app calls the named copy');
});

await test('A copy in use cannot be removed (409 PACKAGE_NEEDED, naming the installs); once they go, it can', async () => {
    const first = await json(`/v1/instances/${coreInstance}`, { method: 'DELETE', headers: authed(aliceToken), body: JSON.stringify({ removeComponents: true }) });
    expectRefusal(first, 409, 'PACKAGE_NEEDED');
    const named = (first.body.error?.details?.dependents ?? []).map((d: any) => d.package_group_id);
    assert(named.includes(aGroup) && named.includes(bGroup), `dependents named: ${JSON.stringify(first.body.error?.details)}`);
    assert(await extensionExists(aliceToken, coreExt), 'the core extension is still installed');
    const second = await json(`/v1/instances/${secondCore}`, { method: 'DELETE', headers: authed(aliceToken), body: JSON.stringify({ removeComponents: true }) });
    expectRefusal(second, 409, 'PACKAGE_NEEDED');
    assert((second.body.error?.details?.dependents ?? []).some((d: any) => d.id === bWithSecond), `the install using it: ${JSON.stringify(second.body.error?.details)}`);
    assert((await instancesOf(aliceToken, coreGroup)).some((i: any) => i.id === secondCore), 'the refused removal took the copy away');
    const dropB = await json(`/v1/instances/${bWithSecond}`, { method: 'DELETE', headers: authed(aliceToken), body: JSON.stringify({ removeComponents: true }) });
    assert(dropB.status === 200, `remove the B copy: ${dropB.status} ${JSON.stringify(dropB.body)}`);
    const dropCore = await json(`/v1/instances/${secondCore}`, { method: 'DELETE', headers: authed(aliceToken), body: JSON.stringify({ removeComponents: true }) });
    assert(dropCore.status === 200 && dropCore.body.data.removed === true, `then the copy: ${dropCore.status} ${JSON.stringify(dropCore.body)}`);
    const left = [...await instancesOf(aliceToken, coreGroup), ...await instancesOf(aliceToken, bGroup)].map((i: any) => i.id);
    assert(!left.includes(secondCore) && !left.includes(bWithSecond), `the removed installs are still listed: ${JSON.stringify(left)}`);
});

let forkedCore = '';
await test('A copy the owner forked is not used: with it and one other, the install uses the other without asking', async () => {
    const m = await install(aliceToken, coreGroup, { mode: 'managed', label: 'My own core' });
    assert(m.status === 201, `managed core: ${m.status} ${JSON.stringify(m.body)}`);
    forkedCore = m.body.data.id;
    const f = await json(`/v1/instances/${forkedCore}/fork`, { method: 'POST', headers: authed(aliceToken), body: '{}' });
    assert(f.status === 200 && !!f.body.data.forkedAt, `fork: ${f.status} ${JSON.stringify(f.body)}`);
    const r = await install(aliceToken, bGroup);
    assert(r.status === 201 && r.body.data.dependencies?.[0]?.instance_id === coreInstance, `the other copy: ${r.status} ${JSON.stringify(r.body.data?.dependencies ?? r.body)}`);
    const named = await install(aliceToken, bGroup, { dependency_instances: { [coreGroup]: forkedCore } });
    expectRefusal(named, 400, 'INVALID_INPUT');
});

console.log('\nPhase 3 — An older install moves onto a core copy at its next update');

let oldGroup = '';
let old2: any = null;
await test('With one core copy the update uses it and records it; the install\'s own copy stays', async () => {
    oldGroup = await publish(aliceToken, OLD, [extension(), app('app-old.html')]);
    const first = await install(aliceToken, oldGroup);
    assert(first.status === 201, `install old: ${first.status} ${JSON.stringify(first.body)}`);
    const second = await install(aliceToken, oldGroup, { label: 'Second company' });
    assert(second.status === 201, `install old again: ${second.status} ${JSON.stringify(second.body)}`);
    old2 = second.body.data;
    const ownExt = registered(first.body.data, 'extension');
    const appName = registered(first.body.data, 'app');
    assert((await appSource(aliceToken, ALICE, appName)).includes(`/v1/ext/${ownExt}/ping`), 'before: its own copy');
    // Versions are stamped to the second; a second apart keeps them ordered.
    await new Promise((r) => setTimeout(r, 1100));
    const v2 = await json(`/v1/packages/${encodeURIComponent(oldGroup)}/versions`, {
        method: 'POST', headers: authed(aliceToken),
        body: JSON.stringify({ changelog: 'uses the core package', status: 'published', components: [app('app-old.html')], manifest: needs(coreGroup) }),
    });
    assert(v2.status === 201, `v2: ${v2.status} ${JSON.stringify(v2.body)}`);
    const dry = await json(`/v1/instances/${first.body.data.id}/update`, { method: 'POST', headers: authed(aliceToken), body: JSON.stringify({ dry_run: true }) });
    assert(dry.status === 200 && dry.body.data.willUpdate.includes('app-old.html'), `the unchanged app is updated: ${JSON.stringify(dry.body.data)}`);
    assert(dry.body.data.dependencies?.[0]?.instance_id === coreInstance, `dry run names the only usable copy: ${JSON.stringify(dry.body.data.dependencies)}`);
    const up = await json(`/v1/instances/${first.body.data.id}/update`, { method: 'POST', headers: authed(aliceToken), body: '{}' });
    assert(up.status === 200 && up.body.data.applied?.migrated === true, `update: ${up.status} ${JSON.stringify(up.body)}`);
    assert(up.body.data.removed.some((c: any) => c.componentId === 'ext-core'), `its own extension is reported, not removed: ${JSON.stringify(up.body.data.removed)}`);
    const html = await appSource(aliceToken, ALICE, appName);
    assert(html.includes(`/v1/ext/${coreExt}/ping`) && !html.includes(`/v1/ext/${ownExt}/ping`), 'after: the core copy');
    assert(await extensionExists(aliceToken, ownExt), 'its own copy is still installed, with its data');
    const rec = await json(`/v1/instances/${first.body.data.id}`, { headers: authed(aliceToken) });
    assert(rec.body.data.dependencyInstances?.[coreGroup] === coreInstance, `the install records the copy: ${JSON.stringify(rec.body.data.dependencyInstances)}`);
});

// Every version was a row of the list, and the Packages page kept the last it read for a group, the
// oldest, so a copy on the newest version read as having a newer one (listPackages latestPerGroup).
await test('The list and the Packages page read name a package of two versions once, at the version an install takes', async () => {
    const latest = (await json(`/v1/packages/${encodeURIComponent(oldGroup)}`, { headers: authed(aliceToken) })).body.data?.version;
    const listed = await json(`/v1/packages?author=${ALICE}&status=published`, { headers: authed(aliceToken) });
    const rows = (listed.body.data?.packages ?? []).filter((p: any) => p.packageGroupId === oldGroup);
    assert(listed.status === 200 && rows.length === 1 && rows[0].version === latest, `one row at ${latest}, got ${JSON.stringify(rows.map((p: any) => p.version))}`);
    const tab = await json('/v1/packages/tab', { headers: authed(aliceToken) });
    const own = (tab.body.data?.packages?.packages ?? []).filter((p: any) => p.packageGroupId === oldGroup);
    assert(tab.status === 200 && own.length === 1 && own[0].version === latest, `the tab's own row at ${latest}, got ${JSON.stringify(own.map((p: any) => p.version))}`);
});

await test('With more than one core copy the update asks, and uses the copy named', async () => {
    const third = await install(aliceToken, coreGroup, { label: 'Second company' });
    assert(third.status === 201, `third core: ${third.status} ${JSON.stringify(third.body)}`);
    const thirdExt = registered(third.body.data, 'extension');
    const dry = await json(`/v1/instances/${old2.id}/update`, { method: 'POST', headers: authed(aliceToken), body: JSON.stringify({ dry_run: true }) });
    const choices = dry.body.data?.dependencies?.[0]?.choices ?? [];
    assert(dry.status === 200 && choices.length === 2 && !choices.some((c: any) => c.instance_id === forkedCore), `dry run lists the usable copies: ${JSON.stringify(dry.body.data?.dependencies)}`);
    const asked = await json(`/v1/instances/${old2.id}/update`, { method: 'POST', headers: authed(aliceToken), body: '{}' });
    expectRefusal(asked, 409, 'DEPENDENCY_CHOICE_NEEDED');
    const up = await json(`/v1/instances/${old2.id}/update`, { method: 'POST', headers: authed(aliceToken), body: JSON.stringify({ dependency_instances: { [coreGroup]: third.body.data.id } }) });
    assert(up.status === 200 && up.body.data.applied?.migrated === true, `update with a choice: ${up.status} ${JSON.stringify(up.body)}`);
    assert((await appSource(aliceToken, ALICE, registered(old2, 'app'))).includes(`/v1/ext/${thirdExt}/ping`), 'the app calls the named copy');
});

console.log('\nPhase 4 — Refusals install nothing');

await test('A package that needs itself is refused with 409 DEPENDENCY_CYCLE', async () => {
    const name = `depself${stamp}`;
    const group = await publish(aliceToken, name, [app('app-self.html')], needs(`${name}::${ALICE}`));
    const r = await install(aliceToken, group);
    expectRefusal(r, 409, 'DEPENDENCY_CYCLE');
    assert((await instancesOf(aliceToken, group)).length === 0, 'nothing installed');
});

await test('A package naming one this node does not have is refused with 409 DEPENDENCY_UNAVAILABLE', async () => {
    const group = await publish(aliceToken, `depmissing${stamp}`, [app('app-missing.html')], needs(`nosuch${stamp}::${ALICE}`));
    const dry = await install(aliceToken, group, { dry_run: true });
    assert(dry.status === 200 && dry.body.data.dependencies?.[0]?.refusal?.code === 'DEPENDENCY_UNAVAILABLE', `dry run names it: ${JSON.stringify(dry.body.data?.dependencies)}`);
    const r = await install(aliceToken, group);
    expectRefusal(r, 409, 'DEPENDENCY_UNAVAILABLE');
    assert((await instancesOf(aliceToken, group)).length === 0, 'nothing installed');
});

await test('Another owner installing a public package whose core is private to alice is refused, and nothing is installed', async () => {
    const r = await install(bobToken, aGroup);
    expectHiddenFromOther(r, 'another account');
    expectRefusal(r, 404, 'NOT_FOUND');
    assert(String(r.body.error?.message).includes(coreGroup), `the refusal names the core package: ${JSON.stringify(r.body.error)}`);
    assert((await instancesOf(bobToken, aGroup)).length === 0 && (await instancesOf(bobToken, coreGroup)).length === 0, 'bob has no install of either');
});

await test('Another owner cannot remove alice\'s core install (404, as one that does not exist), and it stays', async () => {
    const r = await json(`/v1/instances/${coreInstance}`, { method: 'DELETE', headers: authed(bobToken), body: JSON.stringify({ removeComponents: true }) });
    expectHiddenFromOther(r, 'another account');
    expectRefusal(r, 404, 'NOT_FOUND');
    assert(await extensionExists(aliceToken, coreExt), 'the core extension is still installed');
    assert((await instancesOf(aliceToken, coreGroup)).some(i => i.id === coreInstance), 'the core install is still there');
});

console.log('\nPhase 5 — Each install of a set has its own core copy');

const CAROL = `depcarol${stamp}`;
const SET_NAME = 'Corp kit';
let carolToken = '';
let sCore = '';
let sA = '';
let sB = '';
let setGroup = '';
let firstSetKey = '';
let firstSetCore = '';
const bundleComponent = (groups: string[]) => ({
    id: 'bundle', type: 'memory', label: 'Set', dependencies: [],
    content: JSON.stringify({ spec: 'aimeat.install-bundle/1', name: SET_NAME, packages: groups.map(g => ({ group_id: g, mode: 'editable' })) }),
});
const setApps = async (token: string) => [...await instancesOf(token, sA), ...await instancesOf(token, sB)];

await test('Setup: alice publishes a public set of two app packages and the core package they name', async () => {
    carolToken = (await registerOwner(BASE, CAROL)).token;
    sCore = await publish(aliceToken, `depscore${stamp}`, [extension()], undefined, 'public');
    sA = await publish(aliceToken, `depsa${stamp}`, [app('set-a.html')], needs(sCore), 'public');
    sB = await publish(aliceToken, `depsb${stamp}`, [app('set-b.html')], needs(sCore), 'public');
    setGroup = await publish(aliceToken, `depset${stamp}`, [bundleComponent([sA, sB])], undefined, 'public');
    const read = await json(`/v1/packages/${encodeURIComponent(setGroup)}`, { headers: authed(carolToken) });
    assert(read.status === 200, `carol reads the set: ${read.status} ${JSON.stringify(read.body)}`);
});

await test('The first install of the set installs the core once, both apps use it, and each install names the set install', async () => {
    const r = await install(carolToken, setGroup);
    assert(r.status === 201 && r.body.data.set === true, `set install: ${r.status} ${JSON.stringify(r.body)}`);
    const apps = await setApps(carolToken);
    const cores = await instancesOf(carolToken, sCore);
    assert(apps.length === 2 && cores.length === 1, `two apps, one core: ${apps.length}, ${cores.length}`);
    firstSetKey = cores[0].setInstall;
    firstSetCore = cores[0].id;
    assert(!!firstSetKey && apps.every((a: any) => a.setInstall === firstSetKey && a.dependencyInstances?.[sCore] === firstSetCore), `the set install and the core: ${JSON.stringify(apps.map((a: any) => [a.setInstall, a.dependencyInstances]))}`);
});

await test('A second install of the set under a name gets its own apps and its own core copy', async () => {
    const r = await install(carolToken, setGroup, { new_install_name: 'Yritys B' });
    assert(r.status === 201 && r.body.data.set === true, `second set install: ${r.status} ${JSON.stringify(r.body)}`);
    const cores = await instancesOf(carolToken, sCore);
    const second = cores.find((c: any) => c.id !== firstSetCore);
    assert(cores.length === 2 && second?.label === 'Yritys B' && second.setInstall && second.setInstall !== firstSetKey, `its own core: ${JSON.stringify(cores.map((c: any) => [c.label, c.setInstall]))}`);
    const apps = (await setApps(carolToken)).filter((a: any) => a.setInstall === second.setInstall);
    assert(apps.length === 2 && apps.every((a: any) => a.dependencyInstances?.[sCore] === second.id), `its own apps use its core: ${JSON.stringify(apps.map((a: any) => a.dependencyInstances))}`);
    const html = await appSource(carolToken, CAROL, registered(apps[0], 'app'));
    assert(html.includes(`/v1/ext/${registered(second, 'extension')}/ping`) && !html.includes(`/v1/ext/${registered(cores.find((c: any) => c.id === firstSetCore), 'extension')}/ping`), 'the second install\'s app calls its own core');
});

await test('Installing the set again without a name continues the first install and makes nothing', async () => {
    const r = await install(carolToken, setGroup);
    assert(r.status === 201, `again: ${r.status} ${JSON.stringify(r.body)}`);
    assert((await instancesOf(carolToken, sCore)).length === 2 && (await setApps(carolToken)).length === 4, 'nothing new');
});

await test('A package of the set installed on its own asks which core, by the set installs\' names', async () => {
    const before = (await instancesOf(carolToken, sA)).length;
    const r = await install(carolToken, sA);
    expectRefusal(r, 409, 'DEPENDENCY_CHOICE_NEEDED');
    const labels = (r.body.error?.details?.choices?.[0]?.instances ?? []).map((i: any) => i.label);
    assert(labels.includes(SET_NAME) && labels.includes('Yritys B'), `the choices: ${JSON.stringify(r.body.error?.details)}`);
    assert((await instancesOf(carolToken, sA)).length === before, 'the refused install made an install');
});

await test('A set install an agent asks for and carol approves has its own core copy too', async () => {
    const agent = await agentToken(carolToken, CAROL, `setter${stamp}`, ['packages:write', 'packages:read', 'organism:write']);
    const before = { cores: (await instancesOf(carolToken, sCore)).map(c => c.id), apps: (await setApps(carolToken)).map(a => a.id) };
    const asked = await install(agent, setGroup, { new_install_name: 'Yritys C' });
    assert(asked.status === 202 && asked.body.data.status === 'awaiting_owner' && asked.body.data.requests.length > 0, `the install waits for carol: ${asked.status} ${JSON.stringify(asked.body)}`);
    assert((await setApps(carolToken)).length === before.apps.length, 'nothing is installed before carol approves');
    for (const r of asked.body.data.requests as Array<{ request_id: string }>) {
        const done = await json(`/v1/package-install-requests/${encodeURIComponent(r.request_id)}/decision`, {
            method: 'POST', headers: authed(carolToken), body: JSON.stringify({ decision: 'approve' }),
        });
        assert(done.status === 200, `carol approves: ${done.status} ${JSON.stringify(done.body)}`);
    }
    // The agent installs again under the same name: the set is finished and no request is filed again.
    const again = await install(agent, setGroup, { new_install_name: 'Yritys C' });
    assert(again.status === 201, `the set is finished: ${again.status} ${JSON.stringify(again.body)}`);

    const cores = (await instancesOf(carolToken, sCore)).filter(c => !before.cores.includes(c.id));
    const apps = (await setApps(carolToken)).filter(a => !before.apps.includes(a.id));
    assert(cores.length === 1 && apps.length === 2, `one new core and two new apps: ${cores.length}, ${apps.length}`);
    assert(!!cores[0].setInstall && cores[0].setInstall !== firstSetKey && apps.every(a => a.setInstall === cores[0].setInstall && a.dependencyInstances?.[sCore] === cores[0].id),
        `each names this set install and its core: ${JSON.stringify([cores[0].setInstall, apps.map(a => [a.setInstall, a.dependencyInstances])])}`);
    const html = await appSource(carolToken, CAROL, registered(apps[0], 'app'));
    assert(html.includes(`/v1/ext/${registered(cores[0], 'extension')}/ping`), 'its app calls its own core');
});

finish();

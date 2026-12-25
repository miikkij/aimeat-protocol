/**
 * @file e2e-package-distribution.ts
 * @description AIMEAT groups end to end (wish-private-packages-distributed-to-aimeat-groups-seen-in-get-ap):
 *   a package repository R and two receiving AIMEATs C1 and C2, all real, in one process. C1 and C2
 *   name R as their default repository and are not federation peers of R. R's author makes a group,
 *   adds both AIMEATs by address and key, and distributes a private package to it; each sees it in Get
 *   apps with the catalogue fields and where it comes from, installs it, and takes an update. C1 is
 *   removed: its install stays at the version it had and takes no newer one, while C2 does.
 * @structure
 *   - Setup: boot R (repository) and C1, C2 (default repository R, federation off), an owner each, a second account on R
 *   - Phase 1: before a group: Get apps on C1 shows no private package
 *   - Phase 2: a group with C1 and C2, the package distributed; another account changes nothing (404)
 *   - Phase 3: Get apps on C1: the entry, its source, nothing about the group or C2; the operator is told
 *   - Phase 4: C1 installs; R's group page shows what C1 last pulled; a new version arrives
 *   - Phase 5: C1 removed: its install stays and takes no newer version; C2 takes it
 *   - Phase 6: the older grant API writes a one-member group, and a revoke a group would undo is refused
 *   - Phase 7: an app package naming a core package: refused while the core is not distributed, then the
 *     install fetches the core from the repository, installs it once, and the app calls its copy
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=package-distribution
 * @version-history
 *   2026-12-25 — Another account's group and private package answer as missing ones (404).
 *   2026-12-16 — The MCP check compares C1's own version name, and R's group page proves it is v2:
 *     C1 names a pulled version by its own minute, so R's name matched only when the minutes agreed.
 *   2026-12-15 — Rule 2b: the group list after the agent's refused create, and the entitlements after
 *     C1's revoke, are read back.
 *   2026-12-14 — C1's agent runs aimeat_package_check_updates over the node MCP with federation off.
 *   v1.1.0 — 2026-12-05 — Phase 7, a distributed package that names a core package (package-dependencies.ts).
 *   v1.0.0 — 2026-12-04 — Initial.
 */

import { bootNode, type BootedNode } from './helpers/boot-node.js';
import { setupOperator, registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { test, assert, expectHiddenFromOther, finish } from './helpers/harness.js';
import { signedPackageHeaders } from '../src/services/packages/peer/package-node-auth.js';

type Node = BootedNode & { token: string; owner: string; key: string };

async function call(node: { baseUrl: string }, method: string, path: string, token?: string, body?: unknown): Promise<{ status: number; body: any }> {
    const res = await fetch(`${node.baseUrl}${path}`, {
        method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, body: (res.headers.get('content-type') ?? '').includes('json') ? JSON.parse(text) : { _raw: text } };
}

const ts = Date.now() % 1000000;
const PKG = `distpack${ts}`;
const catalog = {
    spec: 'aimeat-apps.catalog/1',
    name: { en: 'Pilot Kit', fi: 'Pilottipaketti' },
    summary: { en: 'What the pilot customers use.', fi: 'Mitä pilottiasiakkaat käyttävät.' },
    about: { en: '## What you get\nThe pilot tools.', fi: '## Mitä saat\nPilotin työkalut.' },
    screenshots: [],
    audience: ['team'],
    category: 'business',
    requires: [],
};
const component = (v: string) => ({ id: 'csm-core', type: 'csm', label: 'Core', content: JSON.stringify({ fields: ['a'], v }), dependencies: [] });

console.log('\n=== AIMEAT groups: private packages distributed to AIMEATs, seen in Get apps ===\n');

let R!: Node, C1!: Node, C2!: Node;
let bobToken = '';
let bobName = '';
let groupOnR = '';
let v1 = '';
let dgId = '';
let inst1 = '';

const keyOf = async (n: { baseUrl: string }): Promise<string> => (await call(n, 'GET', '/.well-known/aimeat')).body.data.public_key;

await test('Setup: R (repository), C1 and C2 (R as their default repository, federation off), an owner each', async () => {
    // 28771-28773: clear of the ports other suites hardcode (pnpm check:suite-ports).
    const r = await bootNode({ port: 28771, nodeId: `aimeat-test-001-drepo${ts}`, configure: c => {
        c.packagesEnabled = true; c.packageFederationEnabled = true; c.packageCreateRole = 'owner'; c.packageRepository = true;
    } });
    const rKey = await keyOf(r);
    const customer = (port: number, id: string) => bootNode({ port, nodeId: id, configure: c => {
        c.packagesEnabled = true; c.packageFederationEnabled = false; c.packageCreateRole = 'owner'; c.packageRepository = false;
        c.packageRepositoryUrl = r.baseUrl; c.packageRepositoryNodeId = r.nodeId; c.packageRepositoryPublicKey = rKey;
    } });
    const c1 = await customer(28772, `aimeat-test-001-dc1${ts}`);
    const c2 = await customer(28773, `aimeat-test-001-dc2${ts}`);
    // Every token after the last boot: the process-wide signing key is final now (helpers/boot-node.ts).
    const own = async (n: BootedNode, name: string): Promise<Node> => ({ ...n, owner: name, token: (await setupOperator(n.baseUrl, n.adminPw, name)).token, key: await keyOf(n) });
    R = await own(r, `drepo${ts}`);
    C1 = await own(c1, `dcone${ts}`);
    C2 = await own(c2, `dctwo${ts}`);
    bobName = `dbob${ts}`;
    bobToken = (await registerOwner(R.baseUrl, bobName)).token;
    assert(!!R.key && !!C1.key && !!C2.key && R.key !== C1.key, 'each node has a key of its own');
});

await test('R publishes a private package with catalogue fields', async () => {
    const r = await call(R, 'POST', '/v1/packages', R.token, { name: PKG, description: 'For the pilots', category: 'business', visibility: 'private', changelog: 'v1', components: [component('v1')], catalog });
    assert(r.status === 201 && r.body.data.visibility === 'private', `publish: ${r.status} ${JSON.stringify(r.body?.error ?? r.body)}`);
    groupOnR = r.body.data.packageGroupId;
    v1 = r.body.data.version;
});

console.log('\nPhase 1 — Before a group');

await test('Get apps on C1 shows no private package, and no error', async () => {
    const r = await call(C1, 'GET', '/v1/package-catalogue?fresh=true', C1.token);
    assert(r.status === 200, `catalogue: ${r.status} ${JSON.stringify(r.body?.error)}`);
    assert(!(r.body.data.packages as any[]).some(p => p.group_id === groupOnR) && !r.body.data.private_error, `before: ${JSON.stringify(r.body.data).slice(0, 300)}`);
});

console.log('\nPhase 2 — A group');

await test('R\'s author makes a group, adds C1 and C2 by address and key, and distributes the package', async () => {
    const g = await call(R, 'POST', '/v1/package-distribution/groups', R.token, { name: 'Pilots' });
    assert(g.status === 201, `create: ${g.status} ${JSON.stringify(g.body?.error)}`);
    dgId = g.body.data.group.id;
    for (const c of [C1, C2]) {
        const a = await call(R, 'POST', `/v1/package-distribution/groups/${dgId}/members`, R.token, { node_id: c.nodeId, url: c.baseUrl, public_key: c.key });
        assert(a.status === 200 && a.body.data.registered === true, `add ${c.nodeId}: ${a.status} ${JSON.stringify(a.body?.error ?? a.body)}`);
    }
    const d = await call(R, 'PUT', `/v1/package-distribution/groups/${dgId}/packages/${encodeURIComponent(groupOnR)}`, R.token, { updates_until: null });
    assert(d.status === 200 && d.body.data.members === 2, `distribute: ${d.status} ${JSON.stringify(d.body?.error ?? d.body)}`);
});

await test('Another account on R meets the group and the private package as missing ones (404)', async () => {
    const no = (r: { status: number; body: any }, code: string, what: string) => {
        expectHiddenFromOther(r, `${what}: ${JSON.stringify(r.body?.error)}`);
        assert(r.body.error?.code === code, `${what}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    };
    no(await call(R, 'PATCH', `/v1/package-distribution/groups/${dgId}`, bobToken, { name: 'Mine' }), 'NOT_FOUND', 'rename');
    no(await call(R, 'GET', `/v1/package-distribution/groups/${dgId}`, bobToken), 'NOT_FOUND', 'read');
    no(await call(R, 'POST', `/v1/package-distribution/groups/${dgId}/members`, bobToken, { node_id: C1.nodeId }), 'NOT_FOUND', 'add');
    no(await call(R, 'DELETE', `/v1/package-distribution/groups/${dgId}/members/${C2.nodeId}`, bobToken), 'NOT_FOUND', 'remove');
    no(await call(R, 'DELETE', `/v1/package-distribution/groups/${dgId}/packages/${encodeURIComponent(groupOnR)}`, bobToken), 'NOT_FOUND', 'stop');
    no(await call(R, 'DELETE', `/v1/package-distribution/groups/${dgId}`, bobToken), 'NOT_FOUND', 'delete');
    const bobs = await call(R, 'POST', '/v1/package-distribution/groups', bobToken, { name: 'Bob' });
    no(await call(R, 'PUT', `/v1/package-distribution/groups/${bobs.body.data.group.id}/packages/${encodeURIComponent(groupOnR)}`, bobToken, {}), 'NOT_FOUND', 'distribute another\'s package');
    const list = await call(R, 'GET', '/v1/package-distribution/groups', bobToken);
    assert((list.body.data.groups as any[]).every(x => x.id !== dgId), 'bob does not see the group');
    const still = await call(R, 'GET', `/v1/package-distribution/groups/${dgId}`, R.token);
    assert(still.status === 200 && still.body.data.members.length === 2 && still.body.data.packages.length === 1, `nothing changed: ${JSON.stringify(still.body.data?.group)}`);
});

await test('An agent of the owner without packages:write reads and makes no group (403 SCOPE_DENIED)', async () => {
    const narrow = await makeAgent(R.baseUrl, { name: R.owner, token: R.token }, ['memory:read'], `dnarrow${ts % 100000}`);
    const read = await call(R, 'GET', '/v1/package-distribution/groups', narrow.token);
    assert(read.status === 403 && read.body.error?.code === 'SCOPE_DENIED', `list: ${read.status} ${JSON.stringify(read.body?.error)}`);
    const make = await call(R, 'POST', '/v1/package-distribution/groups', narrow.token, { name: 'Agent group' });
    assert(make.status === 403 && make.body.error?.code === 'SCOPE_DENIED', `create: ${make.status} ${JSON.stringify(make.body?.error)}`);
    const list = await call(R, 'GET', '/v1/package-distribution/groups', R.token);
    assert(!(list.body.data.groups as any[]).some(x => x.name === 'Agent group'), 'the refused group is not stored');
});

await test('MCP: aimeat_package_distribution lists the owner\'s group; another account\'s agent meets it as a missing one', async () => {
    const mine = await openSession(R.baseUrl, (await makeAgent(R.baseUrl, { name: R.owner, token: R.token }, ['packages:write'], `dagent${ts % 100000}`)).token);
    const list = await callTool(mine, 'aimeat_package_distribution', { action: 'list' });
    assert(!list.isError && (list.data.groups as any[]).some(x => x.id === dgId && x.members === 2), `list: ${list.text.slice(0, 300)}`);
    const one = await callTool(mine, 'aimeat_package_distribution', { action: 'get', group: dgId });
    assert(!one.isError && one.data.packages[0]?.package_group_id === groupOnR, `get: ${one.text.slice(0, 300)}`);
    const theirs = await openSession(R.baseUrl, (await makeAgent(R.baseUrl, { name: bobName, token: bobToken }, ['packages:write'], `dbobagent${ts % 100000}`)).token);
    const refused = await callTool(theirs, 'aimeat_package_distribution', { action: 'rename', group: dgId, name: 'Mine' });
    assert(refused.isError && refused.text.startsWith('NOT_FOUND'), `refused: ${refused.text.slice(0, 200)}`);
});

console.log('\nPhase 3 — Get apps on the receiving AIMEAT');

await test('C1\'s Get apps shows the package with its catalogue fields, distributed, updates continuing', async () => {
    const r = await call(C1, 'GET', '/v1/package-catalogue?fresh=true', C1.token);
    const e = (r.body.data.packages as any[]).find(p => p.group_id === groupOnR);
    assert(!!e, `listed: ${JSON.stringify(r.body.data).slice(0, 300)}`);
    assert(e.catalog?.name?.en === 'Pilot Kit' && e.distribution?.source === 'distributed' && e.distribution.updates_until === null, `entry: ${JSON.stringify(e).slice(0, 400)}`);
});

await test('Nothing C1 reads names the group or C2: the entry, and R\'s signed listing itself', async () => {
    const r = await call(C1, 'GET', '/v1/package-catalogue', C1.token);
    const raw = await fetch(`${R.baseUrl}/v1/federation/packages`, { headers: await signedPackageHeaders(C1.storage, C1.config, '*', R.nodeId, `${R.baseUrl}/v1/federation/packages`) });
    assert(raw.status === 200, `signed listing: ${raw.status}`);
    const listing = await raw.text();
    for (const text of [JSON.stringify(r.body), listing]) {
        assert(!text.includes(C2.nodeId), 'C2 is not named');
        assert(!text.includes('Pilots'), 'the group\'s name is not named');
        assert(!text.includes(dgId), 'the group\'s id is not named');
    }
    assert(listing.includes('"source":"distributed"'), `the listing says how C1 holds it: ${listing.slice(0, 300)}`);
});

await test('C1\'s operator is told the package is available, once', async () => {
    const n = await call(C1, 'GET', '/v1/notifications', C1.token);
    const text = JSON.stringify(n.body);
    assert(n.status === 200 && text.includes('package_distributed'), `notifications: ${text.slice(0, 300)}`);
    await call(C1, 'GET', '/v1/package-catalogue?fresh=true', C1.token);
    const again = JSON.stringify((await call(C1, 'GET', '/v1/notifications', C1.token)).body);
    assert(again.split('"package_distributed"').length === text.split('"package_distributed"').length, 'told once');
});

console.log('\nPhase 4 — Install and update');

await test('C1 pulls it from its default repository and installs it managed', async () => {
    const pull = await call(C1, 'POST', '/v1/federation/packages/pull', C1.token, { group_id: groupOnR, repository: true });
    assert(pull.status === 201 && pull.body.data.applied === true, `pull: ${pull.status} ${JSON.stringify(pull.body?.error ?? pull.body)}`);
    const inst = await call(C1, 'POST', `/v1/packages/${encodeURIComponent(`${PKG}::${C1.owner}`)}/install`, C1.token, { label: 'Pilot', mode: 'managed' });
    assert(inst.status === 201 && inst.body.data.autoUpdate === true, `install: ${inst.status} ${JSON.stringify(inst.body?.error ?? inst.body)}`);
    inst1 = inst.body.data.id;
});

await test('R\'s group page shows what C1 last pulled, read from R alone', async () => {
    const g = await call(R, 'GET', `/v1/package-distribution/groups/${dgId}`, R.token);
    const m = (g.body.data.members as any[]).find(x => x.node_id === C1.nodeId);
    assert(m?.packages?.[0]?.last_pulled_version === v1 && m.packages[0].updates_until === null, `member: ${JSON.stringify(m)}`);
    const m2 = (g.body.data.members as any[]).find(x => x.node_id === C2.nodeId);
    assert(m2?.packages?.[0]?.last_pulled_version === null, `C2 pulled nothing yet: ${JSON.stringify(m2)}`);
});

async function publish(v: string): Promise<string> {
    await new Promise(r => setTimeout(r, 1100));
    const r = await call(R, 'POST', `/v1/packages/${encodeURIComponent(groupOnR)}/versions`, R.token, { changelog: v, status: 'published', visibility: 'private', components: [component(v)] });
    assert(r.status === 201, `version ${v}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    return r.body.data.version as string;
}

let v2 = '';
await test('R publishes v2; C1\'s update check takes it', async () => {
    v2 = await publish('v2');
    const r = await call(C1, 'POST', '/v1/instances/check-updates', C1.token, {});
    const o = (r.body.data.outcomes as any[]).find(x => x.instance_id === inst1);
    assert(o?.result === 'updated', `outcome: ${JSON.stringify(o)}`);
});

await test('C1\'s own AI runs the same check over the node MCP: the default repository is a source with federation off', async () => {
    // aimeat_package_check_updates refused PACKAGE_FEDERATION_DISABLED here, on a node whose only
    // source is its default repository, while REST and the daily check reached it (CLI/MCP parity
    // suite, 2026-12-14).
    const ai = await openSession(C1.baseUrl, (await makeAgent(C1.baseUrl, { name: C1.owner, token: C1.token }, ['packages:write'], `dcheck${ts % 100000}`)).token);
    const r = await callTool(ai, 'aimeat_package_check_updates', {});
    assert(!r.isError, `the check runs: ${r.text.slice(0, 300)}`);
    const o = (r.data?.outcomes as any[] | undefined)?.find(x => x.instance_id === inst1);
    // C1 names a pulled version by its own clock (nextPackageVersion), so its name for v2 can differ from
    // R's when the two minutes fall apart; R's group page names what C1 last pulled in R's names.
    assert(o?.result === 'current' && o.latest === o.version, `the install is on C1's latest version: ${JSON.stringify(o)}`);
    const g = await call(R, 'GET', `/v1/package-distribution/groups/${dgId}`, R.token);
    const m = (g.body.data.members as any[]).find(x => x.node_id === C1.nodeId);
    assert(m?.packages?.[0]?.last_pulled_version === v2, `the install was compared with R and is on v2 (${v2}): ${JSON.stringify(m?.packages)}`);
    const inst = await call(C1, 'GET', `/v1/instances/${inst1}`, C1.token);
    assert(inst.status === 200 && inst.body.data.status === 'installed', `the install stays: ${JSON.stringify(inst.body.data).slice(0, 200)}`);
});

console.log('\nPhase 5 — C1 removed from the group');

let v3 = '';
await test('R removes C1; R publishes v3; C1 keeps its install and takes nothing newer', async () => {
    const rm = await call(R, 'DELETE', `/v1/package-distribution/groups/${dgId}/members/${C1.nodeId}`, R.token);
    assert(rm.status === 200, `remove: ${rm.status} ${JSON.stringify(rm.body?.error)}`);
    v3 = await publish('v3');
    // The removal ended C1's updates: the repository serves it the newest version made before the
    // removal, which it holds already, and nothing after it.
    const r = await call(C1, 'POST', '/v1/instances/check-updates', C1.token, {});
    const o = (r.body.data.outcomes as any[]).find(x => x.instance_id === inst1);
    assert(o?.pulled === false && o.result !== 'updated', `nothing newer is pulled: ${JSON.stringify(o)}`);
    const inst = await call(C1, 'GET', `/v1/instances/${inst1}`, C1.token);
    assert(inst.status === 200 && inst.body.data.status === 'installed', `the install stays: ${JSON.stringify(inst.body.data).slice(0, 200)}`);
    const pkgOnC1 = await call(C1, 'GET', `/v1/packages/${encodeURIComponent(`${PKG}::${C1.owner}`)}`, C1.token);
    assert(pkgOnC1.body.data?.upstream?.version === v2, `C1's copy is the version from before the removal: ${JSON.stringify(pkgOnC1.body.data?.upstream)}`);
    const direct = await call(C1, 'POST', '/v1/federation/packages/pull', C1.token, { group_id: groupOnR, repository: true });
    assert(direct.status === 200 && direct.body.data.applied === false, `a pull after the removal brings nothing newer: ${direct.status} ${JSON.stringify(direct.body?.error ?? direct.body?.data)}`);
});

await test('C1\'s Get apps says the updates ended; C2 still pulls v3', async () => {
    const r = await call(C1, 'GET', '/v1/package-catalogue?fresh=true', C1.token);
    const e = (r.body.data.packages as any[]).find(p => p.group_id === groupOnR);
    assert(!!e && e.distribution.updates_until !== null && Date.parse(e.distribution.updates_until) <= Date.now(), `C1's entry: ${JSON.stringify(e?.distribution)}`);
    const pull = await call(C2, 'POST', '/v1/federation/packages/pull', C2.token, { group_id: groupOnR, repository: true });
    assert(pull.status === 201 && pull.body.data.upstream?.version === v3, `C2 pull: ${pull.status} ${JSON.stringify(pull.body?.error ?? pull.body?.data?.upstream)}`);
});

console.log('\nPhase 6 — The older grant API');

await test('A grant through the older API makes a one-member group; its revoke removes it', async () => {
    const g = await call(R, 'PUT', `/v1/packages/${encodeURIComponent(groupOnR)}/entitlements/${C1.nodeId}`, R.token, { updates_until: '2099-01-01T00:00:00.000Z' });
    assert(g.status === 200 && g.body.data.entitlement.updatesUntil === '2099-01-01T00:00:00.000Z', `grant: ${g.status} ${JSON.stringify(g.body?.error ?? g.body)}`);
    const list = await call(R, 'GET', `/v1/package-distribution/groups?package=${encodeURIComponent(groupOnR)}`, R.token);
    const single = (list.body.data.groups as any[]).find(x => x.single_node === C1.nodeId);
    assert(!!single, `one-member group: ${JSON.stringify(list.body.data.groups)}`);
    const rev = await call(R, 'DELETE', `/v1/packages/${encodeURIComponent(groupOnR)}/entitlements/${C1.nodeId}`, R.token);
    assert(rev.status === 200, `revoke: ${rev.status} ${JSON.stringify(rev.body?.error)}`);
    const ents = await call(R, 'GET', `/v1/packages/${encodeURIComponent(groupOnR)}/entitlements`, R.token);
    assert(!((ents.body.data?.entitlements ?? []) as any[]).some(x => x.nodeId === C1.nodeId && !x.revokedAt), `C1's grant still reads active: ${JSON.stringify(ents.body.data?.entitlements)}`);
});

await test('A revoke that the group would undo is refused, and nothing changes (409 IN_AIMEAT_GROUP)', async () => {
    const rev = await call(R, 'DELETE', `/v1/packages/${encodeURIComponent(groupOnR)}/entitlements/${C2.nodeId}`, R.token);
    assert(rev.status === 409 && rev.body.error?.code === 'IN_AIMEAT_GROUP', `revoke: ${rev.status} ${JSON.stringify(rev.body?.error)}`);
    const pull = await call(C2, 'POST', '/v1/federation/packages/pull', C2.token, { group_id: groupOnR, repository: true });
    // C2 holds the newest version already (it pulled v3 above), so the pull is served and applies nothing.
    assert(pull.status === 200 && pull.body.data.applied === false, `C2 is still served: ${pull.status} ${JSON.stringify(pull.body?.error ?? pull.body?.data)}`);
});

console.log('\nPhase 7 — A distributed package that names a core package');

// The way a product of several packages reaches a customer (package-dependencies.ts): its shared
// extension is a core package, and each app package names it in expects.packages. C2 installs an app
// package it was given; the install fetches the core from the same repository, installs it once, and
// the app calls that copy. Without the core distributed to C2 the install is refused and leaves nothing.
const CORE = `distcore${ts}`;
const APPPKG = `distapp${ts}`;
const CORE_EXT = `distext${ts}`;
const coreExtension = {
    id: 'ext-core', type: 'extension', label: 'Core', dependencies: [],
    content: JSON.stringify({
        manifest: ['metadata:', `  name: ${CORE_EXT}`, '  version: 1.0.0', '  description: Shared state', '  author: e2e',
            'actions:', '  - id: ping', '    method: POST', '    path: /ping', '    script: ping'].join('\n'),
        scripts: { ping: 'export default async function(){ return { pong: true }; }' },
    }),
};
const coreApp = {
    id: 'app-dist.html', type: 'app', label: 'App', dependencies: [],
    content: `<!DOCTYPE html><html><head><title>App</title></head><body><h1>App</h1><script>fetch('/v1/ext/${CORE_EXT}/ping', { method: 'POST' });</script></body></html>`,
};
let coreOnR = '';
let appOnR = '';

await test('R publishes a core package and an app package naming it; only the app is distributed: C2\'s install is refused and leaves nothing', async () => {
    const core = await call(R, 'POST', '/v1/packages', R.token, { name: CORE, description: 'Core', category: 'business', visibility: 'private', components: [coreExtension] });
    assert(core.status === 201, `core: ${core.status} ${JSON.stringify(core.body?.error)}`);
    coreOnR = core.body.data.packageGroupId;
    const app = await call(R, 'POST', '/v1/packages', R.token, {
        name: APPPKG, description: 'App', category: 'business', visibility: 'private', components: [coreApp],
        manifest: JSON.stringify({ expects: { cortex: [], extensions: [], packs: [], packages: [coreOnR] } }),
    });
    assert(app.status === 201, `app: ${app.status} ${JSON.stringify(app.body?.error)}`);
    appOnR = app.body.data.packageGroupId;
    const d = await call(R, 'PUT', `/v1/package-distribution/groups/${dgId}/packages/${encodeURIComponent(appOnR)}`, R.token, { updates_until: null });
    assert(d.status === 200, `distribute the app: ${d.status} ${JSON.stringify(d.body?.error)}`);
    const pull = await call(C2, 'POST', '/v1/federation/packages/pull', C2.token, { group_id: appOnR, repository: true });
    assert(pull.status === 201 && pull.body.data.applied === true, `pull the app: ${pull.status} ${JSON.stringify(pull.body?.error ?? pull.body)}`);
    const inst = await call(C2, 'POST', `/v1/packages/${encodeURIComponent(`${APPPKG}::${C2.owner}`)}/install`, C2.token, { label: 'App' });
    assert(inst.status === 409 && inst.body.error?.code === 'DEPENDENCY_UNAVAILABLE', `refused: ${inst.status} ${JSON.stringify(inst.body?.error ?? inst.body)}`);
    const list = await call(C2, 'GET', '/v1/instances?status=installed&limit=50', C2.token);
    assert(!(list.body.data.instances as any[]).some(i => i.packageGroupId.startsWith(APPPKG) || i.packageGroupId.startsWith(CORE)), 'nothing installed');
});

await test('With the core distributed too, C2\'s install fetches it from the repository, installs it once, and the app calls its copy', async () => {
    const d = await call(R, 'PUT', `/v1/package-distribution/groups/${dgId}/packages/${encodeURIComponent(coreOnR)}`, R.token, { updates_until: null });
    assert(d.status === 200, `distribute the core: ${d.status} ${JSON.stringify(d.body?.error)}`);
    const inst = await call(C2, 'POST', `/v1/packages/${encodeURIComponent(`${APPPKG}::${C2.owner}`)}/install`, C2.token, { label: 'App' });
    assert(inst.status === 201, `install: ${inst.status} ${JSON.stringify(inst.body?.error ?? inst.body)}`);
    const dep = inst.body.data.dependencies?.[0];
    assert(dep?.group_id === coreOnR && dep.installs === true && dep.pulls === true, `dependencies: ${JSON.stringify(inst.body.data.dependencies)}`);
    const core = await call(C2, 'GET', `/v1/instances/${dep.instance_id}`, C2.token);
    assert(core.status === 200 && core.body.data.packageGroupId === `${CORE}::${C2.owner}`, `C2's own copy of the core: ${JSON.stringify(core.body.data).slice(0, 200)}`);
    const ext = (core.body.data.installedComponents as any[]).find(c => c.type === 'extension')?.registeredAs;
    const appName = (inst.body.data.installedComponents as any[]).find(c => c.type === 'app')?.registeredAs;
    const res = await fetch(`${C2.baseUrl}/v1/apps/${C2.owner}/${encodeURIComponent(appName)}`, { headers: { Authorization: `Bearer ${C2.token}` } });
    const html = await res.text();
    assert(res.status === 200 && !!ext && html.includes(`/v1/ext/${ext}/ping`), `the app calls C2's core copy (${ext}): ${res.status}`);
});

for (const n of [R, C1, C2]) n?.server.close();
finish();

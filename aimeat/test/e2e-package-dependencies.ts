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
 *   - the same package installed twice still gets two separate copies (the core installed again by
 *     hand), and the app packages keep using the oldest one;
 *   - the core copy the apps use cannot be removed while they are installed, an unused one can;
 *   - an older install that carried its own copy moves onto the core's copy at its next update, and
 *     its own copy stays installed;
 *   - refusals: a package that needs itself, a package naming one this node does not have, and
 *     another owner whose install would need a core package they may not see: nothing is installed.
 * @structure
 *   - Setup: owner alice publishes a core package (one extension) and two app packages naming it
 *   - Phase 1: dry run, first install, second install
 *   - Phase 2: a second core copy, removal refused and allowed
 *   - Phase 3: an older install moves onto the core copy at update
 *   - Phase 4: refusals
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=package-dependencies
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial.
 */

import { registerOwner } from './helpers/owner-login.js';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }

async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    return { status: res.status, body };
}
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

console.log('\nPhase 2 — The same package twice stays two copies; the used copy stays');

let secondCore = '';
await test('The core installed again by hand is a separate copy, and a new app install keeps using the oldest', async () => {
    const again = await install(aliceToken, coreGroup);
    assert(again.status === 201, `core again: ${again.status} ${JSON.stringify(again.body)}`);
    secondCore = again.body.data.id;
    const secondExt = registered(again.body.data, 'extension');
    assert(secondExt && secondExt !== coreExt, `a second copy with its own name: ${secondExt} vs ${coreExt}`);
    const r = await install(aliceToken, bGroup);
    assert(r.status === 201, `B again: ${r.status} ${JSON.stringify(r.body)}`);
    assert(r.body.data.dependencies?.[0]?.instance_id === coreInstance, `the oldest copy: ${JSON.stringify(r.body.data.dependencies)}`);
    const html = await appSource(aliceToken, ALICE, registered(r.body.data, 'app'));
    assert(html.includes(`/v1/ext/${coreExt}/ping`), 'the new B copy calls the oldest core copy');
});

await test('The copy the apps use cannot be removed (409 PACKAGE_NEEDED, naming them); its extension stays', async () => {
    const r = await json(`/v1/instances/${coreInstance}`, { method: 'DELETE', headers: authed(aliceToken), body: JSON.stringify({ removeComponents: true }) });
    assert(r.status === 409 && r.body.error?.code === 'PACKAGE_NEEDED', `refused: ${r.status} ${JSON.stringify(r.body)}`);
    const named = (r.body.error?.details?.dependents ?? []).map((d: any) => d.package_group_id);
    assert(named.includes(aGroup) && named.includes(bGroup), `dependents named: ${JSON.stringify(r.body.error?.details)}`);
    assert(await extensionExists(aliceToken, coreExt), 'the core extension is still installed');
});

await test('The unused second copy is removed as before', async () => {
    const r = await json(`/v1/instances/${secondCore}`, { method: 'DELETE', headers: authed(aliceToken), body: JSON.stringify({ removeComponents: true }) });
    assert(r.status === 200 && r.body.data.removed === true, `removed: ${r.status} ${JSON.stringify(r.body)}`);
});

console.log('\nPhase 3 — An older install moves onto the core copy at its next update');

await test('An install that carried its own extension calls the core copy after the update, and keeps its own copy', async () => {
    const oldGroup = await publish(aliceToken, OLD, [extension(), app('app-old.html')]);
    const first = await install(aliceToken, oldGroup);
    assert(first.status === 201, `install old: ${first.status} ${JSON.stringify(first.body)}`);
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
    assert(dry.body.data.dependencies?.[0]?.instance_id === coreInstance, `dry run names the core copy: ${JSON.stringify(dry.body.data.dependencies)}`);
    const up = await json(`/v1/instances/${first.body.data.id}/update`, { method: 'POST', headers: authed(aliceToken), body: '{}' });
    assert(up.status === 200 && up.body.data.applied?.migrated === true, `update: ${up.status} ${JSON.stringify(up.body)}`);
    assert(up.body.data.removed.some((c: any) => c.componentId === 'ext-core'), `its own extension is reported, not removed: ${JSON.stringify(up.body.data.removed)}`);
    const html = await appSource(aliceToken, ALICE, appName);
    assert(html.includes(`/v1/ext/${coreExt}/ping`) && !html.includes(`/v1/ext/${ownExt}/ping`), 'after: the core copy');
    assert(await extensionExists(aliceToken, ownExt), 'its own copy is still installed, with its data');
});

console.log('\nPhase 4 — Refusals install nothing');

await test('A package that needs itself is refused with 409 DEPENDENCY_CYCLE', async () => {
    const name = `depself${stamp}`;
    const group = await publish(aliceToken, name, [app('app-self.html')], needs(`${name}::${ALICE}`));
    const r = await install(aliceToken, group);
    assert(r.status === 409 && r.body.error?.code === 'DEPENDENCY_CYCLE', `refused: ${r.status} ${JSON.stringify(r.body)}`);
    assert((await instancesOf(aliceToken, group)).length === 0, 'nothing installed');
});

await test('A package naming one this node does not have is refused with 409 DEPENDENCY_UNAVAILABLE', async () => {
    const group = await publish(aliceToken, `depmissing${stamp}`, [app('app-missing.html')], needs(`nosuch${stamp}::${ALICE}`));
    const dry = await install(aliceToken, group, { dry_run: true });
    assert(dry.status === 200 && dry.body.data.dependencies?.[0]?.refusal?.code === 'DEPENDENCY_UNAVAILABLE', `dry run names it: ${JSON.stringify(dry.body.data?.dependencies)}`);
    const r = await install(aliceToken, group);
    assert(r.status === 409 && r.body.error?.code === 'DEPENDENCY_UNAVAILABLE', `refused: ${r.status} ${JSON.stringify(r.body)}`);
    assert((await instancesOf(aliceToken, group)).length === 0, 'nothing installed');
});

await test('Another owner installing a public package whose core is private to alice is refused, and nothing is installed', async () => {
    const r = await install(bobToken, aGroup);
    assert(r.status === 404 && r.body.error?.code === 'NOT_FOUND' && String(r.body.error?.message).includes(coreGroup), `refused: ${r.status} ${JSON.stringify(r.body)}`);
    assert((await instancesOf(bobToken, aGroup)).length === 0 && (await instancesOf(bobToken, coreGroup)).length === 0, 'bob has no install of either');
});

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed > 0 ? 1 : 0);

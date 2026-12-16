/**
 * @file test/e2e-package-catalogue.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for the app catalogue, phase 1 (wish-sovelluskatalogi-sovellukset-n-kym-oletusrepository-ja-asenn,
 *   B1, B2, B4). The test node is its own package repository: the operator names it in the settings
 *   with its own node id and key, as a bought node names repository.aimeat.io.
 *     - create keeps the first version's changelog (RELEASE.md C1);
 *     - an agent without packages:write reads no catalogue (403);
 *     - a package takes catalogue fields at create, refuses a catalogue that does not check out (400),
 *       and a new version without one keeps the previous version's;
 *     - GET /v1/packages/catalogue lists a public package with its catalogue to anyone, no sign-in,
 *       and never a private one;
 *     - with no repository named, GET /v1/package-catalogue lists this node's public packages of other
 *       accounts (source "here", installed directly) and names NO_REPOSITORY in repository_error;
 *     - a second person reads the catalogue, makes their own copy (pull with repository: true, with
 *       package federation off) and installs it; the catalogue then says installed, and says update
 *       when the repository has a newer version;
 *     - a key in the settings that is not the repository's own is refused before anything is shown
 *       (REPOSITORY_KEY_MISMATCH), and a pull under it is refused by the attestation check.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-package-catalogue
 * @version-history
 *   v1.2.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.2.0 — 2026-12-11 — The catalogue's `guide` (taking it into use) is listed with the entry, and a
 *     guide that names a file is refused.
 *   v1.1.0 — 2026-12-05 — Get apps lists this node's packages too (HERE); a repository refusal is
 *     repository_error beside them, not the answer's status.
 *   v1.0.0 — 2026-12-03 — Initial.
 */
import { BASE, test, assert, finish } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent } from './helpers/mcp-session.js';

const stamp = Date.now();

// Runtime assertions below check the HTTP contract at this untyped JSON boundary.
type Body = Record<string, any>;
async function call(method: 'GET' | 'POST' | 'PUT', path: string, token?: string, body?: unknown): Promise<{ status: number; body: Body }> {
    const res = await fetch(BASE + path, {
        method,
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    return { status: res.status, body: (res.headers.get('content-type') ?? '').includes('json') ? JSON.parse(text) as Body : { _raw: text } };
}

console.log('\n=== App catalogue: catalogue fields, the default repository, a free install (B1, B2, B4) ===\n');

let op!: RegisteredOwner, bob!: RegisteredOwner;
let nodeId = '', nodeKey = '';
const pkgName = `cat-crm-${stamp}`;
let groupId = '';
const catalog = {
    spec: 'aimeat-apps.catalog/1',
    name: { en: 'Catalogue CRM', fi: 'Katalogi-CRM' },
    summary: { en: 'Customers and deals in one place.', fi: 'Asiakkaat ja kaupat yhdessä paikassa.' },
    about: { en: '## What you get\nA customer list your AI keeps up to date.', fi: '## Mitä saat\nAsiakaslistan, jota tekoälysi pitää ajan tasalla.' },
    guide: { en: '1. Open the customer list.\n2. Ask your AI to add your first customer.', fi: '1. Avaa asiakaslista.\n2. Pyydä tekoälyäsi lisäämään ensimmäinen asiakas.' },
    screenshots: [{ src: 'https://example.org/crm-phone.png', form: 'phone' }],
    demo: 'https://example.org/crm/',
    audience: ['person', 'team'],
    category: 'business',
    requires: [{ kind: 'ai', why: { en: 'Summaries use your AI key or OpenRouter.', fi: 'Tiivistelmät käyttävät tekoälyavaintasi tai OpenRouteria.' } }],
};
const components = [{ id: 'csm-main', type: 'csm', label: 'Customers', content: '{"fields":[]}' }];
const setRepository = (changes: Array<{ path: string; value: string }>) => call('PUT', '/v1/admin/config', op.token, { changes });

await test('Setup: the operator and a second person; the node\'s own id and key', async () => {
    op = await registerOwner(BASE, `catop${stamp}`);
    bob = await registerOwner(BASE, `catbob${stamp}`);
    const card = await call('GET', '/.well-known/aimeat');
    nodeId = card.body?.data?.node_id; nodeKey = card.body?.data?.public_key;
    assert(typeof nodeId === 'string' && typeof nodeKey === 'string', `card: ${JSON.stringify(card.body).slice(0, 200)}`);
});

await test('CATALOG: a catalogue that does not check out is refused, every problem named (400 INVALID_CATALOG)', async () => {
    const r = await call('POST', '/v1/packages', op.token, {
        name: `${pkgName}-bad`, visibility: 'public', components,
        catalog: { name: { fi: 'Vain suomeksi' }, summary: { en: 'x' }, audience: ['everyone'], about: { en: 'about/en.md' }, colour: 'red' },
    });
    assert(r.status === 400 && r.body.error?.code === 'INVALID_CATALOG', `bad: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const msg = String(r.body.error.message);
    for (const bit of ['catalog.name.en', 'catalog.audience', 'about/en.md', 'catalog.colour']) assert(msg.includes(bit), `the refusal names ${bit}: ${msg}`);
    // A guide that names its file instead of holding the text is refused the same way.
    const g = await call('POST', '/v1/packages', op.token, { name: `${pkgName}-badguide`, visibility: 'public', components, catalog: { ...catalog, guide: { en: 'guide.en.md' } } });
    assert(g.status === 400 && String(g.body.error?.message).includes('catalog.guide.en names the file'), `guide file: ${g.status} ${JSON.stringify(g.body?.error)}`);
    const list = await call('GET', '/v1/packages?status=published', op.token);
    assert(!JSON.stringify(list.body).includes(`${pkgName}-bad`), 'POSITIVE CONTROL, nothing was written');
});

await test('CATALOG: create keeps the catalogue; a new version without one keeps it too', async () => {
    const r = await call('POST', '/v1/packages', op.token, { name: pkgName, visibility: 'public', changelog: 'First release.', components, catalog });
    assert(r.status === 201, `create: ${r.status} ${JSON.stringify(r.body?.error)}`);
    groupId = r.body.data.packageGroupId;
    assert(JSON.parse(r.body.data.manifest).catalog?.name?.fi === 'Katalogi-CRM', `manifest: ${r.body.data.manifest}`);
    const v2 = await call('POST', `/v1/packages/${encodeURIComponent(groupId)}/versions`, op.token, { changelog: 'Second.', status: 'published' });
    assert(v2.status === 201 && JSON.parse(v2.body.data.manifest).catalog?.demo === 'https://example.org/crm/', `v2: ${v2.status} ${v2.body?.data?.manifest}`);
});

// The create body's changelog was never read, so every set's first version reached the repository with an
// empty one (aimeat-apps bundles/RELEASE.md C1).
await test('C1: create keeps the changelog of the first version', async () => {
    const r = await call('POST', '/v1/packages', op.token, { name: `${pkgName}-changelog`, changelog: 'First release: the CSM.', components });
    assert(r.status === 201 && r.body.data?.changelog === 'First release: the CSM.', `create: ${r.status} ${JSON.stringify(r.body?.data?.changelog ?? r.body?.error)}`);
    const read = await call('GET', `/v1/packages/${encodeURIComponent(r.body.data.packageGroupId)}`, op.token);
    assert(read.body?.data?.changelog === 'First release: the CSM.', `stored: ${JSON.stringify(read.body?.data?.changelog)}`);
});

await test('LISTING: GET /v1/packages/catalogue lists the public package with its catalogue to anyone; a private one or one without a catalogue never', async () => {
    const priv = await call('POST', '/v1/packages', op.token, { name: `${pkgName}-private`, components, catalog });
    const plain = await call('POST', '/v1/packages', op.token, { name: `${pkgName}-plain`, visibility: 'public', components });
    assert(priv.status === 201 && plain.status === 201, `private: ${priv.status}, plain: ${plain.status}`);
    const r = await call('GET', '/v1/packages/catalogue');
    assert(r.status === 200, `listing: ${r.status}`);
    const mine = (r.body.data.packages as Body[]).find(p => p.group_id === groupId);
    assert(mine?.catalog?.summary?.en === catalog.summary.en && mine.changelog === 'Second.' && mine.price === null, `entry: ${JSON.stringify(mine)}`);
    // The guide to taking it into use travels with the catalogue, in each language the author wrote.
    assert(mine.catalog?.guide?.fi === catalog.guide.fi && mine.catalog?.guide?.en === catalog.guide.en, `guide: ${JSON.stringify(mine.catalog?.guide)}`);
    assert(mine.parts?.[0]?.type === 'csm', `parts: ${JSON.stringify(mine.parts)}`);
    assert(!(r.body.data.packages as Body[]).some(p => p.group_id === priv.body.data.packageGroupId), 'a private package is not listed');
    assert(!(r.body.data.packages as Body[]).some(p => p.group_id === plain.body.data.packageGroupId), 'a public package without a catalogue is not listed');
});

await test('SCOPE: an agent without packages:write reads no catalogue state (403); one with it does', async () => {
    const narrow = await makeAgent(BASE, bob, ['memory:read'], `catnarrow${stamp % 100000}`);
    const r = await call('GET', '/v1/package-catalogue', narrow.token);
    assert(r.status === 403, `narrow agent: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const wide = await makeAgent(BASE, bob, ['packages:write'], `catwide${stamp % 100000}`);
    const ok = await call('GET', '/v1/package-catalogue', wide.token);
    assert(ok.status === 200 && ok.body.data?.repository_error?.code === 'NO_REPOSITORY', `POSITIVE CONTROL, the scope reaches the route: ${ok.status} ${JSON.stringify(ok.body?.error ?? ok.body?.data?.repository_error)}`);
});

// New packages are got only from Get apps, so it lists this node's own packages too, whatever the
// repository answers (catalogue-here.ts; the Packages page redesign, 2026-12-05).
await test('HERE: with no repository named, Get apps still lists this node\'s public packages of other accounts, and names NO_REPOSITORY', async () => {
    const r = await call('GET', '/v1/package-catalogue', bob.token);
    assert(r.status === 200 && r.body.data.repository === null && r.body.data.repository_error?.code === 'NO_REPOSITORY', `none: ${r.status} ${JSON.stringify(r.body?.data?.repository_error ?? r.body?.error)}`);
    const here = (r.body.data.packages as Body[]).filter(p => p.source === 'here');
    const crm = here.find(p => p.group_id === groupId);
    assert(crm?.author === op.name && crm.catalog?.name?.fi === 'Katalogi-CRM' && crm.state.local_group_id === groupId && crm.state.instance_id === null, `the catalogued package: ${JSON.stringify(crm)}`);
    assert(here.some(p => p.group_id === `${pkgName}-plain::${op.name}`), 'a public package without a catalogue is listed here too');
    assert(!here.some(p => p.group_id === `${pkgName}-private::${op.name}`), 'a private package is not listed');
});

await test('HERE: the second person installs one of them directly; its entry says installed, and their own public package is not listed to them', async () => {
    const plain = `${pkgName}-plain::${op.name}`;
    const inst = await call('POST', `/v1/packages/${encodeURIComponent(plain)}/install`, bob.token, {});
    assert(inst.status === 201, `install: ${inst.status} ${JSON.stringify(inst.body?.error)}`);
    const own = await call('POST', '/v1/packages', bob.token, { name: `${pkgName}-bobs`, visibility: 'public', components });
    assert(own.status === 201, `bob's own: ${own.status}`);
    const r = await call('GET', '/v1/package-catalogue', bob.token);
    const entries = r.body.data.packages as Body[];
    assert(entries.find(p => p.group_id === plain)?.state?.instance_id === inst.body.data.id, `installed: ${JSON.stringify(entries.find(p => p.group_id === plain)?.state)}`);
    assert(!entries.some(p => p.group_id === own.body.data.packageGroupId), 'one\'s own package is on the Packages page, not in Get apps');
    const opView = await call('GET', '/v1/package-catalogue', op.token);
    assert((opView.body.data.packages as Body[]).some(p => p.group_id === own.body.data.packageGroupId), 'POSITIVE CONTROL, another person sees bob\'s public package');
});

await test('WRONG KEY: a key that is not the repository\'s own is refused before anything is shown, and a pull under it fails', async () => {
    const otherKey = 'A'.repeat(43) + '=';
    const set = await setRepository([
        { path: 'packages.repository_url', value: BASE }, { path: 'packages.repository_node_id', value: nodeId },
        { path: 'packages.repository_public_key', value: otherKey },
    ]);
    assert(set.status === 200 && !(set.body?.data?.errors ?? []).length, `settings: ${set.status} ${JSON.stringify(set.body?.error ?? set.body?.data?.errors)}`);
    const r = await call('GET', '/v1/package-catalogue?fresh=true', bob.token);
    assert(r.status === 200 && r.body.data.repository_error?.code === 'REPOSITORY_KEY_MISMATCH' && !(r.body.data.packages as Body[]).some(p => p.source === 'repository'),
        `mismatch: ${r.status} ${JSON.stringify(r.body?.data?.repository_error ?? r.body?.error)}`);
    const pull = await call('POST', '/v1/federation/packages/pull', bob.token, { group_id: groupId, repository: true });
    assert(pull.status === 401 && pull.body.error?.code === 'INVALID_SIGNATURE', `pull under the wrong key: ${pull.status} ${JSON.stringify(pull.body?.error)}`);
    const mine = await call('GET', `/v1/packages/${encodeURIComponent(`${pkgName}::${bob.name}`)}`, bob.token);
    assert(mine.status === 404, `no copy was written: ${mine.status}`);
});

await test('INSTALL: the right key; the second person reads the catalogue, makes a copy with federation off, and installs it', async () => {
    const set = await setRepository([{ path: 'packages.repository_public_key', value: nodeKey }]);
    assert(set.status === 200 && !(set.body?.data?.errors ?? []).length, `settings: ${set.status} ${JSON.stringify(set.body?.data?.errors)}`);
    const before = await call('GET', '/v1/package-catalogue?fresh=true', bob.token);
    assert(before.status === 200, `catalogue: ${before.status} ${JSON.stringify(before.body?.error)}`);
    const entry = (before.body.data.packages as Body[]).find(p => p.group_id === groupId);
    assert(entry?.catalog?.name?.en === 'Catalogue CRM' && entry.state.instance_id === null && entry.state.local_group_id === null, `before: ${JSON.stringify(entry?.state)}`);

    const pull = await call('POST', '/v1/federation/packages/pull', bob.token, { group_id: groupId, repository: true });
    assert(pull.status === 201 && pull.body.data.applied === true, `pull: ${pull.status} ${JSON.stringify(pull.body?.error ?? pull.body?.data)}`);
    const local = pull.body.data.package.packageGroupId as string;
    assert(local === `${pkgName}::${bob.name}` && pull.body.data.upstream?.node === nodeId, `copy: ${local} ${JSON.stringify(pull.body.data.upstream)}`);
    assert(JSON.parse(pull.body.data.package.manifest).catalog?.name?.fi === 'Katalogi-CRM', 'the copy keeps the catalogue');

    const inst = await call('POST', `/v1/packages/${encodeURIComponent(local)}/install`, bob.token, {});
    assert(inst.status === 201, `install: ${inst.status} ${JSON.stringify(inst.body?.error)}`);

    const after = await call('GET', '/v1/package-catalogue', bob.token);
    const state = (after.body.data.packages as Body[]).find(p => p.group_id === groupId)?.state;
    assert(state?.instance_id === inst.body.data.id && state.local_group_id === local && state.update_available === false, `after: ${JSON.stringify(state)}`);
    const opView = await call('GET', '/v1/package-catalogue', op.token);
    assert((opView.body.data.packages as Body[]).find(p => p.group_id === groupId)?.state?.instance_id === null, 'the operator\'s own state is theirs, not bob\'s');
});

await test('UPDATE: a newer version at the repository shows as an update for the person who installed it', async () => {
    // A version in the same minute gets a "-2" suffix, which sorts after the one before it.
    const v3 = await call('POST', `/v1/packages/${encodeURIComponent(groupId)}/versions`, op.token, { changelog: 'Third.', status: 'published' });
    assert(v3.status === 201, `v3: ${v3.status}`);
    const r = await call('GET', '/v1/package-catalogue?fresh=true', bob.token);
    const entry = (r.body.data.packages as Body[]).find(p => p.group_id === groupId);
    assert(entry !== undefined && entry.version === v3.body.data.version && entry.state.update_available === true, `update: ${JSON.stringify({ version: entry?.version, state: entry?.state })}`);
});

// The version above changes no part. The update moves the install to it, so it is not offered again;
// before, the instance kept its old version and the catalogue said "update" for ever.
await test('UPDATE: pulling and updating to a version that changes no part moves the install, and the update is gone', async () => {
    const pull = await call('POST', '/v1/federation/packages/pull', bob.token, { group_id: groupId, repository: true });
    assert(pull.status === 201 && pull.body.data.applied === true, `pull: ${pull.status} ${JSON.stringify(pull.body?.error ?? pull.body?.data)}`);
    const before = await call('GET', '/v1/package-catalogue', bob.token);
    const id = (before.body.data.packages as Body[]).find(p => p.group_id === groupId)?.state?.instance_id;
    const up = await call('POST', `/v1/instances/${id}/update`, bob.token, {});
    assert(up.status === 200 && up.body.data?.versionOnly === true, `update: ${up.status} ${JSON.stringify(up.body?.data ?? up.body?.error)}`);
    const after = await call('GET', '/v1/package-catalogue', bob.token);
    const state = (after.body.data.packages as Body[]).find(p => p.group_id === groupId)?.state;
    assert(state?.instance_id === id && state.update_available === false, `after: ${JSON.stringify(state)}`);
});

// A set from the catalogue: its packages were asked of the repository as a federation peer, which the
// switch refuses, so a set installed by anyone but its author failed (bundle-owner.ts, 2026-12-04).
await test('SET: the second person installs a set from the catalogue with federation off; its package comes from the repository too', async () => {
    const part = await call('POST', '/v1/packages', op.token, { name: `${pkgName}-part`, visibility: 'public', components });
    assert(part.status === 201, `part: ${part.status} ${JSON.stringify(part.body?.error)}`);
    const bundle = { spec: 'aimeat.install-bundle/1', name: 'Catalogue set', packages: [{ group_id: part.body.data.packageGroupId }], organisms: [], agents: [] };
    const set = await call('POST', '/v1/packages', op.token, {
        name: `${pkgName}-set`, visibility: 'public', catalog,
        components: [{ id: 'bundle', type: 'memory', label: 'Bundle', content: JSON.stringify(bundle) }],
    });
    assert(set.status === 201, `set: ${set.status} ${JSON.stringify(set.body?.error)}`);
    const pull = await call('POST', '/v1/federation/packages/pull', bob.token, { group_id: set.body.data.packageGroupId, repository: true });
    assert(pull.status === 201, `pull: ${pull.status} ${JSON.stringify(pull.body?.error)}`);
    const inst = await call('POST', `/v1/packages/${encodeURIComponent(pull.body.data.package.packageGroupId)}/install`, bob.token, {});
    assert(inst.status < 300 && inst.body.data?.set === true, `set install: ${inst.status} ${JSON.stringify(inst.body?.error ?? inst.body?.data).slice(0, 400)}`);
    const mine = await call('GET', `/v1/packages/${encodeURIComponent(`${pkgName}-part::${bob.name}`)}`, bob.token);
    assert(mine.status === 200 && mine.body.data?.upstream?.node === nodeId, `the part's copy: ${mine.status} ${JSON.stringify(mine.body?.data?.upstream ?? mine.body?.error)}`);
    // A set has no instance of its own; the catalogue reads its install record (it said "not installed").
    const cat = await call('GET', '/v1/package-catalogue?fresh=true', bob.token);
    const state = (cat.body.data.packages as Body[]).find(p => p.group_id === set.body.data.packageGroupId)?.state;
    assert(state?.set_installed === true && state.instance_id === null, `the set's state: ${JSON.stringify(state)}`);
});

// On a node that is its own repository the author's own Install pulled the group onto itself as a new
// private version, and everyone else's pull then answered 404 (package-pull.ts, 2026-12-04).
await test('OWN: the author pulling their own package is refused with 409 OWN_PACKAGE, and nothing is written over it', async () => {
    const before = await call('GET', `/v1/packages/${encodeURIComponent(groupId)}/versions`, op.token);
    const own = await call('POST', '/v1/federation/packages/pull', op.token, { group_id: groupId, repository: true });
    assert(own.status === 409 && own.body.error?.code === 'OWN_PACKAGE', `own pull: ${own.status} ${JSON.stringify(own.body?.error)}`);
    const after = await call('GET', `/v1/packages/${encodeURIComponent(groupId)}/versions`, op.token);
    const count = (r: { body: Body }) => (r.body.data?.versions ?? r.body.data ?? []).length;
    assert(count(after) === count(before), `versions: ${count(before)} → ${count(after)}`);
    const other = await call('POST', '/v1/federation/packages/pull', bob.token, { group_id: groupId, repository: true });
    // Bob pulled the newest version in the UPDATE tests above, so the pull reaches the source and finds nothing newer.
    assert(other.status === 200 && other.body.data?.reason === 'not_newer', `POSITIVE CONTROL, another person still reads it: ${other.status} ${JSON.stringify(other.body?.error ?? other.body?.data)}`);
});

// The picture route takes an entry and a number, never an address (catalogue-pictures.ts). The entry's
// one picture is on example.org, which answers no PNG, so the route reaches the fetch and says so.
await test('PICTURE: no sign-in needed; an unknown entry or number is 404, a named picture that is no PNG is 502', async () => {
    const enc = encodeURIComponent(groupId);
    const none = await call('GET', '/v1/package-catalogue/picture');
    assert(none.status === 400 && none.body.error?.code === 'VALIDATION_ERROR', `no params: ${none.status}`);
    const ghost = await call('GET', '/v1/package-catalogue/picture?group_id=ghost%3A%3Ax&n=0');
    const far = await call('GET', `/v1/package-catalogue/picture?group_id=${enc}&n=5`);
    assert(ghost.status === 404 && far.status === 404, `unknown: ${ghost.status} ${far.status}`);
    const named = await call('GET', `/v1/package-catalogue/picture?group_id=${enc}&n=0`);
    assert(named.status === 502 && /^PICTURE_/.test(named.body.error?.code ?? ''), `POSITIVE CONTROL, the named picture is fetched: ${named.status} ${JSON.stringify(named.body?.error)}`);
});

await setRepository([{ path: 'packages.repository_url', value: '' }]);
finish();

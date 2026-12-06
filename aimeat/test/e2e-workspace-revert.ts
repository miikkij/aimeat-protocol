/**
 * @file e2e-workspace-revert.ts
 * @description Tests "reopen a published record for editing": POST /v1/organisms/:id/revert copies a
 *   record's .latest back into .draft (the published .latest stays live), so the normal edit → publish
 *   flow applies. Covers the happy path (publish → revert → draft restored → edit → republish bumps the
 *   version) and the failure modes (409 when a draft already exists, 404 when nothing is published,
 *   403 for a non-member).
 * @version-history
 *   v1.0.0 — 2026-06-13 — Initial: revert-to-draft (feature-mqaos6v2).
 *   v1.1.0 — 2026-11-15 — Audit M112: the .latest value and version are read back unchanged after a revert.
 *   v1.2.0 — 2026-12-06 — Test 8: a record stored only under its bare key is reopened (the fallback
 *     revertRecordToDraft named and never reached).
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=workspace-revert

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }
async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    return { status: res.status, body: ct.includes('json') ? await res.json() as any : { _raw: await res.text() } };
}
import { ownerSignIn } from './helpers/owner-login.js';
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

console.log('\n=== AIMEAT Workspace Revert-to-Draft E2E ===\n');
let token = '', ownerName = '', orgId = '';
const WS = 'ws-rev1', NS = 'shared.tasks', root = () => `organism.${orgId}.w.${WS}`;

// Read the key set under a record's base prefix → which roles (draft/latest/version.N) exist.
async function rolesOf(instance: string): Promise<Set<string>> {
    const base = `${root()}.${NS}.${instance}`;
    const r = await json(`/v1/memory?prefix=${encodeURIComponent(base + '.')}&limit=200`, { headers: auth(token) });
    const items = (r.body?.data?.items ?? []) as Array<{ key: string }>;
    return new Set(items.map(it => it.key.slice(base.length + 1)));
}

await test('Setup: owner + org + workspace + a published record (t1 v1)', async () => {
    ownerName = 'revtest' + Date.now();
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: ownerName, display_name: 'Rev', password: 'Rev12345' }) });
    assert(reg.status === 201, `register: ${reg.status} ${JSON.stringify(reg.body)}`);
    const tk = await ownerSignIn(BASE, ownerName, 'Rev12345');
    token = tk.body.data.token;
    const o = await json('/v1/organisms', { method: 'POST', headers: auth(token), body: JSON.stringify({ name: 'Rev Org', type: 'project', join_policy: 'open', visibility: 'public' }) });
    orgId = o.body.data.organism.id;
    const manifest = { manifestVersion: '1.0', id: orgId, name: 'Rev', kind: 'project', status: 'active', objectTypes: [{ name: 'task', schemaRef: 'schema:task@1', namespace: NS, backing: 'memory', writeRole: 'member', cardinality: 'many', versioned: true, mode: 'records' }] };
    await json('/v1/memory', { method: 'POST', headers: auth(token), body: JSON.stringify({ key: `${root()}.meta.manifest`, value: manifest, visibility: 'private' }) });
    // Write a draft and publish it → draft consumed, .latest + .version.1 created.
    await json('/v1/memory', { method: 'POST', headers: auth(token), body: JSON.stringify({ key: `${root()}.${NS}.t1.draft`, value: { id: 't1', title: 'First' }, visibility: 'private' }) });
    const pub = await json(`/v1/organisms/${orgId}/publish`, { method: 'POST', headers: auth(token), body: JSON.stringify({ ws: WS, namespace: NS, id: 't1' }) });
    assert(pub.status === 200 && pub.body.data.version === 1, `publish v1: ${pub.status} ${JSON.stringify(pub.body)}`);
    const roles = await rolesOf('t1');
    assert(roles.has('latest') && roles.has('version.1') && !roles.has('draft'), `after publish: latest+version.1, no draft (got ${[...roles]})`);
});

await test('1. revert reopens the published record: .draft restored, .latest kept', async () => {
    const latestKey = `/v1/memory/${encodeURIComponent(`${root()}.${NS}.t1.latest`)}`;
    const before = await json(latestKey, { headers: auth(token) });
    const r = await json(`/v1/organisms/${orgId}/revert`, { method: 'POST', headers: auth(token), body: JSON.stringify({ ws: WS, namespace: NS, id: 't1' }) });
    assert(r.status === 200 && r.body.data?.reopened === true, `revert: ${r.status} ${JSON.stringify(r.body)}`);
    const roles = await rolesOf('t1');
    assert(roles.has('draft'), `draft restored (got ${[...roles]})`);
    assert(roles.has('latest') && roles.has('version.1'), `published version still live (got ${[...roles]})`);
    // The published value itself stays live, unchanged, while the draft is open (M112).
    const after = await json(latestKey, { headers: auth(token) });
    assert(after.status === 200 && after.body.data?.value?.title === 'First', `.latest value after revert: ${JSON.stringify(after.body?.data?.value)}`);
    assert(after.body.data.version === before.body.data.version, `.latest version changed: ${before.body.data.version} -> ${after.body.data.version}`);
});

await test('2. the restored draft holds the published content', async () => {
    const r = await json(`/v1/memory/${encodeURIComponent(`${root()}.${NS}.t1.draft`)}`, { headers: auth(token) });
    assert(r.status === 200 && r.body.data?.value?.title === 'First', `draft value = published value: ${JSON.stringify(r.body?.data?.value)}`);
});

await test('3. revert again is refused (409) while a draft exists', async () => {
    const r = await json(`/v1/organisms/${orgId}/revert`, { method: 'POST', headers: auth(token), body: JSON.stringify({ ws: WS, namespace: NS, id: 't1' }) });
    assert(r.status === 409, `expected 409 DRAFT_EXISTS, got ${r.status} ${JSON.stringify(r.body)}`);
});

await test('4. editing the reopened draft + republish bumps to v2', async () => {
    await json('/v1/memory', { method: 'POST', headers: auth(token), body: JSON.stringify({ key: `${root()}.${NS}.t1.draft`, value: { id: 't1', title: 'First (edited)' }, visibility: 'private' }) });
    const pub = await json(`/v1/organisms/${orgId}/publish`, { method: 'POST', headers: auth(token), body: JSON.stringify({ ws: WS, namespace: NS, id: 't1' }) });
    assert(pub.status === 200 && pub.body.data.version === 2, `republish v2: ${pub.status} ${JSON.stringify(pub.body)}`);
    const latest = await json(`/v1/memory/${encodeURIComponent(`${root()}.${NS}.t1.latest`)}`, { headers: auth(token) });
    assert(latest.body.data?.value?.title === 'First (edited)', `latest reflects the edit: ${JSON.stringify(latest.body?.data?.value)}`);
});

await test('5. revert with nothing published → 404', async () => {
    const r = await json(`/v1/organisms/${orgId}/revert`, { method: 'POST', headers: auth(token), body: JSON.stringify({ ws: WS, namespace: NS, id: 'does-not-exist' }) });
    assert(r.status === 404, `expected 404 NO_LATEST, got ${r.status} ${JSON.stringify(r.body)}`);
});

await test('6. a non-member cannot revert (403)', async () => {
    const other = ownerName + 'x';
    const reg2 = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: other, display_name: 'X', password: 'Rev12345' }) });
    const tk2 = await ownerSignIn(BASE, other, 'Rev12345');
    // First republish a draft so a fresh draft does not block — but a non-member is gated before that anyway.
    const r = await json(`/v1/organisms/${orgId}/revert`, { method: 'POST', headers: auth(tk2.body.data.token), body: JSON.stringify({ ws: WS, namespace: NS, id: 't1' }) });
    assert(r.status === 403, `expected 403, got ${r.status} ${JSON.stringify(r.body)}`);
    await json(`/v1/owners/${other}`, { method: 'DELETE', headers: auth(tk2.body.data.token) });
});

// A10 (E2E test-quality audit). Test 6 proves an OUTSIDER is refused, which reads as "revert's
// access rule is covered" and is not the same question: organism membership is not workspace access.
// Revert READS the published record and writes its whole value back as a `.draft` the caller then
// owns, so a member with no grant on this workspace could pull its contents out one call at a time
// while the record list for the same workspace answered them 404. This organism's join_policy is
// `open`, so the member below is exactly what an ordinary joiner gets: membership, no workspace role.
// Against the pre-fix source this test fails with 200 and the reopened draft in the member's hands.
await test('7. an organism member with no workspace grant cannot revert', async () => {
    const joiner = ownerName + 'j';
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: joiner, display_name: 'J', password: 'Rev12345' }) });
    assert(reg.status === 201, `joiner register: ${reg.status} ${JSON.stringify(reg.body)}`);
    const tk = await ownerSignIn(BASE, joiner, 'Rev12345');
    const jToken = tk.body.data.token;
    assert(typeof jToken === 'string' && jToken.length > 0, 'joiner token');

    const joined = await json(`/v1/organisms/${orgId}/join`, { method: 'POST', headers: auth(jToken), body: JSON.stringify({}) });
    assert(joined.status === 200 || joined.status === 201, `join expected 2xx, got ${joined.status} ${JSON.stringify(joined.body)}`);

    // Pin the door that is known to be closed, so the revert assertion is measured against what this
    // member may actually see rather than against an assumption.
    const listed = await json(`/v1/organisms/${orgId}/workspace/records?ws=${WS}&namespace=${NS}`, { headers: auth(jToken) });
    assert(listed.status === 404 || listed.status === 403,
        `a member with no workspace grant should not read the records, got ${listed.status} ${JSON.stringify(listed.body).slice(0, 200)}`);

    const r = await json(`/v1/organisms/${orgId}/revert`, { method: 'POST', headers: auth(jToken), body: JSON.stringify({ ws: WS, namespace: NS, id: 't1' }) });
    assert(r.status === 404, `member without a workspace grant reverting expected 404, got ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);

    // No draft was created, and none of the record's content reached the joiner.
    const roles = await rolesOf('t1');
    assert(!roles.has('draft'), `a refused revert must not create a draft (got ${[...roles]})`);
    const own = await json(`/v1/memory?prefix=${encodeURIComponent(root() + '.' + NS + '.')}&limit=50`, { headers: auth(jToken) });
    const leaked = ((own.body?.data?.items ?? []) as Array<{ key: string }>).length;
    assert(leaked === 0, `the joiner holds ${leaked} record(s) of a workspace they cannot read`);

    // The creator still reverts their own workspace — the gate must cost the legitimate path nothing.
    const ok = await json(`/v1/organisms/${orgId}/revert`, { method: 'POST', headers: auth(token), body: JSON.stringify({ ws: WS, namespace: NS, id: 't1' }) });
    assert(ok.status === 200, `the creator's own revert expected 200, got ${ok.status} ${JSON.stringify(ok.body).slice(0, 200)}`);

    await json(`/v1/owners/${joiner}`, { method: 'DELETE', headers: auth(jToken) });
});

// A record written without a suffix has its published state under the bare key, which the workspace
// read shows when there is no `.latest`. Reopen named that fallback and read only the keys under
// `<record>.`, so it answered 404 for such a record. Against the pre-fix source this test fails with 404.
await test('8. a record stored only under its bare key is reopened, and a second reopen is refused', async () => {
    const bare = `${root()}.${NS}.t2`;
    const w = await json('/v1/memory', { method: 'POST', headers: auth(token), body: JSON.stringify({ key: bare, value: { id: 't2', title: 'Bare' }, visibility: 'private' }) });
    assert(w.status === 200 || w.status === 201, `bare write: ${w.status} ${JSON.stringify(w.body).slice(0, 200)}`);
    const roles = await rolesOf('t2');
    assert(!roles.has('latest') && !roles.has('draft'), `only the bare key exists (got ${[...roles]})`);

    const r = await json(`/v1/organisms/${orgId}/revert`, { method: 'POST', headers: auth(token), body: JSON.stringify({ ws: WS, namespace: NS, id: 't2' }) });
    assert(r.status === 200 && r.body.data?.reopened === true, `revert of a bare-key record: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    const draft = await json(`/v1/memory/${encodeURIComponent(`${bare}.draft`)}`, { headers: auth(token) });
    assert(draft.status === 200 && draft.body.data?.value?.title === 'Bare', `draft holds the bare value: ${JSON.stringify(draft.body?.data?.value)}`);
    const kept = await json(`/v1/memory/${encodeURIComponent(bare)}`, { headers: auth(token) });
    assert(kept.status === 200 && kept.body.data?.value?.title === 'Bare', `the bare key stays: ${kept.status}`);

    const again = await json(`/v1/organisms/${orgId}/revert`, { method: 'POST', headers: auth(token), body: JSON.stringify({ ws: WS, namespace: NS, id: 't2' }) });
    assert(again.status === 409, `second revert expected 409 DRAFT_EXISTS, got ${again.status} ${JSON.stringify(again.body).slice(0, 200)}`);
});

await test('Cleanup', async () => { await json(`/v1/owners/${ownerName}`, { method: 'DELETE', headers: auth(token) }); });

console.log(`\n=== Workspace Revert: ${passed} passed, ${failed} failed ===\n`);
if (failed > 0) process.exit(1);

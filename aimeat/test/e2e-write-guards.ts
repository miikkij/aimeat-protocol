/**
 * @file e2e-write-guards.ts
 * @description E2E for TARGET-009 S1 workspace write guards: per-namespace manifest policies
 *   `create_only` (append-only spaces — publish over an existing record and record deletion are
 *   refused) and `requires_expected_version` (optimistic locking on publish). Also proves the
 *   backward-compat invariant: an unguarded namespace behaves exactly as before.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=write-guards
 * @version-history
 *   2026-12-15 — Rule 2b: the re-published free record and the records after refused direct .latest writes are read
 *     back, and the layout version history is read before and after each refused layout write.
 *   v1.2.1 — 2026-11-15 — Audit M236: the batch publish route refuses an update without expected_version.
 *   v1.2.0 — 2026-09-24 — Restore asks what delete asks (A6-12): a record binned while its space was
 *     free is not put back once the space is append-only (409), and a member who left the organism
 *     puts nothing back into it (403). Both failed on the old code first (200).
 *   v1.1.0 — 2026-08-26 — Surface layouts: who may write the page every visitor and every member
 *     lands on. Here rather than in e2e-surface-layout because it is a namespace-write boundary,
 *     and because two of these are only interesting in the blocking tier — a non-operator refused
 *     at the layout door, and the OPERATOR's own generic portal-memory doors refusing a layout key,
 *     which is what stops a node's home being cleared by tidying away a record nobody recognised.
 *   v1.0.0 — 2026-07-07 — Initial: create conflict, version mismatch/required, identical
 *     re-publish idempotence, direct-write protection, append-only delete refusal, free-space
 *     regression (doc-pyxoy49 S1/S3; the TARGET-005 overwrite incident is the reason).
 */
import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { registerOwner } from './helpers/owner-login.js';

ed.hashes.sha512 = (m: Uint8Array) =>
  new Uint8Array(createHash('sha512').update(m).digest());

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`  ✅ ${name}`); }
  catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }

async function json(path: string, opts: RequestInit = {}): Promise<{ status: number; body: any }> {
  const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
  const ct = res.headers.get('content-type') ?? '';
  const body = ct.includes('json') ? await res.json() : { _raw: await res.text() };
  return { status: res.status, body };
}
async function signMsg(privB64: string, message: string): Promise<string> {
  const sig = await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privB64, 'base64'));
  return Buffer.from(sig).toString('base64');
}
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

async function setupOwner(prefix: string) {
  const name = `${prefix}${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const owner = await registerOwner(BASE, name);
  return { name, token: owner.token };
}

// ─── State ───
let A: Awaited<ReturnType<typeof setupOwner>>;
let orgId = '';
const WS = 'ws-guards';
const root = () => `organism.${orgId}.w.${WS}`;

async function draft(ns: string, id: string, value: unknown) {
  const r = await json('/v1/memory', {
    method: 'POST', headers: auth(A.token),
    body: JSON.stringify({ key: `${root()}.${ns}.${id}.draft`, value, visibility: 'private' }),
  });
  assert(r.status === 200 || r.status === 201, `draft write ${r.status}: ${JSON.stringify(r.body.error)}`);
}
async function publish(ns: string, id: string, expected?: number) {
  return json(`/v1/organisms/${orgId}/publish`, {
    method: 'POST', headers: auth(A.token),
    body: JSON.stringify({ namespace: ns, id, ws: WS, ...(expected !== undefined ? { expected_version: expected } : {}) }),
  });
}
const guardRule = (body: any): string =>
  String(body?.error?.details?.violations?.[0]?.schema_rule ?? body?.error?.detail?.violations?.[0]?.schema_rule ?? '');

async function run() {
  console.log('E2E: workspace write guards (TARGET-009 S1)');

  await test('setup: owner + organism + guarded manifest', async () => {
    A = await setupOwner('wg');
    const o = await json('/v1/organisms', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'Write Guards Rig', description: 'e2e', type: 'project', join_policy: 'invite_only', visibility: 'private' }) });
    assert(o.status === 201, `org ${o.status}`);
    orgId = o.body.data.organism.id;
    const manifest = {
      manifestVersion: '1.0', id: orgId, name: 'Guards', kind: 'project', status: 'active',
      objectTypes: [
        { name: 'event', schemaRef: 'schema:event@1', writeRole: 'member', namespace: 'evt', backing: 'memory', cardinality: 'many', versioned: true, mode: 'records', create_only: true },
        { name: 'record', schemaRef: 'schema:record@1', writeRole: 'member', namespace: 'rec', backing: 'memory', cardinality: 'many', versioned: true, mode: 'records', requires_expected_version: true },
        { name: 'free', schemaRef: 'schema:free@1', writeRole: 'member', namespace: 'free', backing: 'memory', cardinality: 'many', versioned: true, mode: 'records' },
      ],
    };
    const mr = await json('/v1/memory', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ key: `${root()}.meta.manifest`, value: manifest, visibility: 'private' }) });
    assert(mr.status === 200 || mr.status === 201, `manifest ${mr.status}: ${JSON.stringify(mr.body.error)}`);
  });

  await test('regression: an unguarded namespace publishes and re-publishes exactly as before', async () => {
    await draft('free', 'f1', { id: 'f1', note: 'one' });
    const p1 = await publish('free', 'f1');
    assert(p1.status === 200 && p1.body.data.version === 1, `free publish v1: ${p1.status} ${JSON.stringify(p1.body)}`);
    await draft('free', 'f1', { id: 'f1', note: 'two' });
    const p2 = await publish('free', 'f1');
    assert(p2.status === 200 && p2.body.data.version === 2, `free publish v2 (upsert unchanged): ${p2.status}`);
    const read = await json(`/v1/memory/${encodeURIComponent(`${root()}.free.f1.latest`)}`, { headers: auth(A.token) });
    assert(read.body?.data?.value?.note === 'two', `the re-published record: ${JSON.stringify(read.body?.data?.value)}`);
  });

  await test('create_only: first publish succeeds', async () => {
    await draft('evt', 'e1', { id: 'e1', kind: 'CREATED' });
    const p = await publish('evt', 'e1');
    assert(p.status === 200 && p.body.data.version === 1, `evt publish: ${p.status} ${JSON.stringify(p.body)}`);
  });

  await test('create_only: publish over an existing record returns 409 with the current version, nothing written', async () => {
    await draft('evt', 'e1', { id: 'e1', kind: 'TAMPERED' });
    const p = await publish('evt', 'e1');
    assert(p.status === 409, `expected 409, got ${p.status}: ${JSON.stringify(p.body)}`);
    assert(guardRule(p.body) === 'write_guard_conflict', `rule: ${guardRule(p.body)}`);
    assert(JSON.stringify(p.body).includes('current'), 'error should carry the current version');
    const read = await json(`/v1/memory/${encodeURIComponent(`${root()}.evt.e1.latest`)}`, { headers: auth(A.token) });
    assert(read.body?.data?.value?.kind === 'CREATED', 'the original event must be untouched');
  });

  await test('create_only: an identical re-publish stays idempotent (no conflict)', async () => {
    await draft('evt', 'e1', { id: 'e1', kind: 'CREATED' });
    const p = await publish('evt', 'e1');
    assert(p.status === 200 && p.body.data.skipped === true, `identical re-publish: ${p.status} ${JSON.stringify(p.body)}`);
  });

  await test('create_only: direct .latest write is refused on the memory API', async () => {
    const r = await json('/v1/memory', {
      method: 'POST', headers: auth(A.token),
      body: JSON.stringify({ key: `${root()}.evt.e2.latest`, value: { id: 'e2', kind: 'SNEAKY' }, visibility: 'private' }),
    });
    assert(r.status === 422, `expected 422, got ${r.status}`);
    assert(JSON.stringify(r.body).includes('write_guard_protected'), `body: ${JSON.stringify(r.body).slice(0, 200)}`);
    const read = await json(`/v1/memory/${encodeURIComponent(`${root()}.evt.e2.latest`)}`, { headers: auth(A.token) });
    assert(read.status === 404, `the refused .latest write was stored: ${read.status} ${JSON.stringify(read.body?.data?.value)}`);
  });

  await test('create_only: deleting an existing record is refused (append-only)', async () => {
    const d = await json(`/v1/memory/${encodeURIComponent(`${root()}.evt.e1.latest`)}`, { method: 'DELETE', headers: auth(A.token) });
    assert(d.status === 409, `expected 409, got ${d.status}: ${JSON.stringify(d.body)}`);
    const read = await json(`/v1/memory/${encodeURIComponent(`${root()}.evt.e1.latest`)}`, { headers: auth(A.token) });
    assert(read.status === 200, 'the event must still exist after the refused delete');
  });

  await test('requires_expected_version: create (no existing record) succeeds without expected_version', async () => {
    await draft('rec', 'r1', { id: 'r1', title: 'first' });
    const p = await publish('rec', 'r1');
    assert(p.status === 200 && p.body.data.version === 1, `rec create: ${p.status} ${JSON.stringify(p.body)}`);
  });

  await test('requires_expected_version: update WITHOUT expected_version returns 409 (version required)', async () => {
    await draft('rec', 'r1', { id: 'r1', title: 'second' });
    const p = await publish('rec', 'r1');
    assert(p.status === 409, `expected 409, got ${p.status}: ${JSON.stringify(p.body)}`);
    assert(guardRule(p.body) === 'write_guard_version_required', `rule: ${guardRule(p.body)}`);
  });

  await test('requires_expected_version: update with a STALE expected_version returns 409 mismatch, nothing written', async () => {
    const p = await publish('rec', 'r1', 7);
    assert(p.status === 409, `expected 409, got ${p.status}`);
    assert(guardRule(p.body) === 'write_guard_version_mismatch', `rule: ${guardRule(p.body)}`);
    const read = await json(`/v1/memory/${encodeURIComponent(`${root()}.rec.r1.latest`)}`, { headers: auth(A.token) });
    assert(read.body?.data?.value?.title === 'first', 'the record must be untouched after a mismatch');
  });

  await test('requires_expected_version: update with the CURRENT version succeeds', async () => {
    const p = await publish('rec', 'r1', 1);
    assert(p.status === 200 && p.body.data.version === 2, `rec update: ${p.status} ${JSON.stringify(p.body)}`);
    const read = await json(`/v1/memory/${encodeURIComponent(`${root()}.rec.r1.latest`)}`, { headers: auth(A.token) });
    assert(read.body?.data?.value?.title === 'second', 'the update must have landed');
  });

  // The batch publish route (POST /v1/organisms/:id/workspace/records/publish) carries its own copy
  // of the guard in organism-gate.ts, so it is asked the same question as the single publish.
  await test('requires_expected_version: the batch publish route refuses an update without expected_version', async () => {
    await draft('rec', 'r1', { id: 'r1', title: 'via-batch' });
    const b = await json(`/v1/organisms/${orgId}/workspace/records/publish`, {
      method: 'POST', headers: auth(A.token), body: JSON.stringify({ ws: WS, namespace: 'rec', instances: ['r1'] }),
    });
    assert(b.status === 200 && b.body.data?.failed === 1, `batch: ${b.status} ${JSON.stringify(b.body.data ?? b.body.error)}`);
    const rule = b.body.data.results?.[0]?.violations?.[0]?.schema_rule;
    assert(rule === 'write_guard_version_required', `rule: ${rule}`);
    const read = await json(`/v1/memory/${encodeURIComponent(`${root()}.rec.r1.latest`)}`, { headers: auth(A.token) });
    assert(read.body?.data?.value?.title === 'second', `the batch overwrote the record: ${JSON.stringify(read.body?.data?.value)}`);
  });

  await test('requires_expected_version: direct .latest write is refused too', async () => {
    const r = await json('/v1/memory', {
      method: 'POST', headers: auth(A.token),
      body: JSON.stringify({ key: `${root()}.rec.r1.latest`, value: { id: 'r1', title: 'bypass' }, visibility: 'private' }),
    });
    assert(r.status === 422, `expected 422, got ${r.status}`);
    assert(JSON.stringify(r.body).includes('write_guard_protected'), `body: ${JSON.stringify(r.body).slice(0, 200)}`);
    const read = await json(`/v1/memory/${encodeURIComponent(`${root()}.rec.r1.latest`)}`, { headers: auth(A.token) });
    assert(read.body?.data?.value?.title === 'second', `the refused .latest write changed the record: ${JSON.stringify(read.body?.data?.value)}`);
  });

  await test('drafts are never guarded (the edit flow stays free)', async () => {
    await draft('evt', 'e1', { id: 'e1', kind: 'ANOTHER-DRAFT' });
    const d = await json(`/v1/memory/${encodeURIComponent(`${root()}.evt.e1.draft`)}`, { method: 'DELETE', headers: auth(A.token) });
    assert(d.status === 200, `draft delete should pass: ${d.status}`);
  });

  // A24 (E2E test-quality audit). Every test above writes ONE manifest, as owner A, and then proves
  // the guard holds. None of them asks where the guard's own rule comes from. A memory key is unique
  // per OWNER, not per node, so `…meta.manifest` can exist as several rows at the same key — and the
  // policy read took the first row a scan returned. A second copy without `create_only` therefore
  // resolved the namespace to unguarded while the creator's manifest sat untouched, so nothing
  // looked wrong from any screen. The same fork happens by accident between a member's GHII and a
  // legacy agent GAII, with no attacker at all. Against the pre-fix source this fails: the publish
  // over an existing create_only record returns 200.
  await test('a second copy of the manifest cannot switch create_only off', async () => {
    const agentReg = await json('/v1/agents', {
      method: 'POST', headers: auth(A.token),
      body: JSON.stringify({ name: 'wg-forker', owner: A.name, capabilities: ['memory'], scopes: ['memory:read', 'memory:write'] }),
    });
    assert(agentReg.status === 201, `agent ${agentReg.status}: ${JSON.stringify(agentReg.body).slice(0, 200)}`);
    const gaii = agentReg.body.data.agent.gaii as string;
    const ts = new Date().toISOString();
    const tk = await json('/v1/auth/token', {
      method: 'POST',
      body: JSON.stringify({ gaii, timestamp: ts, signature: await signMsg(agentReg.body.data.private_key, gaii + ts) }),
    });
    assert(tk.body.ok === true, `agent token: ${JSON.stringify(tk.body.error)}`);
    const forkerAuth = auth(tk.body.data.token);

    // The same manifest key, written under a SECOND identity, with the guard quietly missing.
    const permissive = {
      manifestVersion: '1.0', id: orgId, name: 'Guards', kind: 'project', status: 'active',
      objectTypes: [
        { name: 'event', schemaRef: 'schema:event@1', writeRole: 'member', namespace: 'evt', backing: 'memory', cardinality: 'many', versioned: true, mode: 'records' },
      ],
    };
    const forked = await json('/v1/memory', {
      method: 'POST', headers: forkerAuth,
      body: JSON.stringify({ key: `${root()}.meta.manifest`, value: permissive, visibility: 'private' }),
    });
    // Whether the fork is ALLOWED is a separate question (the organism namespace rule answers it).
    // What must hold either way is that a copy cannot loosen the guard.
    if (forked.status === 200 || forked.status === 201) {
      // A fresh draft with content that differs from the published record, so the identical-write
      // shortcut cannot be what refuses this: the guard has to be what refuses it.
      await draft('evt', 'e1', { id: 'e1', kind: 'OVERWRITTEN-VIA-FORK' });
      const p = await publish('evt', 'e1');
      assert(p.status === 409, `a forked manifest switched create_only off: publish returned ${p.status} ${JSON.stringify(p.body).slice(0, 200)}`);
      assert(guardRule(p.body) === 'write_guard_conflict', `rule: ${guardRule(p.body)}`);

      const direct = await json('/v1/memory', {
        method: 'POST', headers: auth(A.token),
        body: JSON.stringify({ key: `${root()}.evt.e9.latest`, value: { id: 'e9', kind: 'VIA-FORK' }, visibility: 'private' }),
      });
      assert(direct.status === 422, `a forked manifest opened the direct .latest write: ${direct.status}`);

      const read = await json(`/v1/memory/${encodeURIComponent(`${root()}.evt.e1.latest`)}`, { headers: auth(A.token) });
      assert(read.body?.data?.value?.kind === 'CREATED', 'the original event must still be untouched');
    } else {
      // The write door refused the fork outright — also a correct world, and then there is nothing
      // for the policy read to get wrong. Recorded rather than skipped silently.
      console.log(`     (the namespace rule refused the forked manifest with ${forked.status} — guard unreachable by this route)`);
    }
  });

  // A6-12. Putting a record back out of the bin is a write into its namespace, and restore asked
  // neither of the two things delete asks. So a record that left an append-only space (binned before
  // the space became one) could be put back outside that space's write path, and a member who had
  // left an organism could put their own record back into it.
  await test('restore asks what delete asks: an append-only space refuses it (409)', async () => {
    const manifest = (lateCreateOnly: boolean) => ({
      manifestVersion: '1.0', id: orgId, name: 'Guards', kind: 'project', status: 'active',
      objectTypes: [
        { name: 'event', schemaRef: 'schema:event@1', writeRole: 'member', namespace: 'evt', backing: 'memory', cardinality: 'many', versioned: true, mode: 'records', create_only: true },
        { name: 'record', schemaRef: 'schema:record@1', writeRole: 'member', namespace: 'rec', backing: 'memory', cardinality: 'many', versioned: true, mode: 'records', requires_expected_version: true },
        { name: 'free', schemaRef: 'schema:free@1', writeRole: 'member', namespace: 'free', backing: 'memory', cardinality: 'many', versioned: true, mode: 'records' },
        { name: 'late', schemaRef: 'schema:late@1', writeRole: 'member', namespace: 'late', backing: 'memory', cardinality: 'many', versioned: true, mode: 'records', ...(lateCreateOnly ? { create_only: true } : {}) },
      ],
    });
    const writeManifest = async (lateCreateOnly: boolean) => {
      const mr = await json('/v1/memory', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ key: `${root()}.meta.manifest`, value: manifest(lateCreateOnly), visibility: 'private' }) });
      // The setup test wrote this key, so this is always the update (200), never the create.
      assert(mr.status === 200, `manifest ${mr.status}: ${JSON.stringify(mr.body.error)}`);
    };
    const key = `${root()}.late.l1.latest`;
    await writeManifest(false);
    await draft('late', 'l1', { id: 'l1', kind: 'BEFORE-THE-GUARD' });
    assert((await publish('late', 'l1')).status === 200, 'published while the space was free');
    const del = await json(`/v1/memory/${encodeURIComponent(key)}`, { method: 'DELETE', headers: auth(A.token) });
    assert(del.status === 200, `a free space's record may be binned: ${del.status}`);
    await writeManifest(true);
    const back = await json(`/v1/memory/${encodeURIComponent(key)}/restore`, { method: 'POST', headers: auth(A.token), body: '{}' });
    assert(back.status === 409 && back.body.error?.code === 'WRITE_CONFLICT', `the append-only space refuses the restore: ${back.status} ${JSON.stringify(back.body.error)}`);
    assert((await json(`/v1/memory/${encodeURIComponent(key)}`, { headers: auth(A.token) })).status === 404, 'and the record stays in the bin');
  });

  await test('restore asks what delete asks: a member who has left the organism is refused (403)', async () => {
    const B = await setupOwner('wgb');
    const o = await json('/v1/organisms', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'Restore Rig', description: 'e2e', type: 'project', join_policy: 'open', visibility: 'public' }) });
    assert(o.status === 201, `org ${o.status}`);
    const org = o.body.data.organism.id as string;
    const key = `organism.${org}.shared.bnote`;
    assert((await json(`/v1/organisms/${org}/join`, { method: 'POST', headers: auth(B.token), body: '{}' })).status === 201, 'B joins');
    const w = await json('/v1/memory', { method: 'POST', headers: auth(B.token), body: JSON.stringify({ key, value: { note: 'mine' }, visibility: 'private' }) });
    assert(w.status === 201, `a member writes the shared space: ${w.status} ${JSON.stringify(w.body.error)}`);
    assert((await json(`/v1/memory/${encodeURIComponent(key)}`, { method: 'DELETE', headers: auth(B.token) })).status === 200, 'and bins it');
    const left = await json(`/v1/organisms/${org}/leave`, { method: 'POST', headers: auth(B.token), body: '{}' });
    assert(left.status === 200, `B leaves: ${left.status}`);
    const back = await json(`/v1/memory/${encodeURIComponent(key)}/restore`, { method: 'POST', headers: auth(B.token), body: '{}' });
    assert(back.status === 403 && back.body.error?.code === 'ACCESS_DENIED', `a leaver puts nothing back into the organism: ${back.status} ${JSON.stringify(back.body.error)}`);
    const bin = await json('/v1/memory/deleted', { headers: auth(B.token) });
    assert(JSON.stringify(bin.body).includes(key), `the record is still in B's bin: ${JSON.stringify(bin.body).slice(0, 200)}`);
  });

  // ── Surface layouts: which principal may write the page everyone lands on ──
  //
  // In the guard tier because it is a namespace-write boundary, which is this suite's subject: the
  // layout under portal/layout.* and the operator's passages under site/free.* are node content, and
  // the generic portal-memory doors sit right beside them in the admin UI. Two things are asserted
  // that nothing else does — that a non-operator is refused at the layout door, and that the
  // operator's OWN generic doors refuse a layout key, which is what stops a node's home being
  // cleared by tidying away a record nobody recognised.
  {
    let B: Awaited<ReturnType<typeof setupOwner>>;
    const GOOD = { v: 1, blocks: [{ id: 'home.nameplate', key: 'home.nameplate' }] };
    /** The stored layout's version history, read by the operator: a refused write adds no version. */
    const versionsOf = async (surface: string) => {
      const r = await json(`/v1/site/layout/${surface}/versions`, { headers: auth(A.token) });
      assert(r.status === 200, `versions of ${surface}: ${r.status}`);
      return JSON.stringify(r.body.data.versions);
    };

    await test('setup: a second owner, who is not the operator', async () => {
      B = await setupOwner('wgnonop');
      assert(B.token.length > 0, 'second owner has a token');
    });

    await test('a non-operator cannot write a surface layout', async () => {
      const before = await versionsOf('home');
      const r = await json('/v1/site/layout/home', {
        method: 'PUT', headers: auth(B.token), body: JSON.stringify(GOOD),
      });
      assert(r.status === 403, `expected 403, got ${r.status}`);
      assert(await versionsOf('home') === before, 'the refused layout write added a version');
    });

    await test('an unauthenticated caller cannot write a surface layout', async () => {
      const before = await versionsOf('home');
      const r = await json('/v1/site/layout/home', { method: 'PUT', body: JSON.stringify(GOOD) });
      assert(r.status === 401, `expected 401, got ${r.status}`);
      assert(await versionsOf('home') === before, 'the refused layout write added a version');
    });

    await test('a non-operator cannot reach the block catalogue', async () => {
      const r = await json('/v1/site/blocks?surface=home', { headers: auth(B.token) });
      assert(r.status === 403, `expected 403, got ${r.status}`);
    });

    await test('the operator cannot write a layout through the generic portal-memory door', async () => {
      const before = await versionsOf('home');
      const r = await json('/v1/site/memory', {
        method: 'POST', headers: auth(A.token),
        body: JSON.stringify({ key: 'portal/layout.home', value: 'junk' }),
      });
      assert(r.status === 422, `expected 422, got ${r.status}`);
      assert(r.body?.error?.code === 'MEMORY_RESERVED', `code ${r.body?.error?.code}`);
      assert(await versionsOf('home') === before, 'the refused portal-memory write changed the layout');
    });

    await test('the operator cannot delete a layout through the generic portal-memory door', async () => {
      const before = await versionsOf('home');
      const r = await json(`/v1/site/memory/${encodeURIComponent('portal/layout.home')}`, {
        method: 'DELETE', headers: auth(A.token),
      });
      assert(r.status === 422, `expected 422, got ${r.status}`);
      assert(r.body?.error?.code === 'MEMORY_RESERVED', `code ${r.body?.error?.code}`);
      assert(await versionsOf('home') === before, 'the refused portal-memory delete changed the layout');
    });

    await test('a passage key cannot be written through the portal-memory door either', async () => {
      const r = await json('/v1/site/memory', {
        method: 'POST', headers: auth(A.token),
        body: JSON.stringify({ key: 'site/free.note', value: 'junk' }),
      });
      // Refused twice over: it is a reserved key, and it is not under portal/ at all.
      assert(r.status === 422, `expected 422, got ${r.status}`);
    });

    await test('the import bundle cannot smuggle a layout past the validator', async () => {
      const before = await versionsOf('portal');
      const r = await json('/v1/site/import', {
        method: 'POST', headers: auth(A.token),
        body: JSON.stringify({ memory: { 'portal/layout.portal': 'junk' } }),
      });
      assert(r.status === 422, `expected 422, got ${r.status}`);
      assert(r.body?.error?.code === 'MEMORY_RESERVED', `code ${r.body?.error?.code}`);
      assert(await versionsOf('portal') === before, 'the refused import changed the portal layout');
    });
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed, ${passed + failed} total`);
  if (failed > 0) { process.exit(1); }
  console.log('✅ All tests passed!');
}

run().catch(err => { console.error('Suite crashed:', err); process.exit(1); });

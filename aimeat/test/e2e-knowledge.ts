/**
 * @file e2e-knowledge.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Knowledge system E2E: package import and validation, the owner tab fold, sharing and
 *   cloning, reviews, organism-member consent resolution, contributed packages, the pacing amount's
 *   name, and the Federation switch of a package (a consent to everyone opens no private entry).
 * @version-history
 *   2026-11-28 — secaudit2026nov26: an organism share by a non-member is 403 NOT_MEMBER (F2); an inline
 *     private entry value is not read with the package (F4); a manifest written as memory naming an
 *     organism its writer is not in is 400 NOT_ORGANISM_MEMBER (F5); the export hands out no private
 *     record a public manifest line names (F7); an agent the publish gate asks about clones into
 *     private copies with 202 (F8); a malformed manifest over a plain record is 422 and the public
 *     catalogue still answers (F9). Each beside its happy path. A package shared with the organism
 *     stops opening for its members, and leaves their shared library, when its author leaves (F5, read time).
 *   2026-11-15 — Audit M031: a member contributing Owner-1's public package is 404 NOT_FOUND and the
 *     organism's list does not show it.
 *   2026-11-08 — The Federation switch: with the page's own consent granted, an unrelated signed-in
 *     account, its agent and the anonymous reader cannot read a private entry by its key; the public
 *     entry stays readable and the consent stays an active federation-reach grant (k1-federation).
 */
// Run: cd aimeat && pnpm exec tsx test/e2e-knowledge.ts
// Requires: server running on port 40251

import * as ed from '@noble/ed25519';
import { createHash, randomUUID } from 'node:crypto';
import { registerOwner, ownerSignIn } from './helpers/owner-login.js';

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

async function json(path: string, opts: RequestInit = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...opts.headers },
  });
  const ct = res.headers.get('content-type') ?? '';
  const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text(), _ct: ct };
  return { status: res.status, body, headers: res.headers };
}

async function signMsg(privateKeyB64: string, message: string): Promise<string> {
  const privKey = Buffer.from(privateKeyB64, 'base64');
  const sig = await ed.signAsync(new TextEncoder().encode(message), privKey);
  return Buffer.from(sig).toString('base64');
}

// ─── State ───
let ownerToken = '';
let ownerPrivKey = '';
let agentToken = '';
let agentPrivKey = '';
let agentGaii = '';
const ownerName = `knowledgetest${Date.now()}`;
const agentName = 'knowledgeagent';

// ─── Package IDs captured during tests ───
let firstPackageId = '';
let linkPackageId = '';

console.log('\n=== Knowledge System E2E Tests ===\n');

// ─── Setup: Register owner + agent ───
console.log('Setup — Register owner + agent');

await test('Register test owner', async () => {
  const owner = await registerOwner(BASE, ownerName);
  ownerPrivKey = owner.privateKey;
  assert(typeof ownerPrivKey === 'string' && ownerPrivKey.length > 0, 'got owner private key');
});

await test('Owner auth — sign + token', async () => {
  const { body } = await ownerSignIn(BASE, ownerName);
  assert(body.ok === true, `token ok: ${JSON.stringify(body.error)}`);
  ownerToken = body.data?.token;
  assert(typeof ownerToken === 'string', 'got owner token');
});

await test('Register test agent', async () => {
  const { status, body } = await json('/v1/agents', {
    method: 'POST',
    headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({
      name: agentName,
      owner: ownerName,
      capabilities: ['memory'],
      model: 'test-model',
    }),
  });
  assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
  agentGaii = body.data.agent.gaii;
  agentPrivKey = body.data.private_key;
  assert(typeof agentPrivKey === 'string', 'got agent private key');
});

await test('Agent auth — sign + token', async () => {
  const timestamp = new Date().toISOString();
  const message = agentGaii + timestamp;
  const signature = await signMsg(agentPrivKey, message);

  const { body } = await json('/v1/auth/token', {
    method: 'POST',
    body: JSON.stringify({ gaii: agentGaii, timestamp, signature }),
  });
  assert(body.ok === true, `agent token ok: ${JSON.stringify(body.error)}`);
  agentToken = body.data?.token;
  assert(typeof agentToken === 'string', 'got agent token');
});

// ─── Phase 1: Package Import ───
console.log('\nPhase 1: Package Import');

await test('Import a valid knowledge package', async () => {
  const { status, body } = await json('/v1/knowledge/import', {
    method: 'POST',
    headers: { Authorization: `Bearer ${agentToken}` },
    body: JSON.stringify({
      package: {
        type: 'knowledge-package',
        name: 'Test Research Package',
        version: '1.0.0',
        author: ownerName,
        content_type: 'research',
        tags: ['test', 'solar'],
        language: 'en',
        maturity: 'published',
        synthesis: { level: 'assisted', description: 'AI helped structure notes' },
        references: [{ url: 'https://example.com', title: 'Example', accessed: '2026-03-07', verified: false }],
        entries: [
          { key: 'findings', title: 'Main Findings', visibility: 'public' },
          { key: 'private-notes', title: 'Private Notes', visibility: 'private' },
        ],
        links: [],
        sharing: { catalog_listed: true, allow_clone: true, morsel_price: 0 },
      },
      entry_data: {
        findings: { title: 'Main Findings', summary: 'Test findings', findings: ['fact 1'] },
        'private-notes': { title: 'Private Notes', body: 'Secret stuff' },
      },
    }),
  });
  assert(status === 201, `Expected 201, got ${status}: ${JSON.stringify(body)}`);
  assert(body.data?.package_id, 'Missing package_id');
  assert(body.data?.entries_created === 2, `Expected 2 entries, got ${body.data?.entries_created}`);
  firstPackageId = body.data.package_id;
});

await test('GET /v1/knowledge/tab folds owner packages + consents', async () => {
  // Import a package as the OWNER so it lands under the owner GHII the composite reads.
  const imp = await json('/v1/knowledge/import', {
    method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({
      package: {
        type: 'knowledge-package', name: 'Owner Composite Pkg', version: '1.0.0', author: ownerName,
        content_type: 'research', tags: ['owner-composite'], language: 'en', maturity: 'published',
        synthesis: { level: 'assisted', description: 'x' }, references: [],
        entries: [{ key: 'e1', title: 'E1', visibility: 'public' }], links: [],
        sharing: { catalog_listed: false, allow_clone: false, morsel_price: 0 },
      },
      entry_data: { e1: { title: 'E1', body: 'x' } },
    }),
  });
  assert(imp.status === 201, `owner import ${imp.status}: ${JSON.stringify(imp.body)}`);
  const ownerPkgId = imp.body.data.package_id;

  const { status, body } = await json('/v1/knowledge/tab', { headers: { Authorization: `Bearer ${ownerToken}` } });
  assert(status === 200, `tab status ${status}: ${JSON.stringify(body)}`);
  const d = body.data;
  assert(Array.isArray(d.packages), 'packages is an array');
  assert(d.packages.some((p: any) => (p.value?.id === ownerPkgId) || (p.key || '').includes(ownerPkgId)),
    `owner package present in composite: ${JSON.stringify(d.packages.map((p: any) => p.key))}`);
  assert(Array.isArray(d.consents), 'consents is an array');
});

await test('Reject invalid package (missing required fields)', async () => {
  const { status } = await json('/v1/knowledge/import', {
    method: 'POST',
    headers: { Authorization: `Bearer ${agentToken}` },
    body: JSON.stringify({ package: { name: 'incomplete' } }),
  });
  assert(status === 400, `Expected 400, got ${status}`);
});

await test('Get package manifest by ID', async () => {
  const { status, body } = await json(`/v1/knowledge/${firstPackageId}`);
  assert(status === 200, `Expected 200, got ${status}: ${JSON.stringify(body)}`);
  assert(body.data?.package_id === firstPackageId, 'Package ID mismatch');
  assert(body.data?.manifest?.name === 'Test Research Package', 'Manifest name mismatch');
});

// ─── Phase 1: Memory Links ───
console.log('\nPhase 1: Memory Links');

await test('Create and list memory links', async () => {
  // Create a second package to link from
  const { body: pkg2 } = await json('/v1/knowledge/import', {
    method: 'POST',
    headers: { Authorization: `Bearer ${agentToken}` },
    body: JSON.stringify({
      package: {
        type: 'knowledge-package', name: 'Link Source', version: '1.0.0',
        author: ownerName, content_type: 'idea', tags: ['test'],
        language: 'en', maturity: 'draft',
        synthesis: { level: 'original', description: 'User created' },
        references: [], entries: [{ key: 'content', title: 'Content', visibility: 'public' }],
        links: [], sharing: { catalog_listed: false, allow_clone: false, morsel_price: 0 },
      },
      entry_data: { content: { title: 'Content', description: 'Test' } },
    }),
  });

  linkPackageId = pkg2.data.package_id;

  // Create a link
  const { status: linkStatus } = await json(`/v1/knowledge/${linkPackageId}/link`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${agentToken}` },
    body: JSON.stringify({
      target: `packages/${firstPackageId}/manifest`,
      relation: 'related-to',
      description: 'Test link between packages',
    }),
  });
  assert(linkStatus === 201, `Expected 201 for link, got ${linkStatus}`);

  // List links. The package is not listed, so its links are read by its owner's side only: the
  // anonymous caller gets 404, as for the package itself (plan doc-mvcn6c7e4e5q, V3.6).
  const { status: listStatus, body: listBody } = await json(`/v1/knowledge/${linkPackageId}/links`, {
    headers: { Authorization: `Bearer ${agentToken}` },
  });
  assert(listStatus === 200, `Expected 200 for list, got ${listStatus}`);
  assert(listBody.data.count >= 1, `Expected at least 1 link, got ${listBody.data.count}`);
  const { status: anonStatus } = await json(`/v1/knowledge/${linkPackageId}/links`);
  assert(anonStatus === 404, `Expected 404 for an anonymous read of an unlisted package's links, got ${anonStatus}`);
});

await test('Reject link with invalid relation', async () => {
  const { status } = await json(`/v1/knowledge/${linkPackageId}/link`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${agentToken}` },
    body: JSON.stringify({
      target: 'some/target',
      relation: 'invalid-relation',
      description: 'Should fail',
    }),
  });
  assert(status === 400, `Expected 400 for invalid relation, got ${status}`);
});

await test('Delete a link', async () => {
  const { status } = await json(`/v1/knowledge/${linkPackageId}/link`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${agentToken}` },
    body: JSON.stringify({ target: `packages/${firstPackageId}/manifest` }),
  });
  assert(status === 200, `Expected 200 for delete link, got ${status}`);

  // Verify link is gone
  const { body: listBody } = await json(`/v1/knowledge/${linkPackageId}/links`, {
    headers: { Authorization: `Bearer ${agentToken}` },
  });
  assert(listBody.data.count === 0, `Expected 0 links after delete, got ${listBody.data.count}`);
});

// ─── Phase 1: Prompt Templates ───
console.log('\nPhase 1: Prompt Templates');

await test('Retrieve human prompt template', async () => {
  const { status, body } = await json('/v1/templates/knowledge-packager-human', {
    headers: { Authorization: `Bearer ${agentToken}` },
  });
  // May be 404 if not seeded — acceptable for standalone test runs
  assert(status === 200 || status === 404, `Expected 200 or 404, got ${status}`);
  if (status === 200) {
    assert(typeof body.data.prompt === 'string', 'Expected prompt to be a string');
    assert(body.data.ghii, 'Expected ghii in response');
  }
});

await test('Retrieve agent prompt template', async () => {
  const { status, body } = await json('/v1/templates/knowledge-packager-agent', {
    headers: { Authorization: `Bearer ${agentToken}` },
  });
  assert(status === 200 || status === 404, `Expected 200 or 404, got ${status}`);
  if (status === 200) {
    assert(typeof body.data.prompt === 'string', 'Expected prompt to be a string');
    assert(body.data.gaii, 'Expected gaii in response');
  }
});

// ─── Phase 3: Discovery and Sharing ───
console.log('\nPhase 3: Discovery and Sharing');

let discoverablePackageId = '';

await test('Import a public package for discovery', async () => {
  const { status, body } = await json('/v1/knowledge/import', {
    method: 'POST',
    headers: { Authorization: `Bearer ${agentToken}` },
    body: JSON.stringify({
      package: {
        type: 'knowledge-package',
        name: 'Discoverable Package',
        version: '1.0.0',
        author: ownerName,
        content_type: 'research',
        tags: ['discovery-test'],
        language: 'en',
        maturity: 'published',
        synthesis: { level: 'original', description: 'Test' },
        references: [],
        entries: [{ key: 'data', title: 'Test Data', visibility: 'public' }],
        links: [],
        sharing: { catalog_listed: true, allow_clone: true, morsel_price: 0 },
      },
      entry_data: { data: { title: 'Test Data', summary: 'Discoverable content' } },
    }),
  });
  assert(status === 201, `Expected 201, got ${status}`);
  discoverablePackageId = body.data.package_id;
});

await test('Discover packages via catalogue', async () => {
  const { status, body } = await json('/v1/catalogue/knowledge?tags=discovery-test');
  assert(status === 200, `Expected 200, got ${status}`);
  assert(body.data?.packages?.length >= 1, 'Expected at least 1 package');
});

await test('Export a package', async () => {
  const { status, body } = await json(`/v1/knowledge/${discoverablePackageId}/export?format=json`);
  assert(status === 200, `Expected 200, got ${status}`);
  assert(body.aimeat_knowledge_package === true, 'Expected aimeat_knowledge_package flag');
  assert(body.exported_from?.package_id === discoverablePackageId, 'Expected correct package_id in export');
});

await test('Clone a package', async () => {
  const { status, body } = await json(`/v1/knowledge/${discoverablePackageId}/clone`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${agentToken}` },
    body: JSON.stringify({ target_prefix: 'my-clone' }),
  });
  assert(status === 201, `Expected 201, got ${status}: ${JSON.stringify(body)}`);
  assert(body.data?.cloned_package_id, 'Expected cloned_package_id');
  assert(body.data?.entries_cloned >= 1, 'Expected at least 1 cloned entry');
});

await test('Export hands out PUBLIC entries only — a private one stays behind', async () => {
  // Both the export and the clone tests use `discoverablePackageId`, which has ONE public entry and
  // nothing else, so the `.filter(e => e.visibility === 'public')` in routes/knowledge/sharing.ts is
  // never observed: drop it and both stay green. The FIRST package is the one that matters — it
  // carries a `private-notes` entry whose body is 'Secret stuff' AND allow_clone: true — and export
  // is unauthenticated, so that body would be anonymously downloadable.
  const { status, body } = await json(`/v1/knowledge/${firstPackageId}/export?format=json`);
  assert(status === 200, `Expected 200, got ${status}`);
  const text = JSON.stringify(body);
  assert(!text.includes('Secret stuff'),
    `the private entry's body was exported: ${text.slice(0, 300)}`);
  const keys = (body.package?.entries ?? body.entries ?? []).map((e: any) => e.key);
  assert(!keys.includes('private-notes'), `the private entry was listed: ${JSON.stringify(keys)}`);
  // The control: the public entry IS there, so the absence above is a filter and not an empty export.
  assert(keys.length > 0, `the export carries the public entries: ${JSON.stringify(keys)}`);
});

await test('Clone copies PUBLIC entries only — the private one is not carried across', async () => {
  const { status, body } = await json(`/v1/knowledge/${firstPackageId}/clone`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${agentToken}` },
    body: JSON.stringify({ target_prefix: 'private-probe-clone' }),
  });
  assert(status === 201, `Expected 201, got ${status}: ${JSON.stringify(body)}`);
  const clonedId = body.data?.cloned_package_id as string;
  assert(!!clonedId, 'Expected cloned_package_id');

  // Read the cloned ENTRY out of memory as the cloner, which is where the bytes actually land
  // (`packages/{id}/{name}` under the requester's namespace). A manifest read would depend on the
  // response shape and on the read door's own filtering; the key either exists or it does not.
  const carried = await json(`/v1/memory/${encodeURIComponent(`packages/${clonedId}/private-notes`)}`, {
    headers: { Authorization: `Bearer ${agentToken}` },
  });
  assert(carried.status !== 200,
    `the clone carried the private entry: ${JSON.stringify(carried.body?.data?.value)}`);
  assert(!JSON.stringify(carried.body ?? {}).includes('Secret stuff'),
    `and its body with it: ${JSON.stringify(carried.body).slice(0, 200)}`);

  // The control: the PUBLIC entry did land, so the absence above is the filter and not a clone that
  // copied nothing.
  const publicOne = await json(`/v1/memory/${encodeURIComponent(`packages/${clonedId}/findings`)}`, {
    headers: { Authorization: `Bearer ${agentToken}` },
  });
  assert(publicOne.status === 200, `the public entry was not cloned: ${publicOne.status}`);
  assert(body.data?.entries_cloned >= 1, `the public entries were cloned: ${body.data?.entries_cloned}`);
});

// ─── Phase 4: Quality and Moderation ───
console.log('\nPhase 4: Quality and Moderation');

await test('Get package reputation signals', async () => {
  const { status, body } = await json(`/v1/knowledge/${discoverablePackageId}/reputation`);
  assert(status === 200, `Expected 200, got ${status}`);
  assert(body.data?.clone_count !== undefined, 'Expected clone_count');
  assert(body.data?.flag_count !== undefined, 'Expected flag_count');
});

await test('Operator can list packages for review', async () => {
  const { status, body } = await json('/v1/admin/knowledge', {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assert(status === 200, `Expected 200, got ${status}: ${JSON.stringify(body)}`);
  assert(Array.isArray(body.data?.packages), 'Expected packages array');
});

await test('Operator can review a package', async () => {
  const { status, body } = await json(`/v1/admin/knowledge/${discoverablePackageId}/review`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({
      reason: 'routine_review',
      action: 'approve',
    }),
  });
  assert(status === 200, `Expected 200, got ${status}: ${JSON.stringify(body)}`);
  assert(body.data?.review_id, 'Expected review_id');
});

/** The ordinary owner registered below, kept for the review-read boundary that follows it. */
let plainToken = '';

await test('An ORDINARY owner cannot list or review packages node-wide', async () => {
  // Both moderation tests above use ownerToken, and that account is the first owner registered on the
  // cleared database — operator only by the bootstrap promotion. So no ordinary owner is ever refused:
  // delete requireRole('operator') from GET /v1/admin/knowledge and POST /v1/admin/knowledge/:id/review
  // and node-wide moderation opens to every account, with the suite green.
  const plainName = `knowplain${Date.now()}`;
  const reg = await json('/v1/ghii', {
    method: 'POST',
    body: JSON.stringify({ username: plainName, display_name: 'Plain Owner', password: 'Knowledge1234' }),
  });
  assert(reg.status === 201, `plain ghii ${reg.status}`);
  const tok = await ownerSignIn(BASE, plainName, 'Knowledge1234');
  plainToken = tok.body.data.token as string;

  const list = await json('/v1/admin/knowledge', { headers: { Authorization: `Bearer ${plainToken}` } });
  assert(list.status === 403, `a plain owner listed every package on the node: ${list.status}`);

  const review = await json(`/v1/admin/knowledge/${discoverablePackageId}/review`, {
    method: 'POST', headers: { Authorization: `Bearer ${plainToken}` },
    body: JSON.stringify({ reason: 'not_my_call', action: 'reject' }),
  });
  assert(review.status === 403, `a plain owner moderated somebody else's package: ${review.status}`);

  // And the refusal refused: the package still carries the operator's approve, not this rejection.
  const reviews = await json(`/v1/knowledge/${discoverablePackageId}/reviews`, {
    headers: { Authorization: `Bearer ${agentToken}` },
  });
  assert(!((reviews.body.data?.reviews ?? []) as any[]).some(r => r.action === 'reject'),
    `the refused review was recorded: ${JSON.stringify(reviews.body.data?.reviews)}`);
});

await test('Package owner can see operator reviews', async () => {
  const { status, body } = await json(`/v1/knowledge/${discoverablePackageId}/reviews`, {
    headers: { Authorization: `Bearer ${agentToken}` },
  });
  assert(status === 200, `Expected 200, got ${status}`);
  assert(body.data?.count >= 1, 'Expected at least 1 review');
  assert(body.data?.reviews[0]?.action === 'approve', 'Expected approve action');

  // …and NOBODY ELSE can. The door carried requireAuth() alone until 2026-09-04, so any signed-in
  // principal read the operator's moderation record — reason, action and the operator's own
  // wording — for ANY package id on the node, other people's included. The check is ownership
  // rather than a scope word, because a word would still have served every package to everyone
  // holding it. The plain owner registered above is a real second account, not a scope-stripped
  // version of this one, so what this asserts is the boundary and not a missing permission.
  const stranger = await json(`/v1/knowledge/${discoverablePackageId}/reviews`, {
    headers: { Authorization: `Bearer ${plainToken}` },
  });
  assert(stranger.status === 404, `another account read this package's moderation record: ${stranger.status}`);
  // The same answer a package that does not exist gets: whether one does is not this door's to tell.
  const missing = await json('/v1/knowledge/no-such-package-at-all/reviews', {
    headers: { Authorization: `Bearer ${plainToken}` },
  });
  assert(missing.status === 404 && missing.body.error?.code === stranger.body.error?.code,
    `the two 404s differ, which says the package exists: ${JSON.stringify(stranger.body.error)} vs ${JSON.stringify(missing.body.error)}`);
});

// ─── Phase 5: Organism-Member Consent Resolution (Fix 2) ───
// A consent grant with recipient "organism.{id}" must resolve for an ACTIVE member of
// that organism, and only for members. Uses a dot-keyed pattern (analysis.*) — the
// canonical consent pattern form that findMatchingConsents/consentMatchPattern supports.
console.log('\nPhase 5: Organism-Member Consent Resolution');

async function getToken(gaii: string, privKey: string): Promise<string> {
  const timestamp = new Date().toISOString();
  const signature = await signMsg(privKey, gaii + timestamp);
  const payload = { gaii, timestamp, signature };
  const { body } = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify(payload) });
  return body.data?.token;
}

async function makeOwnerAgent(name: string): Promise<{ owner: string; ownerToken: string; agentGaii: string; agentToken: string }> {
  const oToken = (await registerOwner(BASE, name)).token;
  const { body: aBody } = await json('/v1/agents', {
    method: 'POST',
    headers: { Authorization: `Bearer ${oToken}` },
    body: JSON.stringify({ name: 'orgagent', owner: name, capabilities: ['memory'], model: 'test-model' }),
  });
  const gaii = aBody.data.agent.gaii;
  const aToken = await getToken(gaii, aBody.data.private_key);
  return { owner: name, ownerToken: oToken, agentGaii: gaii, agentToken: aToken };
}

let organismId = '';
let member = { owner: '', ownerToken: '', agentGaii: '', agentToken: '' };
let nonMember = { owner: '', ownerToken: '', agentGaii: '', agentToken: '' };
const analysisKey = 'analysis.solar';

await test('Owner-1 agent creates an open organism', async () => {
  const { status, body } = await json('/v1/organisms', {
    method: 'POST',
    headers: { Authorization: `Bearer ${agentToken}` },
    body: JSON.stringify({ name: 'Knowledge Org', type: 'community', join_policy: 'open', visibility: 'public' }),
  });
  assert(status === 201, `Expected 201, got ${status}: ${JSON.stringify(body)}`);
  organismId = body.data.organism.id;
  assert(typeof organismId === 'string' && organismId.length > 0, 'got organism id');
});

await test('Register member + non-member owners/agents', async () => {
  member = await makeOwnerAgent(`korgmem${Date.now()}`);
  nonMember = await makeOwnerAgent(`korgnon${Date.now()}`);
  assert(member.agentToken && nonMember.agentToken, 'both have agent tokens');
});

await test('Member joins the organism (open policy)', async () => {
  const { status, body } = await json(`/v1/organisms/${organismId}/join`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${member.agentToken}` },
  });
  assert(status === 201, `Expected 201, got ${status}: ${JSON.stringify(body)}`);
  assert(body.data?.status === 'joined', `status: ${body.data?.status}`);
});

await test('Owner-1 grants consent to the organism (analysis.*)', async () => {
  const { status, body } = await json('/v1/consent', {
    method: 'POST',
    headers: { Authorization: `Bearer ${agentToken}` },
    body: JSON.stringify({
      data_pattern: 'analysis.*',
      recipient: `organism.${organismId}`,
      purpose: 'organism knowledge sharing',
      scope: 'private',
    }),
  });
  assert(status === 201, `Expected 201, got ${status}: ${JSON.stringify(body)}`);
});

await test('Owner-1 writes a private analysis.* memory', async () => {
  const { status, body } = await json('/v1/memory', {
    method: 'POST',
    headers: { Authorization: `Bearer ${agentToken}` },
    body: JSON.stringify({ key: analysisKey, value: { finding: 'solar output up 12%' }, visibility: 'private' }),
  });
  assert(status === 201, `Expected 201, got ${status}: ${JSON.stringify(body)}`);
});

await test('Active member reads owner-1 analysis.solar → 200', async () => {
  const { status, body } = await json(`/v1/memory/${encodeURIComponent(agentGaii)}/${encodeURIComponent(analysisKey)}`, {
    headers: { Authorization: `Bearer ${member.agentToken}` },
  });
  assert(status === 200, `Expected 200, got ${status}: ${JSON.stringify(body)}`);
  assert((body.data?.value as any)?.finding?.includes('solar'), 'got the analysis value');
});

await test('Non-member reads owner-1 analysis.solar → 403', async () => {
  const { status } = await json(`/v1/memory/${encodeURIComponent(agentGaii)}/${encodeURIComponent(analysisKey)}`, {
    headers: { Authorization: `Bearer ${nonMember.agentToken}` },
  });
  assert(status === 403, `Expected 403, got ${status}`);
});

await test('Non-member read is audited as a denial; allowed member read is NOT audited', async () => {
  const { status, body } = await json('/v1/consent/audit?days=1', {
    headers: { Authorization: `Bearer ${agentToken}` },
  });
  assert(status === 200, `Expected 200, got ${status}`);
  const entries = (body.data?.entries as any[]) ?? [];
  const allowed = entries.some(e => e.memory_key === analysisKey && e.allowed === true);
  const denied = entries.some(e => e.memory_key === analysisKey && e.allowed === false);
  // Policy: only denials + consent mutations are audited (allowed reads are not).
  assert(denied, `expected a denied audit entry for ${analysisKey} (non-member)`);
  assert(!allowed, `allowed reads should NOT be audited, but found one for ${analysisKey}`);
});

// ── G13: contributed knowledge package readable by a fellow organism member ──
// The contribute flow grants `packages/{id}/*` (a SLASH-keyed pattern). Before the
// slash-aware matcher fix this never matched `packages/{id}/manifest`, so contributed
// packages were unreadable even by members. Now it resolves via organism membership.
let contributedPkgId = '';

await test('Owner-1 imports a non-catalog (owner-visibility) package', async () => {
  const { status, body } = await json('/v1/knowledge/import', {
    method: 'POST',
    headers: { Authorization: `Bearer ${agentToken}` },
    body: JSON.stringify({
      package: {
        type: 'knowledge-package', name: 'Org Shared Pkg', version: '1.0.0',
        author: ownerName, content_type: 'research', tags: ['org-share'],
        language: 'en', maturity: 'published',
        synthesis: { level: 'original', description: 'member-only package' },
        references: [], entries: [{ key: 'data', title: 'Data', visibility: 'owner' }],
        links: [], sharing: { catalog_listed: false, allow_clone: false, morsel_price: 0 },
      },
      entry_data: { data: { title: 'Data', summary: 'org-only content' } },
    }),
  });
  assert(status === 201, `Expected 201, got ${status}: ${JSON.stringify(body)}`);
  contributedPkgId = body.data.package_id;
});

// Feature-list audit row 207: the reputation read had no visibility filter, so an unlisted package
// answered to anybody holding its id, and it named the last moderation review to everyone.
await test('Reputation: an unlisted package answers only to its owner, and the review only to the owner', async () => {
  const anon = await json(`/v1/knowledge/${contributedPkgId}/reputation`);
  assert(anon.status === 404, `an anonymous caller read an unlisted package's reputation: ${anon.status}`);
  const stranger = await json(`/v1/knowledge/${contributedPkgId}/reputation`, { headers: { Authorization: `Bearer ${plainToken}` } });
  assert(stranger.status === 404, `another account read an unlisted package's reputation: ${stranger.status}`);
  const own = await json(`/v1/knowledge/${contributedPkgId}/reputation`, { headers: { Authorization: `Bearer ${agentToken}` } });
  assert(own.status === 200, `the owner reads their own unlisted package's reputation: ${own.status}`);
  // The public package has a review (Phase 4): a stranger gets the signals and not the review.
  const pub = await json(`/v1/knowledge/${discoverablePackageId}/reputation`);
  assert(pub.status === 200 && pub.body.data?.last_review === null, `the review reached a stranger: ${JSON.stringify(pub.body.data?.last_review)}`);
  const pubOwn = await json(`/v1/knowledge/${discoverablePackageId}/reputation`, { headers: { Authorization: `Bearer ${agentToken}` } });
  assert(pubOwn.status === 200 && pubOwn.body.data?.last_review?.action === 'approve', `the owner sees the review: ${JSON.stringify(pubOwn.body.data?.last_review)}`);
});

await test('Owner-1 contributes the package to the organism', async () => {
  const { status, body } = await json(`/v1/knowledge/${contributedPkgId}/contribute`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${agentToken}` },
    body: JSON.stringify({ organism_id: organismId }),
  });
  assert(status === 201, `Expected 201, got ${status}: ${JSON.stringify(body)}`);
});

await test('A member cannot contribute Owner-1\'s public package as their own → 404 NOT_FOUND, not listed', async () => {
  // The package lookup is the caller's own scope: a public manifest of another account is not theirs.
  const { status, body } = await json(`/v1/knowledge/${discoverablePackageId}/contribute`, {
    method: 'POST', headers: { Authorization: `Bearer ${member.agentToken}` }, body: JSON.stringify({ organism_id: organismId }),
  });
  assert(status === 404 && body?.error?.code === 'NOT_FOUND', `member contributed another owner's package: ${status} ${JSON.stringify(body?.error ?? body?.data)}`);
  const list = await json(`/v1/knowledge/organism/${organismId}`, { headers: { Authorization: `Bearer ${member.agentToken}` } });
  assert(list.status === 200 && !JSON.stringify(list.body.data).includes(discoverablePackageId),
    `the refused contribution is listed: ${JSON.stringify(list.body.data).slice(0, 300)}`);
});

await test('Fellow organism member can read the contributed package manifest → 200', async () => {
  const key = `packages/${contributedPkgId}/manifest`;
  const { status, body } = await json(`/v1/memory/${encodeURIComponent(agentGaii)}/${encodeURIComponent(key)}`, {
    headers: { Authorization: `Bearer ${member.agentToken}` },
  });
  assert(status === 200, `Expected 200, got ${status}: ${JSON.stringify(body)}`);
});

await test('Non-member cannot read the contributed package manifest → 403', async () => {
  const key = `packages/${contributedPkgId}/manifest`;
  const { status } = await json(`/v1/memory/${encodeURIComponent(agentGaii)}/${encodeURIComponent(key)}`, {
    headers: { Authorization: `Bearer ${nonMember.agentToken}` },
  });
  assert(status === 403, `Expected 403, got ${status}`);
});

// ── secaudit2026oct31w2 round 10 (R-f-2026aug-organisms-workspaces-2): the two knowledge organism
// routes admit an ACTIVE member only, as every other organism gate does. An active member lists and
// contributes as before; an invited or banned owner is answered as a non-member.
await test('An active member lists the organism\'s contributed packages → 200 with the package', async () => {
  const { status, body } = await json(`/v1/knowledge/organism/${organismId}`, { headers: { Authorization: `Bearer ${member.agentToken}` } });
  assert(status === 200, `Expected 200, got ${status}: ${JSON.stringify(body?.error)}`);
  assert(JSON.stringify(body.data).includes(contributedPkgId), `the contributed package is listed: ${JSON.stringify(body.data).slice(0, 300)}`);
});

await test('An invited (not yet accepted) owner neither lists nor contributes → 403 NOT_MEMBER', async () => {
  const inv = await json(`/v1/organisms/${organismId}/invitations`, {
    method: 'POST', headers: { Authorization: `Bearer ${agentToken}` }, body: JSON.stringify({ invitee: nonMember.owner }),
  });
  assert(inv.status === 201, `invite ${inv.status}: ${JSON.stringify(inv.body?.error)}`);
  const list = await json(`/v1/knowledge/organism/${organismId}`, { headers: { Authorization: `Bearer ${nonMember.agentToken}` } });
  assert(list.status === 403 && list.body?.error?.code === 'NOT_MEMBER', `invited list: ${list.status} ${JSON.stringify(list.body?.error ?? list.body?.data).slice(0, 300)}`);
  const contribute = await json('/v1/knowledge/any-package/contribute', {
    method: 'POST', headers: { Authorization: `Bearer ${nonMember.agentToken}` }, body: JSON.stringify({ organism_id: organismId }),
  });
  assert(contribute.status === 403 && contribute.body?.error?.code === 'NOT_MEMBER', `invited contribute: ${contribute.status} ${JSON.stringify(contribute.body?.error)}`);
});

await test('A banned former member neither lists nor contributes → 403 NOT_MEMBER', async () => {
  const banned = await makeOwnerAgent(`korgban${Date.now()}`);
  const join = await json(`/v1/organisms/${organismId}/join`, { method: 'POST', headers: { Authorization: `Bearer ${banned.agentToken}` } });
  assert(join.status === 201, `join ${join.status}`);
  const before = await json(`/v1/knowledge/organism/${organismId}`, { headers: { Authorization: `Bearer ${banned.agentToken}` } });
  assert(before.status === 200, `an active member lists: ${before.status}`);
  const ban = await json(`/v1/organisms/${organismId}/members/${encodeURIComponent(banned.owner)}?ban=1`, { method: 'DELETE', headers: { Authorization: `Bearer ${agentToken}` } });
  assert(ban.status === 200, `ban ${ban.status}: ${JSON.stringify(ban.body?.error)}`);
  const list = await json(`/v1/knowledge/organism/${organismId}`, { headers: { Authorization: `Bearer ${banned.agentToken}` } });
  assert(list.status === 403 && list.body?.error?.code === 'NOT_MEMBER', `banned list: ${list.status} ${JSON.stringify(list.body?.error ?? list.body?.data).slice(0, 300)}`);
  const contribute = await json('/v1/knowledge/any-package/contribute', {
    method: 'POST', headers: { Authorization: `Bearer ${banned.agentToken}` }, body: JSON.stringify({ organism_id: organismId }),
  });
  assert(contribute.status === 403 && contribute.body?.error?.code === 'NOT_MEMBER', `banned contribute: ${contribute.status} ${JSON.stringify(contribute.body?.error)}`);
});

// ─── secaudit2026nov26: how a package's records are written and read (F2, F4, F5, F7, F8, F9) ───
console.log('\nPackage writes and reads (secaudit2026nov26)');

const nov26Pkg = (name: string, over: Record<string, unknown> = {}) => ({
  type: 'knowledge-package', name, version: '1.0.0', author: ownerName, content_type: 'research', tags: ['nov26'],
  language: 'en', synthesis: { level: 'original', description: 'nov26' },
  sharing: { catalog_listed: false, allow_clone: false, toll_morsels: 0 },
  entries: [{ key: 'e1', title: 'e1', visibility: 'private' }], ...over,
});

await test('F2: an import shares with an organism its member names; a caller outside it is 403 NOT_MEMBER and nothing is stored', async () => {
  const ok = await json('/v1/knowledge/import', {
    method: 'POST', headers: { Authorization: `Bearer ${agentToken}` },
    body: JSON.stringify({ package: nov26Pkg('nov26 F2 shared'), overrides: { organism_share: organismId } }),
  });
  assert(ok.status === 201, `a member's organism share: ${ok.status} ${JSON.stringify(ok.body?.error)}`);
  const listed = await json(`/v1/knowledge/organism/${organismId}`, { headers: { Authorization: `Bearer ${member.agentToken}` } });
  assert(JSON.stringify(listed.body.data).includes(ok.body.data.package_id), 'the shared package is listed in the organism');

  const planted = await json('/v1/knowledge/import', {
    method: 'POST', headers: { Authorization: `Bearer ${nonMember.agentToken}` },
    body: JSON.stringify({ package: nov26Pkg('nov26 F2 planted'), overrides: { organism_share: organismId } }),
  });
  assert(planted.status === 403 && planted.body?.error?.code === 'NOT_MEMBER', `a non-member shared into the organism: ${planted.status} ${JSON.stringify(planted.body?.error ?? planted.body?.data)}`);
  const own = await json('/v1/memory?prefix=packages/&tags=knowledge-package', { headers: { Authorization: `Bearer ${nonMember.agentToken}` } });
  assert(!JSON.stringify(own.body).includes('nov26 F2 planted'), `the refused package was stored: ${JSON.stringify(own.body).slice(0, 300)}`);
  const after = await json(`/v1/knowledge/organism/${organismId}`, { headers: { Authorization: `Bearer ${member.agentToken}` } });
  assert(!JSON.stringify(after.body.data).includes('nov26 F2 planted'), 'the refused package is not listed in the organism');
});

let nov26PrivateId = '';
await test('F4: an inline private entry value is stored in its record and read by its owner, and not with the package', async () => {
  const secret = `NOV26-F4-${Date.now()}`;
  const imp = await json('/v1/knowledge/import', {
    method: 'POST', headers: { Authorization: `Bearer ${agentToken}` },
    body: JSON.stringify({ package: nov26Pkg('nov26 F4 listed', {
      sharing: { catalog_listed: true, allow_clone: true, toll_morsels: 0 },
      entries: [{ key: 'open', title: 'open', visibility: 'public', value: { text: 'nov26 public' } }, { key: 'kept', title: 'kept', visibility: 'private', value: { text: secret } }],
    }) }),
  });
  assert(imp.status === 201, `import ${imp.status}: ${JSON.stringify(imp.body?.error)}`);
  nov26PrivateId = imp.body.data.package_id;
  const own = await json(`/v1/memory/${encodeURIComponent(`packages/${nov26PrivateId}/kept`)}`, { headers: { Authorization: `Bearer ${agentToken}` } });
  assert(own.status === 200 && JSON.stringify(own.body.data?.value).includes(secret), `the owner reads the private entry: ${own.status}`);
  const anon = await json(`/v1/knowledge/${nov26PrivateId}`);
  assert(anon.status === 200 && !JSON.stringify(anon.body).includes(secret), `the package read carried the private entry: ${JSON.stringify(anon.body).slice(0, 300)}`);
  const ex = await json(`/v1/knowledge/${nov26PrivateId}/export`);
  assert(ex.status === 200 && !JSON.stringify(ex.body).includes(secret), 'the export carried the private entry');
  assert(JSON.stringify(ex.body.entry_data).includes('nov26 public'), `the public entry is exported: ${JSON.stringify(ex.body.entry_data)}`);
});

await test('F5: a manifest written as memory names an organism its member writes; another account is 400 NOT_ORGANISM_MEMBER', async () => {
  const shared = (id: string) => ({
    key: `packages/${id}/manifest`, visibility: 'owner', tags: ['knowledge-package', 'research'],
    value: nov26Pkg('nov26 F5', { sharing: { catalog_listed: false, allow_clone: false, toll_morsels: 0, audience: `organism:${organismId}` }, entries: [{ key: `packages/${id}/e1`, title: 'e1', visibility: 'private' }] }),
  });
  const mine = await json('/v1/memory', { method: 'POST', headers: { Authorization: `Bearer ${member.agentToken}` }, body: JSON.stringify(shared(randomUUID())) });
  assert(mine.status === 201, `a member's manifest naming the organism: ${mine.status} ${JSON.stringify(mine.body?.error)}`);
  const planted = await json('/v1/memory', { method: 'POST', headers: { Authorization: `Bearer ${plainToken}` }, body: JSON.stringify(shared(randomUUID())) });
  assert(planted.status === 400 && planted.body?.error?.code === 'NOT_ORGANISM_MEMBER', `a non-member named the organism: ${planted.status} ${JSON.stringify(planted.body?.error ?? planted.body?.data)}`);
});

await test('F5: a package shared with the organism shows to its members while its author is a member, and not after the author leaves', async () => {
  const leaver = await makeOwnerAgent(`korgleave${Date.now()}`);
  const join = await json(`/v1/organisms/${organismId}/join`, { method: 'POST', headers: { Authorization: `Bearer ${leaver.agentToken}` } });
  assert(join.status === 201, `join ${join.status}`);
  const id = randomUUID();
  const w = await json('/v1/memory', {
    method: 'POST', headers: { Authorization: `Bearer ${leaver.agentToken}` },
    body: JSON.stringify({ key: `packages/${id}/manifest`, visibility: 'owner', tags: ['knowledge-package', 'research'],
      value: nov26Pkg('nov26 F5 leaver', { sharing: { catalog_listed: false, allow_clone: false, toll_morsels: 0, audience: `organism:${organismId}` }, entries: [{ key: `packages/${id}/e1`, title: 'e1', visibility: 'private' }] }) }),
  });
  assert(w.status === 201, `the member's manifest: ${w.status} ${JSON.stringify(w.body?.error)}`);
  const read = await json(`/v1/knowledge/${id}`, { headers: { Authorization: `Bearer ${member.agentToken}` } });
  assert(read.status === 200, `a fellow member reads the shared package: ${read.status}`);
  const lib = await json('/v1/catalogue/knowledge?reach=shared', { headers: { Authorization: `Bearer ${member.agentToken}` } });
  assert(lib.status === 200 && JSON.stringify(lib.body.data).includes(id), `the shared library lists it: ${lib.status}`);

  const leave = await json(`/v1/organisms/${organismId}/leave`, { method: 'POST', headers: { Authorization: `Bearer ${leaver.ownerToken}` } });
  assert(leave.status === 200, `leave ${leave.status}: ${JSON.stringify(leave.body?.error)}`);
  const after = await json(`/v1/knowledge/${id}`, { headers: { Authorization: `Bearer ${member.agentToken}` } });
  assert(after.status === 404, `the package of a member who left still opens for the organism: ${after.status}`);
  const libAfter = await json('/v1/catalogue/knowledge?reach=shared', { headers: { Authorization: `Bearer ${member.agentToken}` } });
  assert(libAfter.status === 200 && !JSON.stringify(libAfter.body.data).includes(id), 'the package of a member who left is still in the shared library');
  const own = await json(`/v1/knowledge/${id}`, { headers: { Authorization: `Bearer ${leaver.agentToken}` } });
  assert(own.status === 200, `the author reads their own package: ${own.status}`);
});

await test('F7: the export hands out no private record a public manifest line names', async () => {
  const secret = `NOV26-F7-${Date.now()}`;
  const w = await json('/v1/memory', { method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` }, body: JSON.stringify({ key: 'nov26.f7.secret', value: { text: secret }, visibility: 'private' }) });
  assert(w.status === 201, `private record ${w.status}`);
  const id = randomUUID();
  const m = await json('/v1/memory', {
    method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ key: `packages/${id}/manifest`, visibility: 'public', tags: ['knowledge-package', 'research'],
      value: nov26Pkg('nov26 F7', { sharing: { catalog_listed: true, allow_clone: true, toll_morsels: 0 }, entries: [{ key: 'nov26.f7.secret', title: 'x', visibility: 'public' }] }) }),
  });
  assert(m.status === 201, `manifest ${m.status}: ${JSON.stringify(m.body?.error)}`);
  for (const headers of [{}, { Authorization: `Bearer ${plainToken}` }]) {
    const ex = await json(`/v1/knowledge/${id}/export`, { headers });
    assert(ex.status === 200 && !JSON.stringify(ex.body).includes(secret), `the export handed out the private record: ${JSON.stringify(ex.body?.entry_data)}`);
  }
});

await test('F8: an agent the publish gate asks about clones into private copies and gets 202 with the request', async () => {
  const set = await json('/v1/admin/config', { method: 'PUT', headers: { Authorization: `Bearer ${ownerToken}` }, body: JSON.stringify({ changes: [{ path: 'visibility.publish_gate', value: 'agents' }] }) });
  assert(set.status === 200, `publish gate on: ${set.status} ${JSON.stringify(set.body?.error)}`);
  try {
    const cl = await json(`/v1/knowledge/${discoverablePackageId}/clone`, { method: 'POST', headers: { Authorization: `Bearer ${member.agentToken}` }, body: JSON.stringify({}) });
    assert(cl.status === 202 && !!cl.body.data?.publish_request, `the clone skipped the publish gate: ${cl.status} ${JSON.stringify(cl.body?.data ?? cl.body?.error).slice(0, 300)}`);
    const copy = await json(`/v1/memory/${encodeURIComponent(`packages/${cl.body.data.cloned_package_id}/data`)}`, { headers: { Authorization: `Bearer ${member.agentToken}` } });
    assert(copy.status === 200 && copy.body.data?.visibility === 'private', `the copy is stored private: ${copy.status} ${copy.body.data?.visibility}`);
  } finally {
    await json('/v1/admin/config/visibility.publish_gate', { method: 'DELETE', headers: { Authorization: `Bearer ${ownerToken}` } });
  }
});

await test('F9: a malformed manifest over a plain record is 422, and the public catalogue still answers', async () => {
  const key = `packages/${randomUUID()}/manifest`;
  const plain = await json('/v1/memory', { method: 'POST', headers: { Authorization: `Bearer ${plainToken}` }, body: JSON.stringify({ key, value: { note: 'nov26 plain' }, visibility: 'private' }) });
  assert(plain.status === 201, `plain record ${plain.status}`);
  const bad = await json('/v1/memory', {
    method: 'POST', headers: { Authorization: `Bearer ${plainToken}` },
    body: JSON.stringify({ key, visibility: 'public', tags: ['knowledge-package'], value: { ...nov26Pkg('nov26 F9', { sharing: { catalog_listed: true, allow_clone: false, toll_morsels: 0 } }), entries: 'not-a-list' } }),
  });
  try {
    assert(bad.status === 422 && bad.body?.error?.code === 'SCHEMA_VALIDATION_FAILED', `a malformed manifest was stored over a plain record: ${bad.status} ${JSON.stringify(bad.body?.error ?? bad.body?.data).slice(0, 200)}`);
    const cat = await json('/v1/catalogue/knowledge?limit=5');
    assert(cat.status === 200, `the public catalogue answered ${cat.status}`);
  } finally {
    await json(`/v1/memory/${encodeURIComponent(key)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${plainToken}` } });
  }
});

// ─── The pacing amount's name: sharing.toll_morsels, sharing.morsel_price deprecated ───
// Ruling decision-4-0-0-sharing-morsel-price-ja-cost-morsels-saavat-nimen-toll: the same on 3.x and
// 4.0.0 (only 5.0.0 refuses the old name, which the unit test toll-morsels-names.test.ts covers).
console.log('\nPacing amount name (toll_morsels)');

const tollPackage = (name: string, sharing: Record<string, unknown>) => JSON.stringify({
  package: {
    type: 'knowledge-package', name, version: '1.0.0', author: ownerName, content_type: 'document',
    tags: ['toll'], language: 'en', maturity: 'draft',
    synthesis: { level: 'original', description: 'pacing name test' },
    entries: [{ key: 'body', title: 'Body', visibility: 'private', value: { title: 'Body', body: 'text' } }],
    sharing,
  },
});
const knowledgeMorselPriceUses = async (): Promise<number> => {
  const { body } = await json('/v1/stats', { headers: { Authorization: `Bearer ${ownerToken}` } });
  return Number(body?.data?.deprecated_use_by_type?.knowledge_morsel_price ?? 0);
};
const sharingOf = async (packageId: string): Promise<Record<string, unknown>> => {
  const { status, body } = await json(`/v1/knowledge/${packageId}`, { headers: { Authorization: `Bearer ${agentToken}` } });
  assert(status === 200, `GET manifest ${status}: ${JSON.stringify(body).slice(0, 200)}`);
  return body.data.manifest.sharing;
};

await test('sharing.toll_morsels is taken without a Deprecation header and read back under the same name', async () => {
  const before = await knowledgeMorselPriceUses();
  const res = await json('/v1/knowledge/import', {
    method: 'POST', headers: { Authorization: `Bearer ${agentToken}` },
    body: tollPackage('Toll new name', { catalog_listed: false, allow_clone: false, toll_morsels: 0 }),
  });
  assert(res.status === 201, `status ${res.status}: ${JSON.stringify(res.body).slice(0, 300)}`);
  assert(res.headers.get('deprecation') === null, `no Deprecation header expected, got ${res.headers.get('deprecation')}`);
  const sharing = await sharingOf(res.body.data.package_id);
  assert(sharing.toll_morsels === 0 && !('morsel_price' in sharing), `sharing: ${JSON.stringify(sharing)}`);
  assert(await knowledgeMorselPriceUses() === before, 'the new name must not be counted as a deprecated use');
});

await test('sharing.morsel_price is still taken, with Deprecation and X-AIMEAT-Removed-In 5.0.0, counted, and stored as toll_morsels', async () => {
  const before = await knowledgeMorselPriceUses();
  const res = await json('/v1/knowledge/import', {
    method: 'POST', headers: { Authorization: `Bearer ${agentToken}` },
    body: tollPackage('Toll old name', { catalog_listed: false, allow_clone: false, morsel_price: 0 }),
  });
  assert(res.status === 201, `status ${res.status}: ${JSON.stringify(res.body).slice(0, 300)}`);
  assert(res.headers.get('deprecation') === 'true', `Deprecation: ${res.headers.get('deprecation')}`);
  assert(res.headers.get('x-aimeat-removed-in') === '5.0.0', `X-AIMEAT-Removed-In: ${res.headers.get('x-aimeat-removed-in')}`);
  const sharing = await sharingOf(res.body.data.package_id);
  assert(sharing.toll_morsels === 0 && !('morsel_price' in sharing), `sharing: ${JSON.stringify(sharing)}`);
  assert(await knowledgeMorselPriceUses() === before + 1, 'knowledge_morsel_price should count one use');
});

await test('sharing.toll_morsels and sharing.morsel_price that disagree are 400 TOLL_MORSELS_MISMATCH', async () => {
  const res = await json('/v1/knowledge/import', {
    method: 'POST', headers: { Authorization: `Bearer ${agentToken}` },
    body: tollPackage('Toll mismatch', { catalog_listed: false, allow_clone: false, toll_morsels: 0, morsel_price: 5 }),
  });
  assert(res.status === 400 && res.body?.error?.code === 'TOLL_MORSELS_MISMATCH', `${res.status}: ${JSON.stringify(res.body).slice(0, 300)}`);
});

// ─── The Federation switch of a knowledge package (guide audit 2026-11-08, k1-federation) ───
// The package page grants packages/<id>/* to '*' with the reach federation, to send the public
// entries to peers and list the owner in the directory. That consent opened every private entry of
// the package to every reader by its key; a private entry now answers to its own visibility.
console.log('\nFederation switch of a knowledge package');

const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
let fedPkgId = '';
const fedRead = (entry: string, token?: string) =>
  json(`/v1/memory/${encodeURIComponent(`${ownerName}@${NODE_ID}`)}/${encodeURIComponent(`packages/${fedPkgId}/${entry}`)}`,
    token ? { headers: { Authorization: `Bearer ${token}` } } : {});

await test('Federation switch: the owner imports a package with a public and a private entry and switches it on', async () => {
  const imp = await json('/v1/knowledge/import', {
    method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({
      package: {
        type: 'knowledge-package', name: 'Federated Pkg', version: '1.0.0', author: ownerName, content_type: 'research',
        tags: ['fed'], language: 'en', maturity: 'published', synthesis: { level: 'original', description: 'federation switch' },
        entries: [{ key: 'open', title: 'Open', visibility: 'public' }, { key: 'secret', title: 'Secret', visibility: 'private' }],
        links: [], sharing: { catalog_listed: false, allow_clone: false, toll_morsels: 0 },
      },
      entry_data: { open: { body: 'fedopen-text' }, secret: { body: 'fedsecret-text' } },
    }),
  });
  assert(imp.status === 201, `import ${imp.status}: ${JSON.stringify(imp.body).slice(0, 300)}`);
  fedPkgId = imp.body.data.package_id;
  // The exact request public/views/profile/knowledge-tab.js toggleFederation sends.
  const grant = await json('/v1/consent', {
    method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ data_pattern: `packages/${fedPkgId}/*`, recipient: '*', scope: 'federation', purpose: 'knowledge_sharing' }),
  });
  assert(grant.status === 201, `grant ${grant.status}: ${JSON.stringify(grant.body).slice(0, 300)}`);
});

await test('Federation switch on: an unrelated signed-in account and an anonymous reader cannot read the private entry', async () => {
  // The owner session holds memory:read and the anonymous reader needs none, so both reach the consent
  // decision, which said allowed through the switch's consent before the fix.
  for (const [who, token] of [['unrelated owner', nonMember.ownerToken], ['anonymous', undefined]] as const) {
    const r = await fedRead('secret', token);
    assert(r.status === 403 && r.body.error?.code === 'CONSENT_DENIED', `${who}: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    assert(!JSON.stringify(r.body).includes('fedsecret-text'), `${who} got the private text`);
  }
});

await test('Federation switch on: the public entry is still readable, and the consent stays an active federation-reach grant', async () => {
  for (const token of [nonMember.ownerToken, undefined]) {
    const r = await fedRead('open', token);
    assert(r.status === 200 && JSON.stringify(r.body).includes('fedopen-text'), `public entry: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  }
  const own = await fedRead('secret', ownerToken);
  assert(own.status === 200 && JSON.stringify(own.body).includes('fedsecret-text'), `the owner reads the private entry: ${own.status}`);
  const list = await json('/v1/consent?status=active', { headers: { Authorization: `Bearer ${ownerToken}` } });
  const fed = (list.body.data?.consents ?? []).find((c: any) => c.data_pattern === `packages/${fedPkgId}/*`);
  assert(fed?.recipient === '*' && fed.scope === 'federation', `the switch's consent: ${JSON.stringify(fed)}`);
});

// ─── Cleanup ───
console.log('\nCleanup');
await json(`/v1/owners/${ownerName}?cascade=true`, {
  method: 'DELETE',
  headers: { Authorization: `Bearer ${ownerToken}` },
});
if (member.owner) {
  await json(`/v1/owners/${member.owner}?cascade=true`, { method: 'DELETE', headers: { Authorization: `Bearer ${member.ownerToken}` } });
}
if (nonMember.owner) {
  await json(`/v1/owners/${nonMember.owner}?cascade=true`, { method: 'DELETE', headers: { Authorization: `Bearer ${nonMember.ownerToken}` } });
}

console.log(`\n📊 Results: ${passed} passed, ${failed} failed\n`);
process.exit(failed > 0 ? 1 : 0);

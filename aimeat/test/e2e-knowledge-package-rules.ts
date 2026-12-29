/**
 * @file test/e2e-knowledge-package-rules.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How a knowledge package's records are written and read: import, clone and export
 *   follow the memory rules (secaudit2026nov26 F2, F4, F5, F7, F8, F9).
 *
 *   F2  an organism share on import by a caller outside the organism is 403 NOT_MEMBER, nothing stored.
 *   F4  an inline private entry value is stored in its own record, read by its owner, and not served
 *       with the package or its export.
 *   F5  a manifest written as memory that names an organism its writer is not in is 400
 *       NOT_ORGANISM_MEMBER; a package shared with the organism stops opening for its members, and
 *       leaves their shared library, when its author leaves.
 *   F7  the export hands out no private record a public manifest line names.
 *   F8  an agent the publish gate asks about clones into private copies with 202 and the request.
 *   F9  a malformed manifest over a plain record is 422, and the public catalogue still answers.
 *
 *   The first owner registered on the cleared database is the operator, which F8 needs to switch the
 *   publish gate. Agents are registered with every scope, the default lane's value.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-knowledge-package-rules
 * @version-history
 *   2026-12-29 — A manifest stored with sharing.morsel_price stays its owner's to change: closed entry, link,
 *     new entry, merge PATCH, copy, bin and backup import (node 5.0.0).
 *   2026-12-25 — A lookup by id answers the caller's own copy before another account's older public one.
 *   2026-12-13 — The operator's moderation (security review of 2026-12-13): the operator reviews,
 *     deletes and lists a package imported in person, and a younger copy of another account at its key
 *     takes no action (F-21dd9ee1de, F-1ac7f790f3); the owner keeps a delist or restrict on every write
 *     surface and changes sharing within it (F-13edda7f8b); a review stays with its package after the
 *     package is deleted (F-cb6e888508); restrict hides a package shared with members (coherence C4);
 *     under a restrict no memory write path (POST, PUT, merge PATCH, bulk, copy) makes the manifest
 *     record public, and a delisted or unreviewed package's record is written as before (F-13edda7f8b).
 *     Each attack test was red before its fix.
 *   2026-12-13 — C1 to C3 (coherence review): a contribute and an import share leave a grant row in the
 *     owner's trail, a second contribute adds no second share, and an in-person share is in the members'
 *     list. Each was red before its fix.
 *   v1.0.0 — 2026-11-28 — Initial: the F2 to F9 steps moved from e2e-knowledge.ts, which stays under
 *     its line baseline, with the fixtures they read (secaudit2026nov26).
 */
import { randomUUID } from 'node:crypto';
import { BASE, assert, expectHiddenFromOther, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';

const TAG = Date.now().toString(36).slice(-6);

console.log('\nPackage writes and reads (secaudit2026nov26)');

// ─── Fixtures: the operator-owner and their agent, an open organism with one member, a plain owner ───
const ownerName = `kpr${TAG}`;
const owner = await registerOwner(BASE, ownerName);
const ownerToken = owner.token;
const agentToken = (await makeAgent(BASE, owner, ['*'])).token;
const plainToken = (await registerOwner(BASE, `kprplain${TAG}`)).token;

async function makeOwnerAgent(name: string): Promise<{ owner: string; ownerToken: string; agentGaii: string; agentToken: string }> {
  const o = await registerOwner(BASE, name);
  const agent = await makeAgent(BASE, o, ['*']);
  return { owner: name, ownerToken: o.token, agentGaii: agent.gaii, agentToken: agent.token };
}

let organismId = '';
let member = { owner: '', ownerToken: '', agentGaii: '', agentToken: '' };
let nonMember = { owner: '', ownerToken: '', agentGaii: '', agentToken: '' };
let discoverablePackageId = '';

await test('setup: the owner\'s agent creates an open organism, one owner joins it, another stays out', async () => {
  const org = await json('/v1/organisms', {
    method: 'POST', headers: { Authorization: `Bearer ${agentToken}` },
    body: JSON.stringify({ name: `Package Rules ${TAG}`, type: 'community', join_policy: 'open', visibility: 'public' }),
  });
  assert(org.status === 201, `organism ${org.status}: ${JSON.stringify(org.body?.error)}`);
  organismId = org.body.data.organism.id;
  member = await makeOwnerAgent(`kprmem${TAG}`);
  nonMember = await makeOwnerAgent(`kprnon${TAG}`);
  const join = await json(`/v1/organisms/${organismId}/join`, { method: 'POST', headers: { Authorization: `Bearer ${member.agentToken}` } });
  assert(join.status === 201 && join.body.data?.status === 'joined', `join ${join.status}: ${JSON.stringify(join.body?.error ?? join.body?.data)}`);
});

await test('setup: the owner\'s agent imports a listed, cloneable package', async () => {
  const imp = await json('/v1/knowledge/import', {
    method: 'POST', headers: { Authorization: `Bearer ${agentToken}` },
    body: JSON.stringify({
      package: {
        type: 'knowledge-package', name: 'Discoverable Package', version: '1.0.0', author: ownerName,
        content_type: 'research', tags: ['discovery-test'], language: 'en', maturity: 'published',
        synthesis: { level: 'original', description: 'Test' }, references: [],
        entries: [{ key: 'data', title: 'Test Data', visibility: 'public' }], links: [],
        sharing: { catalog_listed: true, allow_clone: true, toll_morsels: 0 },
      },
      entry_data: { data: { title: 'Test Data', summary: 'Discoverable content' } },
    }),
  });
  assert(imp.status === 201, `import ${imp.status}: ${JSON.stringify(imp.body?.error)}`);
  discoverablePackageId = imp.body.data.package_id;
});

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
  expectRefusal(planted, 403, 'NOT_MEMBER');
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
  expectRefusal(planted, 400, 'NOT_ORGANISM_MEMBER');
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
  const callers: Array<Record<string, string>> = [{}, { Authorization: `Bearer ${plainToken}` }];
  for (const headers of callers) {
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
    expectRefusal(bad, 422, 'SCHEMA_VALIDATION_FAILED');
    const cat = await json('/v1/catalogue/knowledge?limit=5');
    assert(cat.status === 200, `the public catalogue answered ${cat.status}`);
  } finally {
    await json(`/v1/memory/${encodeURIComponent(key)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${plainToken}` } });
  }
});

// ─── The organism share a contribute or an import grants (coherence review C1, C2, C3) ───
const ownerAuth = { Authorization: `Bearer ${ownerToken}` };
/** The owner's active consents that open package `id` to the organism (GET /v1/consent is account-wide). */
async function organismShares(id: string): Promise<Array<{ id: string }>> {
  const r = await json('/v1/consent?status=active', { headers: ownerAuth });
  return (r.body.data?.consents as Array<{ id: string; data_pattern: string; recipient: string; status: string }> ?? [])
    .filter(c => c.data_pattern === `packages/${id}/*` && c.recipient === `organism.${organismId}` && c.status === 'active');
}
async function inTrail(consentId: string): Promise<boolean> {
  const a = await json(`/v1/consent/audit?days=1&consent_id=${encodeURIComponent(consentId)}`, { headers: ownerAuth });
  return a.status === 200 && (a.body.data?.entries as Array<{ consent_id: string; action: string }>).some(e => e.consent_id === consentId && e.action === 'grant');
}
const listedIn = async (id: string): Promise<number> => {
  const r = await json(`/v1/knowledge/organism/${organismId}`, { headers: { Authorization: `Bearer ${member.agentToken}` } });
  return (r.body.data?.packages as Array<{ key: string }> ?? []).filter(p => p.key === `packages/${id}/manifest`).length;
};

let c1PackageId = '';
await test('C1: a package the agent contributes to the organism leaves a grant row in the owner\'s trail', async () => {
  const imp = await json('/v1/knowledge/import', { method: 'POST', headers: { Authorization: `Bearer ${agentToken}` }, body: JSON.stringify({ package: nov26Pkg('c1 contributed') }) });
  assert(imp.status === 201, `import ${imp.status}`);
  c1PackageId = imp.body.data.package_id;
  const c = await json(`/v1/knowledge/${c1PackageId}/contribute`, { method: 'POST', headers: { Authorization: `Bearer ${agentToken}` }, body: JSON.stringify({ organism_id: organismId }) });
  assert(c.status === 201 && c.body.data?.contributed === true, `contribute ${c.status} ${JSON.stringify(c.body?.error)}`);
  const shares = await organismShares(c1PackageId);
  assert(shares.length === 1, `one share: ${JSON.stringify(shares)}`);
  assert(await inTrail(shares[0]!.id), 'the contribution is not in the owner\'s trail');
});

await test('C1: an import shared with the organism leaves a grant row in the owner\'s trail', async () => {
  const imp = await json('/v1/knowledge/import', { method: 'POST', headers: { Authorization: `Bearer ${agentToken}` }, body: JSON.stringify({ package: nov26Pkg('c1 imported'), overrides: { organism_share: organismId } }) });
  assert(imp.status === 201, `import ${imp.status}`);
  const shares = await organismShares(imp.body.data.package_id);
  assert(shares.length === 1 && await inTrail(shares[0]!.id), `the import's share is not in the owner's trail: ${JSON.stringify(shares)}`);
});

await test('C2: contributing the same package again answers as before and adds no second share', async () => {
  const again = await json(`/v1/knowledge/${c1PackageId}/contribute`, { method: 'POST', headers: { Authorization: `Bearer ${agentToken}` }, body: JSON.stringify({ organism_id: organismId }) });
  assert(again.status === 201 && again.body.data?.contributed === true, `second contribute ${again.status} ${JSON.stringify(again.body?.error)}`);
  const shares = await organismShares(c1PackageId);
  assert(shares.length === 1, `a second active share was written: ${shares.length}`);
  assert(await listedIn(c1PackageId) === 1, `the organism lists the package ${await listedIn(c1PackageId)} times`);
});

await test('C3: a package the owner shares with the organism in person is in the members\' list', async () => {
  const imp = await json('/v1/knowledge/import', { method: 'POST', headers: ownerAuth, body: JSON.stringify({ package: nov26Pkg('c3 in person'), overrides: { organism_share: organismId } }) });
  assert(imp.status === 201, `import ${imp.status} ${JSON.stringify(imp.body?.error)}`);
  const id = imp.body.data.package_id as string;
  const read = await json(`/v1/memory/${encodeURIComponent(owner.ghii)}/${encodeURIComponent(`packages/${id}/manifest`)}`, { headers: { Authorization: `Bearer ${member.agentToken}` } });
  assert(read.status === 200, `a member reads the shared manifest: ${read.status}`);
  assert(await listedIn(id) === 1, 'the in-person share is not in the organism\'s package list');
});

// ─── The operator's moderation of a package (secaudit 2026-12-13) ───
// The operator is the first owner of this suite. `mod` imports packages in person and through an agent;
// `other` writes its own younger record at the key of mod's package.
const opAuth = ownerAuth;
// mod's agent holds publish:public, so its listed import is written at once rather than asked about.
const mod = await (async () => {
  const o = await registerOwner(BASE, `kprmod${TAG}`);
  const agent = await makeAgent(BASE, o, ['*', 'publish:public']);
  return { ownerToken: o.token, agentToken: agent.token, agentGaii: agent.gaii, ghii: o.ghii };
})();
const other = await makeOwnerAgent(`kprother${TAG}`);
const listedPkg = (name: string) => nov26Pkg(name, {
  sharing: { catalog_listed: true, allow_clone: true, toll_morsels: 0 },
  entries: [{ key: 'e1', title: 'e1', visibility: 'public', value: { text: name } }],
});
async function importListed(token: string, name: string): Promise<string> {
  const imp = await json('/v1/knowledge/import', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ package: listedPkg(name) }) });
  assert(imp.status === 201, `import ${name}: ${imp.status} ${JSON.stringify(imp.body?.error)}`);
  return imp.body.data.package_id as string;
}
/** `other`'s own record at the package's key, written after the package: a younger copy. */
async function writeYoungerCopy(id: string, name: string): Promise<void> {
  const w = await json('/v1/memory', {
    method: 'POST', headers: { Authorization: `Bearer ${other.agentToken}` },
    body: JSON.stringify({ key: `packages/${id}/manifest`, visibility: 'private', tags: ['knowledge-package', 'research'],
      value: nov26Pkg(name, { entries: [{ key: `packages/${id}/e1`, title: 'e1', visibility: 'private' }] }) }),
  });
  assert(w.status === 201, `the younger copy: ${w.status} ${JSON.stringify(w.body?.error)}`);
}
const review = (id: string, action: string, custom_text?: string) => json(`/v1/admin/knowledge/${id}/review`, {
  method: 'POST', headers: opAuth, body: JSON.stringify({ reason: custom_text ? 'custom' : 'content_quality', action, ...(custom_text ? { custom_text } : {}) }),
});
const sharing = (token: string, id: string, body: Record<string, unknown>) => json(`/v1/knowledge/${id}/sharing`, {
  method: 'PATCH', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(body),
});
const publicRead = (id: string) => json(`/v1/knowledge/${id}`);

await test('F-21dd9ee1de: the operator reviews a package an account imported in person; a younger copy in an agent namespace does not take the action', async () => {
  const id = await importListed(mod.ownerToken, `in person reviewed ${TAG}`);
  await writeYoungerCopy(id, `younger copy ${TAG}`);
  const r = await review(id, 'delist');
  assert(r.status === 200, `the operator's review: ${r.status} ${JSON.stringify(r.body?.error)}`);
  const read = await publicRead(id);
  assert(read.status === 200 && read.body.data.manifest.name === `in person reviewed ${TAG}`, `the package read: ${read.status} ${read.body?.data?.manifest?.name}`);
  assert(read.body.data.manifest.sharing.catalog_listed === false, 'the delist went to the younger copy, and the package is still listed');
});

await test('F-21dd9ee1de: the operator deletes a package an account imported in person, and the younger copy of another account stays', async () => {
  const id = await importListed(mod.ownerToken, `in person deleted ${TAG}`);
  await writeYoungerCopy(id, `younger copy kept ${TAG}`);
  const del = await json(`/v1/admin/knowledge/${id}`, { method: 'DELETE', headers: opAuth });
  assert(del.status === 200, `the operator's delete: ${del.status} ${JSON.stringify(del.body?.error)}`);
  const read = await publicRead(id);
  assert(read.status === 404, `the deleted package still reads publicly: ${read.status}`);
  const own = await json(`/v1/memory/${encodeURIComponent(`packages/${id}/manifest`)}`, { headers: { Authorization: `Bearer ${mod.ownerToken}` } });
  assert(own.status === 404, `the importer's manifest is still stored: ${own.status}`);
  const kept = await json(`/v1/memory/${encodeURIComponent(`packages/${id}/manifest`)}`, { headers: { Authorization: `Bearer ${other.agentToken}` } });
  assert(kept.status === 200, `the other account's own record was deleted with the package: ${kept.status}`);
});

await test('USE: the operator still reviews and deletes a package an agent imported', async () => {
  const id = await importListed(mod.agentToken, `agent moderated ${TAG}`);
  const r = await review(id, 'restrict');
  assert(r.status === 200, `restrict: ${r.status}`);
  assert((await publicRead(id)).status === 404, 'a restricted package still reads publicly');
  const del = await json(`/v1/admin/knowledge/${id}`, { method: 'DELETE', headers: opAuth });
  assert(del.status === 200, `delete: ${del.status}`);
  const own = await json(`/v1/memory/${encodeURIComponent(`packages/${id}/manifest`)}`, { headers: { Authorization: `Bearer ${mod.agentToken}` } });
  assert(own.status === 404, `the agent's manifest is still stored: ${own.status}`);
});

await test('F-1ac7f790f3: the operator\'s list shows a package imported in person once, as its importer wrote it; agent and operator packages stay listed', async () => {
  const word = `overview${TAG}`;
  const inPerson = await importListed(mod.ownerToken, `${word} in person`);
  await writeYoungerCopy(inPerson, `${word} younger copy`);
  const byAgent = await importListed(mod.agentToken, `${word} by agent`);
  const sys = await json('/v1/admin/knowledge/import', { method: 'POST', headers: opAuth, body: JSON.stringify({ name: `${word} system`, content_type: 'research', entries: [{ title: 'x', content: 'y' }] }) });
  assert(sys.status === 201, `operator import ${sys.status}`);
  const list = await json(`/v1/admin/knowledge?limit=50&q=${encodeURIComponent(word)}`, { headers: opAuth });
  assert(list.status === 200, `list ${list.status}`);
  const rows = list.body.data.packages as Array<{ package_id: string; name: string; is_system: boolean }>;
  const mine = rows.filter(p => p.package_id === inPerson);
  assert(mine.length === 1 && mine[0]!.name === `${word} in person`, `the in-person package: ${JSON.stringify(mine)}`);
  assert(rows.some(p => p.package_id === byAgent), 'the agent\'s package is not listed');
  assert(rows.some(p => p.package_id === sys.body.data.package_id && p.is_system), 'the operator\'s own package is not listed as system');
});

await test('F-13edda7f8b: after a delist, the owner cannot list the package again on any surface; the refusal names the review', async () => {
  const id = await importListed(mod.agentToken, `delisted ${TAG}`);
  const why = `DELIST-WHY-${TAG}`;
  assert((await review(id, 'delist', why)).status === 200, 'delist');
  for (const [token, body] of [[mod.agentToken, { audience: 'public' }], [mod.ownerToken, { audience: 'public' }], [mod.agentToken, { catalog_listed: true }]] as const) {
    const r = await sharing(token, id, body);
    expectRefusal(r, 403, 'OPERATOR_REVIEW_LIMIT');
    assert(String(r.body.error?.message).includes(why), `the refusal does not name the review: ${r.body.error?.message}`);
  }
  const key = `packages/${id}/manifest`;
  const stored = await json(`/v1/memory/${encodeURIComponent(key)}`, { headers: { Authorization: `Bearer ${mod.agentToken}` } });
  const value = { ...stored.body.data.value, sharing: { ...stored.body.data.value.sharing, catalog_listed: true, audience: 'public' } };
  const w = await json('/v1/memory', { method: 'POST', headers: { Authorization: `Bearer ${mod.agentToken}` }, body: JSON.stringify({ key, value, visibility: 'public', tags: stored.body.data.tags }) });
  expectRefusal(w, 403, 'OPERATOR_REVIEW_LIMIT');
  const read = await publicRead(id);
  assert(read.status === 200 && read.body.data.manifest.sharing.catalog_listed === false, 'the owner listed a delisted package again');
});

await test('USE: the owner still changes sharing within the review: members after a delist, allow_clone after a restrict, public after an approve', async () => {
  const id = await importListed(mod.agentToken, `within review ${TAG}`);
  assert((await review(id, 'delist')).status === 200, 'delist');
  const members = await sharing(mod.agentToken, id, { audience: 'members' });
  assert(members.status === 200 && members.body.data.audience === 'members', `members after a delist: ${members.status} ${JSON.stringify(members.body?.error)}`);

  const restricted = await importListed(mod.agentToken, `restricted ${TAG}`);
  assert((await review(restricted, 'restrict')).status === 200, 'restrict');
  const clone = await sharing(mod.agentToken, restricted, { allow_clone: false });
  assert(clone.status === 200, `allow_clone after a restrict: ${clone.status} ${JSON.stringify(clone.body?.error)}`);
  const owner = await sharing(mod.ownerToken, restricted, { audience: 'owner' });
  assert(owner.status === 200, `audience owner after a restrict: ${owner.status} ${JSON.stringify(owner.body?.error)}`);
  expectRefusal(await sharing(mod.agentToken, restricted, { audience: 'members' }), 403, 'OPERATOR_REVIEW_LIMIT');

  assert((await review(id, 'approve')).status === 200, 'approve');
  const relisted = await sharing(mod.agentToken, id, { audience: 'public' });
  assert(relisted.status === 200, `public after an approve: ${relisted.status} ${JSON.stringify(relisted.body?.error)}`);
  const read = await publicRead(id);
  assert(read.status === 200 && read.body.data.manifest.sharing.catalog_listed === true, 'the approved package is not listed again');
});

const memKey = (id: string) => `packages/${id}/manifest`;
const memAt = (token: string, id: string) => json(`/v1/memory/${encodeURIComponent(memKey(id))}`, { headers: { Authorization: `Bearer ${token}` } });

await test('F-13edda7f8b: after a restrict, no memory write path makes the manifest record public', async () => {
  const id = await importListed(mod.agentToken, `restricted record ${TAG}`);
  assert((await review(id, 'restrict')).status === 200, 'restrict');
  const auth = { Authorization: `Bearer ${mod.agentToken}` };
  const stored = (await memAt(mod.agentToken, id)).body.data;
  const key = memKey(id);

  // Every path is tried, and every one that lets the record go public is named; after each landed write
  // the record is put back to private, so the next path meets the restricted record again.
  const landed: string[] = [];
  const refused = async (path: string, res: { status: number; body: any }) => {
    if (res.status === 403 && res.body?.error?.code === 'OPERATOR_REVIEW_LIMIT') return;
    if (JSON.stringify(res.body).includes('OPERATOR_REVIEW_LIMIT')) return;          // the bulk write's per-entry reason
    landed.push(`${path} → ${res.status}`);
    const now = (await memAt(mod.agentToken, id)).body.data;
    await json(`/v1/memory/${encodeURIComponent(key)}`, { method: 'PUT', headers: auth, body: JSON.stringify({ visibility: 'private', version: now.version }) });
  };
  await refused('POST /v1/memory', await json('/v1/memory', { method: 'POST', headers: auth, body: JSON.stringify({ key, value: stored.value, visibility: 'public', tags: stored.tags }) }));
  const v = () => memAt(mod.agentToken, id).then(r => r.body.data.version);
  await refused('PUT /v1/memory/:key', await json(`/v1/memory/${encodeURIComponent(key)}`, { method: 'PUT', headers: auth, body: JSON.stringify({ visibility: 'public', version: await v() }) }));
  await refused('PATCH /v1/memory/:key', await json(`/v1/memory/${encodeURIComponent(key)}`, { method: 'PATCH', headers: auth, body: JSON.stringify({ patch: {}, visibility: 'public' }) }));
  await refused('POST /v1/memory/bulk', await json('/v1/memory/bulk', { method: 'POST', headers: auth, body: JSON.stringify({ entries: [{ key, value: stored.value, visibility: 'public', tags: stored.tags }] }) }));
  // Another account holds a public record at the key (a copy reads public records only); the agent copies
  // it over the restricted package as public.
  const theirs = await json('/v1/memory', { method: 'POST', headers: { Authorization: `Bearer ${other.ownerToken}` }, body: JSON.stringify({ key, value: stored.value, visibility: 'public', tags: stored.tags }) });
  assert(theirs.status === 201, `the other account's new public record at the key: ${theirs.status} ${JSON.stringify(theirs.body?.error)}`);
  const otherGhii = `${other.owner}@${mod.ghii.slice(mod.ghii.lastIndexOf('@') + 1)}`;
  await refused('POST /v1/memory/copy', await json('/v1/memory/copy', { method: 'POST', headers: auth, body: JSON.stringify({ source_gaii: otherGhii, key, visibility: 'public' }) }));
  assert(landed.length === 0, `these paths made the restricted manifest record public: ${landed.join('; ')}`);

  // The record itself, not the package read: the copy's source is another account's public record at
  // the same key, which that read may now serve as its own.
  const after = await memAt(mod.agentToken, id);
  assert(after.body.data.visibility === 'private', `the restricted manifest record left private: ${after.body.data.visibility}`);
});

await test('USE: the owner still writes the manifest record where the review allows it, and a package with no review is unchanged', async () => {
  const auth = { Authorization: `Bearer ${mod.agentToken}` };
  const restricted = await importListed(mod.agentToken, `restricted kept ${TAG}`);
  assert((await review(restricted, 'restrict')).status === 200, 'restrict');
  const r = (await memAt(mod.agentToken, restricted)).body.data;
  const put = await json(`/v1/memory/${encodeURIComponent(memKey(restricted))}`, { method: 'PUT', headers: auth, body: JSON.stringify({ visibility: 'owner', version: r.version }) });
  assert(put.status === 200, `the owner keeps a restricted manifest to themself: ${put.status} ${JSON.stringify(put.body?.error)}`);

  const delisted = await importListed(mod.agentToken, `delisted kept ${TAG}`);
  assert((await review(delisted, 'delist')).status === 200, 'delist');
  const d = (await memAt(mod.agentToken, delisted)).body.data;
  const kept = await json(`/v1/memory/${encodeURIComponent(memKey(delisted))}`, { method: 'PUT', headers: auth, body: JSON.stringify({ visibility: 'public', version: d.version }) });
  assert(kept.status === 200, `a delisted manifest keeps its public record (delist changes the listing only): ${kept.status} ${JSON.stringify(kept.body?.error)}`);

  const plain = await importListed(mod.agentToken, `no review ${TAG}`);
  const p = (await memAt(mod.agentToken, plain)).body.data;
  const privateFirst = await json(`/v1/memory/${encodeURIComponent(memKey(plain))}`, { method: 'PATCH', headers: auth, body: JSON.stringify({ patch: {}, visibility: 'owner' }) });
  assert(privateFirst.status === 200, `patch to owner: ${privateFirst.status} ${JSON.stringify(privateFirst.body?.error)}`);
  const back = await json('/v1/memory/bulk', { method: 'POST', headers: auth, body: JSON.stringify({ entries: [{ key: memKey(plain), value: p.value, visibility: 'public', tags: p.tags }] }) });
  assert(back.status === 200 && !JSON.stringify(back.body).includes('OPERATOR_REVIEW_LIMIT'), `a package with no review: ${back.status} ${JSON.stringify(back.body).slice(0, 300)}`);
  assert((await memAt(mod.agentToken, plain)).body.data.visibility === 'public', 'the package with no review is not public again');
});

await test('C4: a restricted package shared with the node\'s members is hidden from them; its owner still reads it', async () => {
  const imp = await json('/v1/knowledge/import', {
    method: 'POST', headers: { Authorization: `Bearer ${mod.agentToken}` },
    body: JSON.stringify({ package: nov26Pkg(`members restricted ${TAG}`, { sharing: { catalog_listed: false, allow_clone: false, toll_morsels: 0, audience: 'members' } }) }),
  });
  assert(imp.status === 201, `import ${imp.status}: ${JSON.stringify(imp.body?.error)}`);
  const id = imp.body.data.package_id as string;
  const otherAuth = { Authorization: `Bearer ${other.agentToken}` };
  assert((await json(`/v1/knowledge/${id}`, { headers: otherAuth })).status === 200, 'a member does not read the members package before the review');
  assert((await review(id, 'restrict')).status === 200, 'restrict');
  expectHiddenFromOther(await json(`/v1/knowledge/${id}`, { headers: otherAuth }), 'the restricted package read');
  expectHiddenFromOther(await json(`/v1/knowledge/${id}/export`, { headers: otherAuth }), 'the restricted package export');
  const lib = await json('/v1/catalogue/knowledge?reach=shared', { headers: otherAuth });
  assert(lib.status === 200 && !JSON.stringify(lib.body.data).includes(id), 'the restricted package is still in "Shared with you"');
  const own = await json(`/v1/knowledge/${id}`, { headers: { Authorization: `Bearer ${mod.agentToken}` } });
  assert(own.status === 200, `the owner reads the restricted package: ${own.status}`);
});

await test('F-cb6e888508: a review stays with its package; an account with a younger copy reads none of it after the package is deleted', async () => {
  const id = await importListed(mod.agentToken, `reviewed then deleted ${TAG}`);
  const mark = `REVIEW-MARK-${TAG}`;
  assert((await review(id, 'note', mark)).status === 200, 'note');
  await writeYoungerCopy(id, `younger copy reviews ${TAG}`);
  for (const token of [mod.agentToken, mod.ownerToken]) {
    const own = await json(`/v1/knowledge/${id}/reviews`, { headers: { Authorization: `Bearer ${token}` } });
    assert(own.status === 200 && JSON.stringify(own.body.data.reviews).includes(mark), `the owner reads the review of their package: ${own.status}`);
  }
  expectHiddenFromOther(await json(`/v1/knowledge/${id}/reviews`, { headers: { Authorization: `Bearer ${other.agentToken}` } }), 'the review while the package exists');

  const del = await json(`/v1/memory/${encodeURIComponent(`packages/${id}/manifest`)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${mod.agentToken}` } });
  assert(del.status === 200, `the owner deletes the manifest: ${del.status}`);
  const after = await json(`/v1/knowledge/${id}/reviews`, { headers: { Authorization: `Bearer ${other.agentToken}` } });
  assert(!JSON.stringify(after.body).includes(mark), `the younger copy's account read the review: ${JSON.stringify(after.body).slice(0, 300)}`);
  const rep = await json(`/v1/knowledge/${id}/reputation`, { headers: { Authorization: `Bearer ${other.agentToken}` } });
  // The younger copy is that account's own record now, so its reputation reads; the review is not on it.
  assert(rep.status === 200 && rep.body.data.last_review === null, `the reputation read gave the younger copy the review: ${rep.status} ${JSON.stringify(rep.body?.data?.last_review)}`);
  const op = await json(`/v1/knowledge/${id}/reviews`, { headers: opAuth });
  assert(op.status === 200 && JSON.stringify(op.body.data.reviews).includes(mark), 'the operator no longer reads the review');
});

// ─── The caller's own copy comes before another account's older public one ───

await test('a lookup by id answers the caller\'s own copy; a stranger and a visitor get the first one, and an address with the holder keeps its meaning', async () => {
  // mod's public package, stored first; other's own record at the same id, as an older node stored it.
  const first = `first public ${TAG}`;
  const own = `own copy ${TAG}`;
  const id = await importListed(mod.agentToken, first);
  await writeYoungerCopy(id, own);
  const as = (token: string) => ({ headers: { Authorization: `Bearer ${token}` } });
  const nameOf = async (token: string | null) => (await json(`/v1/knowledge/${id}`, token ? as(token) : {})).body.data?.manifest?.name;

  assert(await nameOf(other.agentToken) === own, `the holder of the copy reads ${await nameOf(other.agentToken)}`);
  assert(await nameOf(other.ownerToken) === own, `its person reads ${await nameOf(other.ownerToken)}`);
  const exported = await json(`/v1/knowledge/${id}/export`, as(other.agentToken));
  assert(exported.body.package?.name === own, `the export is of ${exported.body.package?.name}`);
  const s = await openSession(BASE, other.agentToken, 'own-copy');
  const got = await callTool(s, 'aimeat_knowledge_get', { package_id: id });
  assert(!got.isError && got.text.includes(own) && !got.text.includes(first), `aimeat_knowledge_get: ${got.text.slice(0, 300)}`);

  // The use that stays: everybody who holds no copy reads the package, and the holder's address reads the holder's copy.
  assert(await nameOf(plainToken) === first && await nameOf(null) === first && await nameOf(mod.ownerToken) === first, 'the first copy for everybody else');
  const exact = await json(`/v1/memory/${encodeURIComponent(mod.agentGaii)}/${encodeURIComponent(`packages/${id}/manifest`)}`, as(other.agentToken));
  assert(exact.status === 200 && exact.body.data?.value?.name === first, `the exact address: ${exact.status} ${exact.body.data?.value?.name}`);
  const clone = await json(`/v1/knowledge/${id}/clone`, { method: 'POST', ...as(other.ownerToken), body: '{}' });
  assert(clone.status === 201, `the clone: ${clone.status} ${JSON.stringify(clone.body.error ?? '')}`);
  const cloned = await json(`/v1/knowledge/${clone.body.data.cloned_package_id}`, as(other.ownerToken));
  assert(cloned.body.data?.manifest?.name === first, `the clone copies the other account's package: ${cloned.body.data?.manifest?.name}`);
});

// ─── A package stored before node 5.0.0 with its pacing amount under the old name ───

await test('a manifest stored with sharing.morsel_price is changed by its owner on every write path, and a new write with the old name is refused', async () => {
  const auth = { Authorization: `Bearer ${ownerToken}` };
  const id = `old-name-${TAG}`;
  const key = `packages/${id}/manifest`;
  const at = (k: string) => `/v1/memory/${encodeURIComponent(k)}`;
  const old = { ...nov26Pkg('old name'), sharing: { catalog_listed: false, allow_clone: true, morsel_price: 3 }, entries: [{ key: 'e1', title: 'e1', visibility: 'public' }], links: [] };
  // A backup of a 4.x node brings the stored form back, which is how the old record gets here.
  const store = async () => {
    const imp = await json('/v1/memory/import', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'overwrite', entries: [
      { key, value: old, visibility: 'public', tags: ['knowledge-package'] }, { key: `packages/${id}/e1`, value: { text: 'open text' }, visibility: 'public' }] }) });
    assert(imp.status === 200 && !JSON.stringify(imp.body).includes('MORSEL_PRICE_REMOVED'), `import: ${imp.status} ${JSON.stringify(imp.body).slice(0, 400)}`);
    const held = (await json(at(key), { headers: auth })).body.data?.value;
    assert(held?.sharing?.morsel_price === 3, `the old form is stored: ${JSON.stringify(held?.sharing)}`);
  };
  const renamed = async (what: string) => {
    const s = (await json(at(key), { headers: auth })).body.data?.value?.sharing;
    assert(s?.toll_morsels === 3 && !('morsel_price' in s), `${what}: ${JSON.stringify(s)}`);
  };

  await store();
  assert((await json(`/v1/memory/${encodeURIComponent(owner.ghii)}/${encodeURIComponent(`packages/${id}/e1`)}`)).status === 200, 'the entry is public first');
  const closed = await json(`/v1/knowledge/${id}/entries/e1/visibility`, { method: 'PATCH', headers: auth, body: JSON.stringify({ visibility: 'private' }) });
  assert(closed.status === 200, `close the entry: ${closed.status} ${JSON.stringify(closed.body?.error)}`);
  const anon = await json(`/v1/memory/${encodeURIComponent(owner.ghii)}/${encodeURIComponent(`packages/${id}/e1`)}`);
  assert(anon.status !== 200 && !JSON.stringify(anon.body).includes('open text'), `the closed entry was served: ${anon.status}`);
  await renamed('after the entry was closed');

  await store();
  const link = await json(`/v1/knowledge/${id}/link`, { method: 'POST', headers: auth, body: JSON.stringify({ target: 'notes.x', relation: 'related-to', description: 'x' }) });
  assert(link.status === 201, `link: ${link.status} ${JSON.stringify(link.body?.error)}`);
  await renamed('after the link');

  await store();
  const added = await json(`/v1/knowledge/${id}/entries`, { method: 'POST', headers: auth, body: JSON.stringify({ entry_key: 'e2', content: 'two' }) });
  assert(added.status === 201 && added.body.data.manifest_updated === true, `new entry: ${added.status} ${JSON.stringify(added.body?.error ?? added.body?.data)}`);
  await renamed('after the new entry');

  await store();
  const patched = await json(at(key), { method: 'PATCH', headers: auth, body: JSON.stringify({ patch: { name: 'New title' } }) });
  assert(patched.status === 200, `patch: ${patched.status} ${JSON.stringify(patched.body?.error)}`);
  await renamed('after the patch');

  await store();
  const copied = await json('/v1/memory/copy', { method: 'POST', headers: { Authorization: `Bearer ${member.agentToken}` }, body: JSON.stringify({ source_gaii: owner.ghii, key, visibility: 'private' }) });
  assert(copied.status === 200 || copied.status === 201, `copy: ${copied.status} ${JSON.stringify(copied.body?.error)}`);
  const gone = await json(at(key), { method: 'DELETE', headers: auth });
  assert(gone.status === 200, `delete: ${gone.status}`);
  const back = await json(`${at(key)}/restore`, { method: 'POST', headers: auth, body: '{}' });
  assert(back.status === 200, `restore: ${back.status} ${JSON.stringify(back.body?.error)}`);
  const shown = await json(`/v1/knowledge/${id}`, { headers: auth });
  assert(shown.body.data?.manifest?.sharing?.toll_morsels === 3, `the restored package reads: ${JSON.stringify(shown.body.data?.manifest?.sharing)}`);

  // The old name in a request is refused as before, also in a patch, and changes nothing.
  for (const [method, path, body] of [['POST', '/v1/memory', { key, value: old, visibility: 'public' }], ['PATCH', at(key), { patch: { sharing: { morsel_price: 9 } } }]] as const) {
    expectRefusal(await json(path, { method, headers: auth, body: JSON.stringify(body) }), 400, 'MORSEL_PRICE_REMOVED');
  }
  const after = await json(`/v1/knowledge/${id}`, { headers: auth });
  assert(after.body.data?.manifest?.sharing?.toll_morsels === 3, 'a refused write changed the package');
});

finish();

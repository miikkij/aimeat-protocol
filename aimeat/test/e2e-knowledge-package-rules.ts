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
 *   v1.0.0 — 2026-11-28 — Initial: the F2 to F9 steps moved from e2e-knowledge.ts, which stays under
 *     its line baseline, with the fixtures they read (secaudit2026nov26).
 */
import { randomUUID } from 'node:crypto';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent } from './helpers/mcp-session.js';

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

finish();

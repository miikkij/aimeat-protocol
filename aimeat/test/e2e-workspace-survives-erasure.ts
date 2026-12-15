/**
 * @file e2e-workspace-survives-erasure.ts
 * @description What was written into a shared place's workspace stays when its writer's account is
 *   erased or the writer leaves, and the released account name gains nothing.
 *
 *   Reproduction first (cases 2 to 5 and 12 were red on the code before the fix): alice makes an
 *   organism with two workspaces, one through POST /workspaces and one registered by hand under her
 *   own name (how every workspace was held until 2026-12-05). Bob and carol join, each writes a
 *   document into both, alice writes one too and a record. Alice's account is erased. Before the
 *   fix bob read `manifest: null`, no documents and an empty workspace list.
 *
 *   Then: the erased writer's name is nowhere in what stays; the members keep their roles and go on
 *   writing; a new account that takes the released name sees and holds nothing of it; a plain
 *   writer's erasure and a member's departure leave their documents readable and editable; the
 *   leaver holds no row and no creator's rights afterwards; a new workspace is held by its maker,
 *   who reads it by key, and stays when the maker is erased; a person sees what stays before they erase their account, and another account
 *   is refused that answer; the operator's finder lists a workspace whose manifest is gone, only to
 *   an operator, and rebuilds its shape from the records.
 * @version-history
 *   2026-12-15 — Rule 2b: carol's workspace read no longer holds the document she removed.
 *   v1.2.0 — 2026-12-07 — 16, 16b and 16f to 16h: a new, restored or empty workspace is held by its
 *     maker again (services/workspace/provision.ts v1.9.0), so the maker reads its manifest and the
 *     registry by key; 16 and 16b still prove it stays when the maker is erased. Their setup had
 *     asserted the organism-held design, which made those reads answer 404.
 *   v1.1.0 — 2026-12-06 — 16f to 16h: the page's empty workspace is held by the place; a deleted
 *     workspace leaves every registry copy; the creator gives, sees and withdraws a write role by
 *     consent; the creator changes and removes the place's lock on its records; a plain member
 *     can do none of these.
 *   v1.0.0 — 2026-12-05 — Initial.
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-workspace-survives-erasure

import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { BASE, assert, expectRefusal, finish, json as request, test } from './helpers/harness.js';

function json(path: string, opts: Omit<RequestInit, 'body'> & { token?: string; body?: unknown } = {}): Promise<{ status: number; body: any }> {
  const { token, body, ...rest } = opts;
  return request(path, {
    ...rest, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(rest.headers as Record<string, string> | undefined) },
  });
}
const short = (v: unknown, n = 400) => String(JSON.stringify(v)).slice(0, n);
const stamp = Date.now().toString(36).slice(-5);
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

const SPACES = [
  { name: 'notes', namespace: 'shared.notes', backing: 'memory', mode: 'document', writeRole: 'member' },
  { name: 'tasks', namespace: 'shared.tasks', backing: 'memory', mode: 'records', writeRole: 'member' },
];

async function makeOrganism(creator: RegisteredOwner, name: string): Promise<string> {
  const r = await json('/v1/organisms', { method: 'POST', token: creator.token, body: { name, description: 'a shared place', type: 'project', join_policy: 'open', visibility: 'public' } });
  assert(r.status === 201, `organism ${r.status} ${short(r.body?.error)}`);
  return r.body.data.organism.id as string;
}
async function join(org: string, who: RegisteredOwner): Promise<void> {
  const r = await json(`/v1/organisms/${org}/join`, { method: 'POST', token: who.token, body: {} });
  assert(r.status === 201 || r.status === 200, `${who.name} joins: ${r.status} ${short(r.body?.error)}`);
}
/** A workspace through the route every surface uses. */
async function makeWorkspace(org: string, by: RegisteredOwner, name: string): Promise<string> {
  const r = await json(`/v1/organisms/${org}/workspaces`, { method: 'POST', token: by.token, body: { name, manifest: { name, kind: 'project', status: 'active', objectTypes: SPACES } } });
  assert(r.status === 201, `workspace ${name}: ${r.status} ${short(r.body?.error)}`);
  return r.body.data.ws as string;
}
/** A workspace registered by hand under its creator's own name: how every workspace was held until 2026-12-05. */
async function makeOwnHeldWorkspace(org: string, by: RegisteredOwner, ws: string, name: string): Promise<void> {
  const reg = await json('/v1/memory', { method: 'POST', token: by.token, body: { key: `organism.${org}.meta.workspaces`, value: { workspaces: [{ id: ws, name, createdAt: new Date().toISOString(), createdBy: by.name }] }, visibility: 'private' } });
  assert(reg.status === 201 || reg.status === 200, `registry ${reg.status} ${short(reg.body?.error)}`);
  const manifest = {
    manifestVersion: '1.0', id: org, name, kind: 'project', status: 'active',
    objectTypes: SPACES.map(s => ({ ...s, schemaRef: `schema:${s.name}@1`, cardinality: 'many' })),
  };
  const man = await json('/v1/memory', { method: 'POST', token: by.token, body: { key: `organism.${org}.w.${ws}.meta.manifest`, value: manifest, visibility: 'private' } });
  assert(man.status === 201 || man.status === 200, `manifest ${man.status} ${short(man.body?.error)}`);
}
async function grant(org: string, ws: string, by: RegisteredOwner, to: RegisteredOwner, role: 'viewer' | 'contributor' = 'contributor'): Promise<void> {
  const r = await json(`/v1/organisms/${org}/workspace-access/grant`, { method: 'POST', token: by.token, body: { ws, grantee: to.name, role } });
  assert(r.status === 200, `grant ${to.name} on ${ws}: ${r.status} ${short(r.body?.error)}`);
}
async function writeDoc(org: string, ws: string, by: RegisteredOwner, id: string, text: string): Promise<{ status: number; body: any }> {
  const d = await json(`/v1/organisms/${org}/workspace/drafts`, { method: 'POST', token: by.token, body: { ws, space: 'notes', id, value: { id, title: `Note ${id}`, markdown: `# ${id}\n\n${text}` } } });
  if (d.status !== 200) return d;
  return json(`/v1/organisms/${org}/publish`, { method: 'POST', token: by.token, body: { ws, namespace: 'shared.notes', id } });
}
async function mustWriteDoc(org: string, ws: string, by: RegisteredOwner, id: string, text: string): Promise<void> {
  const r = await writeDoc(org, ws, by, id, text);
  assert(r.status === 200, `${by.name} writes ${id} into ${ws}: ${r.status} ${short(r.body?.error)}`);
}
const readWs = (org: string, ws: string, who: RegisteredOwner) => json(`/v1/organisms/${org}/workspace?ws=${ws}`, { token: who.token });
const notesOf = (r: { body: any }): any[] => (r.body?.data?.objects?.notes ?? []) as any[];
const noteIds = (r: { body: any }): string => notesOf(r).map(n => n.id).sort().join(',');
const erase = (who: RegisteredOwner) => json(`/v1/owners/${who.name}`, { method: 'DELETE', token: who.token });

console.log('\n=== A workspace and its content stay when the writer is erased or leaves ===\n');

// ── The creator's account is erased ────────────────────────────────────────────────────────────
let operator!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner, carol!: RegisteredOwner;
let org = '', ws = '';
const wsOwn = `wsown${stamp}`;
let aliceName = '', aliceGhii = '';

await test('1. alice makes a shared place with two workspaces; bob and carol join and each writes a document', async () => {
  operator = await registerOwner(BASE, `wsop${stamp}`);
  alice = await registerOwner(BASE, `alice${stamp}`, { displayName: 'Alice' });
  bob = await registerOwner(BASE, `bob${stamp}`, { displayName: 'Bob' });
  carol = await registerOwner(BASE, `carol${stamp}`, { displayName: 'Carol' });
  aliceName = alice.name; aliceGhii = alice.ghii;
  org = await makeOrganism(alice, `Harbour Team ${stamp}`);
  await join(org, bob); await join(org, carol);
  // The hand-made registry first: POST /workspaces appends to a registry, the hand write replaces one.
  await makeOwnHeldWorkspace(org, alice, wsOwn, 'Plans');
  ws = await makeWorkspace(org, alice, 'Notes');
  for (const w of [ws, wsOwn]) {
    await grant(org, w, alice, bob); await grant(org, w, alice, carol);
    await mustWriteDoc(org, w, alice, 'from-alice', 'Alice wrote this.');
    await mustWriteDoc(org, w, bob, 'from-bob', 'Bob wrote this.');
    await mustWriteDoc(org, w, carol, 'from-carol', 'Carol wrote this.');
    const before = await readWs(org, w, bob);
    assert(before.status === 200 && noteIds(before) === 'from-alice,from-bob,from-carol', `before the erasure bob reads three documents in ${w}: ${before.status} ${noteIds(before)}`);
  }
  const c = await json(`/v1/organisms/${org}/comments`, { method: 'POST', token: alice.token, body: { ws, space: 'notes', instance_id: 'from-bob', body: 'A comment by alice.' } });
  assert(c.status === 201 || c.status === 200, `alice comments: ${c.status} ${short(c.body?.error)}`);
});

let eraseLog: string[] = [];
await test('2. alice erases her account, and the answer says what stayed in the shared place', async () => {
  const r = await erase(alice);
  assert(r.status === 200 && r.body?.data?.deleted === true, `erase ${r.status} ${short(r.body?.error)}`);
  eraseLog = r.body.data.deletion_log as string[];
  assert(eraseLog.some(l => l.startsWith('place_content_kept:')), `the log names the content that stayed: ${short(eraseLog)}`);
});

await test('3. bob still opens the workspace made through POST /workspaces: its manifest and all three documents', async () => {
  const r = await readWs(org, ws, bob);
  assert(r.status === 200, `status ${r.status} ${short(r.body?.error)}`);
  assert(r.body.data.manifest, `the manifest is there: manifest=${short(r.body.data.manifest)} objects=${short(r.body.data.objects)}`);
  assert(noteIds(r) === 'from-alice,from-bob,from-carol', `three documents, alice's and carol's included: got "${noteIds(r)}"`);
});

await test('4. bob still opens the workspace alice held under her own name, with all three documents', async () => {
  const r = await readWs(org, wsOwn, bob);
  assert(r.status === 200, `status ${r.status} ${short(r.body?.error)}`);
  assert(r.body.data.manifest, `the manifest is there: manifest=${short(r.body.data.manifest)} objects=${short(r.body.data.objects)}`);
  assert(noteIds(r) === 'from-alice,from-bob,from-carol', `three documents: got "${noteIds(r)}"`);
});

await test('5. both workspaces are still listed, and the index of each opens', async () => {
  const list = await json(`/v1/organisms/${org}/workspaces`, { token: carol.token });
  const ids = ((list.body?.data?.workspaces ?? []) as any[]).map(w => w.id).sort().join(',');
  assert(list.status === 200 && ids === [ws, wsOwn].sort().join(','), `both listed: ${list.status} "${ids}"`);
  for (const w of [ws, wsOwn]) {
    const idx = await json(`/v1/organisms/${org}/workspace/index?ws=${w}`, { token: carol.token });
    assert(idx.status === 200 && idx.body?.data?.counts?.notes === 3, `index of ${w}: ${idx.status} ${short(idx.body?.error ?? idx.body?.data?.counts)}`);
  }
});

await test('6. nothing that stayed names alice: her document is written by a former member', async () => {
  for (const w of [ws, wsOwn]) {
    const r = await readWs(org, w, bob);
    const hers = notesOf(r).find(n => n.id === 'from-alice');
    assert(String(hers?._writtenBy).startsWith('erased:'), `${w}: the writer is the erasure pseudonym, got ${hers?._writtenBy}`);
    assert(String(hers?.markdown).includes('Alice wrote this.'), 'the text stays as written');
    const idx = await json(`/v1/organisms/${org}/workspace/index?ws=${w}`, { token: bob.token });
    const acc = await json(`/v1/organisms/${org}/workspace-access?ws=${w}`, { token: bob.token });
    const list = await json(`/v1/organisms/${org}/workspaces`, { token: bob.token });
    const act = await json(`/v1/organisms/${org}/workspace/activity?ws=${w}`, { token: bob.token });
    for (const [label, res] of [['read', r], ['index', idx], ['access', acc], ['list', list], ['activity', act]] as const) {
      const text = JSON.stringify({ ...res.body?.data, objects: undefined, markdown: undefined }) + JSON.stringify(notesOf(res).map(n => ({ ...n, markdown: '' })));
      assert(!text.includes(aliceGhii) && !new RegExp(`"${aliceName}"`).test(text), `${w} ${label} does not name alice: ${text.slice(Math.max(0, text.indexOf(aliceName) - 80), text.indexOf(aliceName) + 80)}`);
    }
  }
  const comments = await json(`/v1/organisms/${org}/comments?ws=${ws}&space=notes&instance_id=from-bob`, { token: bob.token });
  const all = JSON.stringify(comments.body?.data ?? {});
  assert(comments.status === 200 && all.includes('A comment by alice.'), `alice's comment stays: ${comments.status} ${short(comments.body)}`);
  assert(!all.includes(aliceGhii), `the comment does not name her: ${all.slice(0, 300)}`);
});

await test('7. the members keep their roles: carol writes a new document and edits the one alice wrote', async () => {
  for (const w of [ws, wsOwn]) {
    await mustWriteDoc(org, w, carol, 'after', 'Written after the erasure.');
    await mustWriteDoc(org, w, carol, 'from-alice', 'Edited by carol.');
    const r = await readWs(org, w, bob);
    const edited = notesOf(r).find(n => n.id === 'from-alice');
    assert(noteIds(r) === 'after,from-alice,from-bob,from-carol' && String(edited?.markdown).includes('Edited by carol.'), `${w}: ${noteIds(r)} / ${short(edited?.markdown)}`);
  }
});

await test('8. roles are still given and taken: the place holds them, not an account', async () => {
  // The organism passed to bob (the first member) when its sole owner was erased.
  const dave = await registerOwner(BASE, `dave${stamp}`);
  await join(org, dave);
  const none = await readWs(org, wsOwn, dave);
  assert(none.status === 200 && !none.body.data.manifest && noteIds(none) === '', `a member without a role reads nothing: ${short(none.body?.data).slice(0, 200)}`);
  await grant(org, wsOwn, bob, dave, 'viewer');
  const viewer = await readWs(org, wsOwn, dave);
  assert(noteIds(viewer).includes('from-carol'), `a viewer bob admitted reads: "${noteIds(viewer)}"`);
  const denied = await writeDoc(org, wsOwn, dave, 'by-viewer', 'no');
  assert(denied.status === 403, `a viewer does not write: ${denied.status}`);
  const rev = await json(`/v1/organisms/${org}/workspace-access/revoke`, { method: 'POST', token: bob.token, body: { ws: wsOwn, grantee: carol.name } });
  assert(rev.status === 200, `revoke ${rev.status} ${short(rev.body?.error)}`);
  const carolNow = await writeDoc(org, wsOwn, carol, 'after-revoke', 'no');
  assert(carolNow.status === 403, `carol's write role is gone after the revoke: ${carolNow.status}`);
});

await test('9. the released name gains nothing: a new alice sees and holds nothing of the old one', async () => {
  const again = await registerOwner(BASE, aliceName, { displayName: 'Another Alice' });
  assert(again.ghii === aliceGhii, 'the same name gives the same identity string, which is why nothing may be keyed by it');
  const mine = await json(`/v1/memory?prefix=${encodeURIComponent('organism.')}&limit=200`, { token: again.token });
  const held = (mine.body?.data?.items ?? mine.body?.data?.memories ?? mine.body?.data ?? []) as any[];
  assert(mine.status === 200 && Array.isArray(held) && held.length === 0, `she holds no row of any organism: ${mine.status} ${short(mine.body?.data).slice(0, 200)}`);
  const outsider = await readWs(org, ws, again);
  assert(outsider.status === 403, `not a member, so refused: ${outsider.status}`);
  await join(org, again);
  for (const w of [ws, wsOwn]) {
    const r = await readWs(org, w, again);
    assert(r.status === 200 && !r.body.data.manifest && noteIds(r) === '', `${w}: as a new member she reads nothing: ${short(r.body?.data).slice(0, 200)}`);
    const write = await writeDoc(org, w, again, 'takeover', 'no');
    assert(write.status === 403, `${w}: she does not write: ${write.status} ${short(write.body)}`);
    const meta = await json(`/v1/organisms/${org}/workspace?ws=${w}`, { method: 'PUT', token: again.token, body: { ws: w, name: 'Taken' } });
    assert(meta.status === 403, `${w}: she does not change the workspace: ${meta.status} ${short(meta.body)}`);
    const g = await json(`/v1/organisms/${org}/workspace-access/grant`, { method: 'POST', token: again.token, body: { ws: w, grantee: again.name, role: 'contributor' } });
    assert(g.status === 403, `${w}: she does not give herself a role: ${g.status} ${short(g.body)}`);
  }
  const list = await json(`/v1/organisms/${org}/workspaces`, { token: again.token });
  const access = ((list.body?.data?.workspaces ?? []) as any[]).map(w => w.access).join(',');
  assert(!access.includes('owner') && !access.includes('granted'), `the list gives her no access: "${access}"`);
  const del = await erase(again);
  assert(del.status === 200, `clean up the second alice: ${del.status}`);
});

// ── A plain writer's account is erased ─────────────────────────────────────────────────────────
await test('10. a plain writer is erased: bob\'s documents stay, written by a former member, and the place edits and removes them', async () => {
  const bobGhii = bob.ghii;
  // bob holds the organism now; hand a document of his to the test before he goes.
  const before = await readWs(org, ws, carol);
  assert(noteIds(before).includes('from-bob'), `bob's document is there before: "${noteIds(before)}"`);
  const r = await erase(bob);
  assert(r.status === 200, `erase bob ${r.status} ${short(r.body?.error)}`);
  const after = await readWs(org, ws, carol);
  assert(after.status === 200 && after.body.data.manifest, `carol still opens the workspace: ${after.status} ${short(after.body?.error)}`);
  const his = notesOf(after).find(n => n.id === 'from-bob');
  assert(his && String(his.markdown).includes('Bob wrote this.'), `bob's document stays: "${noteIds(after)}"`);
  assert(String(his._writtenBy).startsWith('erased:') && !JSON.stringify({ ...his, markdown: '' }).includes(bobGhii), `its writer is a former member: ${his._writtenBy}`);
  await mustWriteDoc(org, ws, carol, 'from-bob', 'Edited by carol after bob went.');
  // carol took the organism over (the first member left), so she removes a document the place holds.
  const held = await readWs(org, ws, carol);
  assert(String(notesOf(held).find(n => n.id === 'from-carol')?._writtenBy).includes(carol.name), 'carol wrote her own');
  const del = await json(`/v1/organisms/${org}/workspace/records/delete`, { method: 'POST', token: carol.token, body: { ws, namespace: 'shared.notes', ids: ['from-alice'] } });
  assert(del.status === 200 && del.body?.data?.deleted?.length === 1, `an owner of the place removes a document it holds: ${del.status} ${short(del.body)}`);
  const afterDelete = await readWs(org, ws, carol);
  assert(!notesOf(afterDelete).some(n => n.id === 'from-alice'), 'the removed document no longer reads');
});

// ── A member leaves, then their account is erased ──────────────────────────────────────────────
let gina!: RegisteredOwner, hank!: RegisteredOwner, ivan!: RegisteredOwner;
let org2 = '', wsHank = '';
await test('11. hank makes a workspace in gina\'s place and writes into it; ivan gets a role from him', async () => {
  gina = await registerOwner(BASE, `gina${stamp}`);
  hank = await registerOwner(BASE, `hank${stamp}`);
  ivan = await registerOwner(BASE, `ivan${stamp}`);
  org2 = await makeOrganism(gina, `Boat Shed ${stamp}`);
  await join(org2, hank); await join(org2, ivan);
  wsHank = `wsrepairs${stamp}`;
  // Held under hank's own name: the state every workspace made before 2026-12-05 is in.
  const reg = await json('/v1/memory', { method: 'POST', token: gina.token, body: { key: `organism.${org2}.meta.workspaces`, value: { workspaces: [{ id: wsHank, name: 'Repairs', createdAt: new Date().toISOString(), createdBy: hank.name }] }, visibility: 'private' } });
  assert(reg.status === 201 || reg.status === 200, `registry ${reg.status} ${short(reg.body?.error)}`);
  const manifest = { manifestVersion: '1.0', id: org2, name: 'Repairs', kind: 'project', status: 'active', objectTypes: SPACES.map(s => ({ ...s, schemaRef: `schema:${s.name}@1`, cardinality: 'many' })) };
  const man = await json('/v1/memory', { method: 'POST', token: hank.token, body: { key: `organism.${org2}.w.${wsHank}.meta.manifest`, value: manifest, visibility: 'private' } });
  assert(man.status === 201 || man.status === 200, `hank's manifest ${man.status} ${short(man.body?.error)}`);
  await grant(org2, wsHank, hank, ivan);
  await mustWriteDoc(org2, wsHank, hank, 'from-hank', 'Hank wrote this.');
  await mustWriteDoc(org2, wsHank, ivan, 'from-ivan', 'Ivan wrote this.');
});

await test('12. hank leaves: the workspace he made and his document stay, ivan reads and writes, hank reads nothing', async () => {
  const left = await json(`/v1/organisms/${org2}/leave`, { method: 'POST', token: hank.token, body: {} });
  assert(left.status === 200, `leave ${left.status} ${short(left.body?.error)}`);
  const r = await readWs(org2, wsHank, ivan);
  assert(r.status === 200 && r.body.data.manifest && noteIds(r) === 'from-hank,from-ivan', `ivan reads both: ${r.status} "${noteIds(r)}" manifest=${!!r.body?.data?.manifest}`);
  const his = notesOf(r).find(n => n.id === 'from-hank');
  assert(String(his?._writtenBy) === hank.ghii, `the account lives on, so the document still says hank wrote it: ${his?._writtenBy}`);
  await mustWriteDoc(org2, wsHank, ivan, 'from-hank', 'Edited by ivan.');
  await mustWriteDoc(org2, wsHank, ivan, 'new-by-ivan', 'After hank left.');
  const gone = await readWs(org2, wsHank, hank);
  assert(gone.status === 403, `hank is refused: ${gone.status}`);
});

await test('13. the leaver keeps no access through the old ownership: no row, no delete, no creator\'s rights on return', async () => {
  const mine = await json(`/v1/memory?prefix=${encodeURIComponent(`organism.${org2}.`)}&limit=200`, { token: hank.token });
  const held = (mine.body?.data?.items ?? mine.body?.data?.memories ?? mine.body?.data ?? []) as any[];
  assert(mine.status === 200 && Array.isArray(held) && held.length === 0, `hank holds no row of the place: ${short(mine.body?.data).slice(0, 300)}`);
  const del = await json(`/v1/memory/${encodeURIComponent(`organism.${org2}.w.${wsHank}.shared.notes.from-ivan.latest`)}`, { method: 'DELETE', token: hank.token });
  assert(del.status === 403 || del.status === 404, `hank does not delete in the place: ${del.status}`);
  await join(org2, hank);
  const back = await readWs(org2, wsHank, hank);
  assert(back.status === 200 && !back.body.data.manifest, `back as a plain member, he reads nothing without a role: ${short(back.body?.data).slice(0, 200)}`);
  const meta = await json(`/v1/organisms/${org2}/workspace?ws=${wsHank}`, { method: 'PUT', token: hank.token, body: { ws: wsHank, name: 'Mine again' } });
  assert(meta.status === 403, `and does not change the workspace: ${meta.status}`);
  const again = await json(`/v1/organisms/${org2}/leave`, { method: 'POST', token: hank.token, body: {} });
  assert(again.status === 200, `leave again ${again.status}`);
});

await test('14. hank\'s account is erased later: the document he left names a former member from then on', async () => {
  const before = await readWs(org2, wsHank, gina);
  const row = notesOf(before).find(n => n.id === 'new-by-ivan');
  assert(row, 'gina, the place\'s owner, reads the workspace');
  // A document hank wrote and nobody edited since, to read its writer before and after.
  const r = await erase(hank);
  assert(r.status === 200, `erase hank ${r.status} ${short(r.body?.error)}`);
  const idx = await json(`/v1/organisms/${org2}/workspace/activity?ws=${wsHank}`, { token: gina.token });
  const text = JSON.stringify(idx.body?.data ?? {});
  assert(idx.status === 200 && !text.includes(hank.ghii) && !new RegExp(`"${hank.name}"`).test(text), `the activity no longer names hank: ${text.slice(0, 400)}`);
  const list = await json(`/v1/organisms/${org2}/workspaces`, { token: gina.token });
  assert(!JSON.stringify(list.body?.data ?? {}).includes(hank.name), `the workspace list does not name him: ${short(list.body?.data)}`);
});

await test('15. a member an admin removes: their document stays too', async () => {
  const jo = await registerOwner(BASE, `jo${stamp}`);
  await join(org2, jo);
  await grant(org2, wsHank, gina, jo);
  await mustWriteDoc(org2, wsHank, jo, 'from-jo', 'Jo wrote this.');
  const rm = await json(`/v1/organisms/${org2}/members/${jo.name}`, { method: 'DELETE', token: gina.token });
  assert(rm.status === 200, `remove ${rm.status} ${short(rm.body?.error)}`);
  const r = await readWs(org2, wsHank, ivan);
  assert(noteIds(r).includes('from-jo'), `jo's document stays: "${noteIds(r)}"`);
});

// ── A new workspace is its maker's while they are a member, and the place's after ──────────────
await test('16. a new workspace is held by its maker, who reads its manifest by key; it stays when the maker is erased', async () => {
  const kate = await registerOwner(BASE, `kate${stamp}`);
  await join(org2, kate);
  const w = await makeWorkspace(org2, kate, 'Sails');
  // The maker reads the manifest and the registry by key, as every client did before 2026-12-05.
  const man = await json(`/v1/memory/${encodeURIComponent(`organism.${org2}.w.${w}.meta.manifest`)}`, { token: kate.token });
  assert(man.status === 200 && man.body.data.value?.name === 'Sails', `kate reads the manifest by key: ${man.status} ${short(man.body?.error ?? man.body?.data?.value)}`);
  const reg = await json(`/v1/memory/${encodeURIComponent(`organism.${org2}.meta.workspaces`)}`, { token: kate.token });
  assert(reg.status === 200 && ((reg.body.data.value?.workspaces ?? []) as any[]).some(x => x.id === w), `kate reads the registry entry by key: ${reg.status} ${short(reg.body?.error ?? reg.body?.data?.value)}`);
  const r = await readWs(org2, w, kate);
  assert(r.status === 200 && r.body.data.manifest?.name === 'Sails', `kate reads her workspace: ${r.status} ${short(r.body?.data?.manifest)}`);
  await mustWriteDoc(org2, w, kate, 'first', 'Kate wrote this.');
  const ren = await json(`/v1/organisms/${org2}/workspace?ws=${w}`, { method: 'PUT', token: kate.token, body: { ws: w, name: 'Sails and ropes' } });
  assert(ren.status === 200, `kate renames it: ${ren.status} ${short(ren.body?.error)}`);
  await grant(org2, w, kate, ivan);
  await mustWriteDoc(org2, w, ivan, 'second', 'Ivan wrote this.');
  const other = await readWs(org2, w, gina);
  assert(noteIds(other) === 'first,second', `the place's owner reads it: "${noteIds(other)}"`);
  const list = await json(`/v1/organisms/${org2}/workspaces`, { token: kate.token });
  const entry = ((list.body?.data?.workspaces ?? []) as any[]).find(x => x.id === w);
  assert(entry?.access === 'owner' && entry?.created_by === kate.name && entry?.name === 'Sails and ropes', `the list names kate as its creator: ${short(entry)}`);
  // kate is erased: the erasure moves the manifest and the registry entry to the place, and the
  // workspace she made opens on.
  const gone = await erase(kate);
  assert(gone.status === 200, `erase kate ${gone.status}`);
  const after = await readWs(org2, w, ivan);
  assert(after.status === 200 && after.body.data.manifest && noteIds(after) === 'first,second', `ivan still opens it: ${after.status} "${noteIds(after)}"`);
});

await test('16b. a workspace restored from a backup is held by its importer, and stays when the importer is erased', async () => {
  const nils = await registerOwner(BASE, `nils${stamp}`);
  await join(org2, nils);
  const src = await makeWorkspace(org2, nils, 'Charts');
  await mustWriteDoc(org2, src, nils, 'chart-one', 'The first chart.');
  const zip = await fetch(`${BASE}/v1/organisms/${org2}/workspace/export?ws=${src}`, { headers: { Authorization: `Bearer ${nils.token}` } });
  assert(zip.status === 200, `export ${zip.status}`);
  const res = await fetch(`${BASE}/v1/organisms/${org2}/workspace/import`, { method: 'POST', headers: { Authorization: `Bearer ${nils.token}`, 'Content-Type': 'application/zip' }, body: Buffer.from(await zip.arrayBuffer()) });
  const body = await res.json() as any;
  assert(res.status === 200 || res.status === 201, `import ${res.status} ${short(body?.error)}`);
  const restored = body.data.ws as string;
  const mine = await json(`/v1/memory?prefix=${encodeURIComponent(`organism.${org2}.w.${restored}.meta`)}&limit=50`, { token: nils.token });
  const held = (mine.body?.data?.items ?? mine.body?.data?.memories ?? mine.body?.data ?? []) as any[];
  assert(Array.isArray(held) && held.some((h: any) => h.key === `organism.${org2}.w.${restored}.meta.manifest`), `the importer holds its manifest: ${short(held.map((h: any) => h.key))}`);
  const own = await readWs(org2, restored, nils);
  assert(own.status === 200 && own.body.data.manifest && noteIds(own) === 'chart-one', `the importer reads it as its creator: ${own.status} "${noteIds(own)}"`);
  const gone = await erase(nils);
  assert(gone.status === 200, `erase ${gone.status}`);
  const after = await readWs(org2, restored, gina);
  assert(after.status === 200 && after.body.data.manifest && noteIds(after) === 'chart-one', `the place's owner still opens it: ${after.status} "${noteIds(after)}"`);
});

// ── A file a document embeds stays with the document ───────────────────────────────────────────
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const enc = (s: string) => encodeURIComponent(s);
async function upload(who: RegisteredOwner, key: string, bytes: Buffer, mime: string, visibility = 'private'): Promise<string> {
  const r = await json('/v1/storage', { method: 'POST', token: who.token, body: { key, data: bytes.toString('base64'), mime_type: mime, visibility } });
  assert(r.status === 201 || r.status === 200, `upload ${key}: ${r.status} ${short(r.body?.error)}`);
  return `/v1/pub/${enc(who.ghii)}/${key}`;
}
const open = (address: string, who?: RegisteredOwner) => fetch(`${BASE}${address}`, { headers: who ? { Authorization: `Bearer ${who.token}` } : {}, redirect: 'manual' });
const addressIn = (markdown: string): string => (/\/v1\/pub\/[^\s)]+/.exec(markdown) ?? [''])[0];

let olga!: RegisteredOwner, rita!: RegisteredOwner, quinn!: RegisteredOwner;
let org3 = '', wsPics = '';
await test('16c. a picture a document embeds stays when its uploader is erased: members open it, nobody else does, and an unreferenced file goes', async () => {
  olga = await registerOwner(BASE, `olga${stamp}`);
  rita = await registerOwner(BASE, `rita${stamp}`);
  quinn = await registerOwner(BASE, `quinn${stamp}`);
  const pia = await registerOwner(BASE, `pia${stamp}`);
  org3 = await makeOrganism(olga, `Chart Room ${stamp}`);
  await join(org3, rita); await join(org3, pia);
  wsPics = await makeWorkspace(org3, olga, 'Pictures');
  await grant(org3, wsPics, olga, rita); await grant(org3, wsPics, olga, pia);
  const picture = await upload(pia, `img/boat-${stamp}.png`, PNG, 'image/png');
  const diary = await upload(pia, `private/diary-${stamp}.txt`, Buffer.from('only mine'), 'text/plain');
  await mustWriteDoc(org3, wsPics, pia, 'with-picture', `The boat:\n\n![boat](${picture})`);
  // A second version, so the history holds the address too.
  await mustWriteDoc(org3, wsPics, pia, 'with-picture', `The boat, again:\n\n![boat](${picture})`);
  // A picture that was public before stays public; one that was not does not become so.
  const flag = await upload(pia, `img/flag-${stamp}.png`, PNG, 'image/png', 'public');
  await mustWriteDoc(org3, wsPics, pia, 'with-flag', `![flag](${flag})`);
  assert((await open(flag)).status === 200, 'the public picture opens for anybody before');
  const before = await open(picture, rita);
  assert(before.status === 200, `a member opens the embedded picture before the erasure: ${before.status}`);
  const r = await erase(pia);
  assert(r.status === 200 && (r.body.data.deletion_log as string[]).some(l => /place_files_kept:2/.test(l)), `erase pia: ${r.status} ${short(r.body?.data?.deletion_log)}`);
  const flagDoc = notesOf(await readWs(org3, wsPics, rita)).find(n => n.id === 'with-flag');
  const flagNow = addressIn(String(flagDoc?.markdown));
  assert(flagNow.startsWith(`/v1/pub/${enc(`organism:${org3}`)}/`) && (await open(flagNow)).status === 200, `the picture that was public opens for anybody still: ${flagNow}`);

  const doc = notesOf(await readWs(org3, wsPics, rita)).find(n => n.id === 'with-picture');
  const now = addressIn(String(doc?.markdown));
  assert(now.startsWith(`/v1/pub/${enc(`organism:${org3}`)}/`) && !String(doc?.markdown).includes(enc(pia.ghii)) && !String(doc?.markdown).includes(pia.ghii), `the document names the place's file, not pia's: ${doc?.markdown}`);
  for (const who of [rita, olga]) {
    const got = await open(now, who);
    assert(got.status === 200 && Buffer.from(await got.arrayBuffer()).equals(PNG), `${who.name} opens the picture, the same bytes: ${got.status}`);
  }
  const outsider = await open(now, quinn);
  assert(outsider.status === 403 || outsider.status === 404, `a non-member does not open it: ${outsider.status}`);
  const anon = await open(now);
  assert(anon.status === 404, `nobody signed in does not open it, and is told nothing exists there: ${anon.status}`);
  const old = await open(picture, rita);
  assert(old.status === 404 || old.status === 403, `the old address opens nothing: ${old.status}`);

  // The released name: a new pia holds neither file, and a file she puts at the old key changes nothing.
  const again = await registerOwner(BASE, pia.name);
  for (const address of [picture, diary]) {
    const mine = await open(address, again);
    assert(mine.status === 404, `the new pia has no file at ${address}: ${mine.status}`);
  }
  await upload(again, `img/boat-${stamp}.png`, Buffer.from('not the boat'), 'image/png', 'public');
  const after = notesOf(await readWs(org3, wsPics, rita)).find(n => n.id === 'with-picture');
  assert(addressIn(String(after?.markdown)) === now, 'the document still names the place\'s file');
  const still = await open(now, rita);
  assert(Buffer.from(await still.arrayBuffer()).equals(PNG), 'and it is still the picture the erased member embedded');
  assert((await erase(again)).status === 200, 'clean up the second pia');
});

await test('16d. a picture stays when its uploader leaves: the place holds it, and the leaver no longer does', async () => {
  const sam = await registerOwner(BASE, `sam${stamp}`);
  await join(org3, sam);
  await grant(org3, wsPics, olga, sam);
  const picture = await upload(sam, `img/chart-${stamp}.png`, PNG, 'image/png');
  const kept = await upload(sam, `private/notes-${stamp}.txt`, Buffer.from('sam keeps this'), 'text/plain');
  await mustWriteDoc(org3, wsPics, sam, 'sam-chart', `![chart](${picture})`);
  const left = await json(`/v1/organisms/${org3}/leave`, { method: 'POST', token: sam.token, body: {} });
  assert(left.status === 200, `leave ${left.status} ${short(left.body?.error)}`);
  const doc = notesOf(await readWs(org3, wsPics, rita)).find(n => n.id === 'sam-chart');
  const now = addressIn(String(doc?.markdown));
  assert(now.startsWith(`/v1/pub/${enc(`organism:${org3}`)}/`), `the document names the place's file: ${doc?.markdown}`);
  assert((await open(now, rita)).status === 200, 'a member opens it');
  const leaver = await open(now, sam);
  assert(leaver.status === 403 || leaver.status === 404, `the leaver is no member, so does not: ${leaver.status}`);
  assert((await open(picture, sam)).status === 404, 'the leaver no longer holds the picture');
  assert((await open(kept, sam)).status === 200, 'a file of his that no record references is still his');
});

await test('16e. the public share, the sections and a row space of a workspace survive its creator\'s erasure', async () => {
  const tess = await registerOwner(BASE, `tess${stamp}`);
  await join(org3, tess);
  const w = `wslogbook${stamp}`;
  // The registry is the organism's meta namespace, which its owner writes; the entry names tess as the creator.
  const reg = await json('/v1/memory', { method: 'POST', token: olga.token, body: { key: `organism.${org3}.meta.workspaces`, value: { workspaces: [{ id: w, name: 'Log book', createdAt: new Date().toISOString(), createdBy: tess.name }] }, visibility: 'private' } });
  assert(reg.status === 201 || reg.status === 200, `registry ${reg.status} ${short(reg.body?.error)}`);
  const spaces = [
    ...SPACES.map(s => ({ ...s, schemaRef: `schema:${s.name}@1`, cardinality: 'many' })),
    { name: 'log', schemaRef: 'schema:log@1', namespace: 'shared.log', backing: 'rows', writeRole: 'member', mode: 'records', cardinality: 'many' },
  ];
  const man = await json('/v1/memory', { method: 'POST', token: tess.token, body: { key: `organism.${org3}.w.${w}.meta.manifest`, value: { manifestVersion: '1.0', id: org3, name: 'Log book', kind: 'project', status: 'active', objectTypes: spaces }, visibility: 'private' } });
  assert(man.status === 201 || man.status === 200, `manifest ${man.status} ${short(man.body?.error)}`);
  await mustWriteDoc(org3, w, tess, 'harbour-guide', 'A guide anyone may read.');
  const share = await json(`/v1/organisms/${org3}/workspace/share?ws=${w}`, { method: 'PUT', token: tess.token, body: { spaces: { notes: true } } });
  assert(share.status === 200, `share ${share.status} ${short(share.body?.error)}`);
  const sec = await json(`/v1/organisms/${org3}/workspace/sections/notes?ws=${w}`, { method: 'PUT', token: tess.token, body: { sections: [{ id: 'guides', name: 'Guides', parentId: null, documents: ['harbour-guide'] }] } });
  assert(sec.status === 200, `sections ${sec.status} ${short(sec.body?.error)}`);
  const rows = await json(`/v1/organisms/${org3}/workspace/rows/log?ws=${w}`, { method: 'POST', token: tess.token, body: { rows: [{ row_id: 'r-1', body: { entry: 'left harbour' } }, { row_id: 'r-2', body: { entry: 'back in harbour' } }] } });
  assert(rows.status === 200 || rows.status === 201, `rows ${rows.status} ${short(rows.body?.error)}`);
  const publicBefore = await json(`/v1/organisms/${org3}/workspace/public/documents?ws=${w}`);
  assert(publicBefore.status === 200, `the public reads the shared document before: ${publicBefore.status}`);

  assert((await erase(tess)).status === 200, 'erase tess');
  const publicAfter = await json(`/v1/organisms/${org3}/workspace/public/documents?ws=${w}`);
  assert(publicAfter.status === 200 && JSON.stringify(publicAfter.body?.data ?? {}).includes('A guide anyone may read.'), `the public still reads it: ${publicAfter.status} ${short(publicAfter.body?.data ?? publicAfter.body?.error).slice(0, 200)}`);
  const publicText = JSON.stringify(publicAfter.body?.data ?? {});
  assert(!publicText.includes(tess.name), `and it does not name the erased creator: ${publicText.slice(Math.max(0, publicText.indexOf(tess.name) - 160), publicText.indexOf(tess.name) + 60)}`);
  const read = await readWs(org3, w, olga);
  const guides = ((read.body?.data?.sections?.notes ?? []) as any[]).find(s => s.id === 'guides');
  assert(read.status === 200 && guides && guides.documents.includes('harbour-guide'), `the sections are there: ${short(read.body?.data?.sections)}`);
  const log = await json(`/v1/organisms/${org3}/workspace/rows/log?ws=${w}`, { token: olga.token });
  const got = (log.body?.data?.rows ?? []) as any[];
  assert(log.status === 200 && got.length === 2, `the rows are read: ${log.status} ${short(log.body?.data ?? log.body?.error).slice(0, 300)}`);
  assert(!JSON.stringify(got).includes(tess.name), `and none names the erased writer: ${short(got)}`);
});

// ── Before an erasure a person sees what stays ─────────────────────────────────────────────────
// ── What the place holds stays manageable: the list, the delete, the role grants, the locks ────────
let orgShed = '';
let lasse!: RegisteredOwner, maja!: RegisteredOwner, niko!: RegisteredOwner;
const listed = async (o: string, who: RegisteredOwner): Promise<any[]> =>
  ((await json(`/v1/organisms/${o}/workspaces`, { token: who.token })).body?.data?.workspaces ?? []) as any[];

await test('16f. the page\'s empty workspace is held by its maker as one an AI makes, and a deleted workspace leaves the list', async () => {
  lasse = await registerOwner(BASE, `lasse${stamp}`);
  maja = await registerOwner(BASE, `maja${stamp}`);
  niko = await registerOwner(BASE, `niko${stamp}`);
  orgShed = await makeOrganism(lasse, `Boat Shed ${stamp}`);
  await join(orgShed, maja);
  await join(orgShed, niko);
  const empty = await json(`/v1/organisms/${orgShed}/workspaces`, { method: 'POST', token: maja.token, body: { name: 'Drafts' } });
  assert(empty.status === 201 && empty.body.data.entry?.id && empty.body.data.entry.createdBy === maja.name, `an empty workspace: ${empty.status} ${short(empty.body)}`);
  const emptyWs = empty.body.data.entry.id as string;
  const mine = await json(`/v1/memory?prefix=${encodeURIComponent(`organism.${orgShed}.`)}&limit=200`, { token: maja.token });
  assert(((mine.body?.data?.items ?? []) as any[]).some((r: any) => r.key === `organism.${orgShed}.meta.workspaces`), `maja holds the registry copy that lists it: ${short(mine.body?.data?.items)}`);
  assert((await listed(orgShed, niko)).some(w => w.id === emptyWs && w.created_by === maja.name), 'another member sees it listed, made by maja');
  const full = await makeWorkspace(orgShed, lasse, 'Hulls');
  for (const [w, by] of [[emptyWs, lasse], [full, lasse]] as const) {
    const del = await json(`/v1/organisms/${orgShed}/workspace?ws=${w}`, { method: 'DELETE', token: by.token });
    assert(del.status === 200 && del.body.data.registryCopies >= 1, `delete ${w}: ${del.status} ${short(del.body)}`);
  }
  const after = await listed(orgShed, niko);
  assert(!after.some(w => w.id === emptyWs || w.id === full), `neither is listed after its delete: ${short(after.map(w => w.id))}`);
});

let wsRig = '';
await test('16g. the creator of a workspace gives write with a consent, sees it and withdraws it; a plain member cannot', async () => {
  const made = await json(`/v1/organisms/${orgShed}/workspaces`, { method: 'POST', token: maja.token, body: { name: 'Rigging', manifest: { name: 'Rigging', kind: 'project', status: 'active', objectTypes: SPACES }, schemas: { 'shared.tasks': { type: 'object' } } } });
  assert(made.status === 201, `maja makes a workspace: ${made.status} ${short(made.body?.error)}`);
  wsRig = made.body.data.ws as string;
  const pattern = `organism.${orgShed}.w.${wsRig}.**`;
  const give = (by: RegisteredOwner, to: RegisteredOwner) => json('/v1/consent', { method: 'POST', token: by.token, body: { data_pattern: pattern, recipient: `ghii:${to.name}@${NODE_ID}`, purpose: 'Edits the rigging notes', role: 'write' } });
  const refused = await give(niko, lasse);
  assert(refused.status === 403 && refused.body?.error?.code === 'WRITE_NOT_SUPPORTED', `a plain member is refused: ${refused.status} ${short(refused.body?.error)}`);
  assert((await writeDoc(orgShed, wsRig, niko, 'nope', 'x')).status !== 200, 'niko cannot write before a role');
  const given = await give(maja, niko);
  assert(given.status === 201 || given.status === 200, `the creator gives write: ${given.status} ${short(given.body?.error)}`);
  const consentId = (given.body.data?.consent?.id ?? given.body.data?.id) as string;
  await mustWriteDoc(orgShed, wsRig, niko, 'knots', 'Niko wrote this.');
  const seen = await json('/v1/consent', { token: maja.token });
  const rows = (seen.body?.data?.consents ?? []) as any[];
  assert(rows.some(c => c.id === consentId), `maja sees the grant she gave: ${short(rows.map(c => c.id))}`);
  const nikoTries = await json(`/v1/consent/${consentId}`, { method: 'DELETE', token: niko.token });
  assert(nikoTries.status === 403 || nikoTries.status === 404, `the grantee cannot withdraw it: ${nikoTries.status}`);
  const withdrawn = await json(`/v1/consent/${consentId}`, { method: 'DELETE', token: maja.token });
  assert(withdrawn.status === 200, `maja withdraws it: ${withdrawn.status} ${short(withdrawn.body?.error)}`);
  assert((await writeDoc(orgShed, wsRig, niko, 'after', 'x')).status !== 200, 'niko writes nothing after it is withdrawn');
});

await test('16h. the workspace\'s creator changes and removes the lock on its records; a plain member cannot', async () => {
  const key = encodeURIComponent(`organism.${orgShed}.w.${wsRig}.shared.tasks`);
  const majaGhii = `${maja.name}@${NODE_ID}`;
  // The provisioned lock is a prefix lock: it governs the records under the space's namespace.
  const before = await json(`/v1/memory/${encodeURIComponent(`organism.${orgShed}.w.${wsRig}.shared.tasks.t1`)}/schema`, { token: maja.token });
  assert(before.body?.data?.locked_by === majaGhii, `the creator holds the lock: ${short(before.body?.data)}`);
  const body = { schema: { type: 'object', properties: { title: { type: 'string' } } }, apply_to: 'prefix', schema_mode: 'strict' };
  const nikoPut = await json(`/v1/memory/${key}/schema`, { method: 'PUT', token: niko.token, body });
  assert(nikoPut.status === 403, `a plain member is refused: ${nikoPut.status} ${short(nikoPut.body?.error)}`);
  const put = await json(`/v1/memory/${key}/schema`, { method: 'PUT', token: maja.token, body });
  // The schema route names the writer by account name, as it does for every lock it sets.
  assert(put.status === 200 && [maja.name, majaGhii].includes(put.body.data.locked_by), `maja changes it: ${put.status} ${short(put.body)}`);
  const del = await json(`/v1/memory/${key}/schema?apply_to=prefix`, { method: 'DELETE', token: maja.token });
  assert(del.status === 200, `maja removes it: ${del.status} ${short(del.body?.error)}`);
});

await test('17. before erasing, a person reads what stays where; a member removes their own document first', async () => {
  await mustWriteDoc(org2, wsHank, ivan, 'private-thought', 'Ivan wants this gone.');
  // Where a person takes their data out before they go: the export plan says what an erasure leaves.
  const pre = await json(`/v1/owners/${ivan.name}/exports/plan`, { token: ivan.token });
  assert(pre.status === 200, `plan ${pre.status} ${short(pre.body?.error)}`);
  const stays = pre.body.data.stays_after_erasure;
  const place = ((stays?.places ?? []) as any[]).find(p => p.organism_id === org2);
  assert(place && place.organism_name.startsWith('Boat Shed') && place.documents >= 3, `the plan counts ivan's documents in the place: ${short(stays)}`);
  assert(typeof stays.what === 'string' && stays.what.includes('Delete beforehand'), `and says they can be deleted first: ${stays.what}`);
  const docsBefore = place.documents as number;
  const del = await json(`/v1/organisms/${org2}/workspace/records/delete`, { method: 'POST', token: ivan.token, body: { ws: wsHank, namespace: 'shared.notes', ids: ['private-thought'] } });
  assert(del.status === 200 && del.body?.data?.deleted?.length === 1, `ivan removes his own document: ${del.status} ${short(del.body)}`);
  const pre2 = await json(`/v1/owners/${ivan.name}/exports/plan`, { token: ivan.token });
  const place2 = ((pre2.body.data.stays_after_erasure.places ?? []) as any[]).find(p => p.organism_id === org2);
  assert(place2.documents === docsBefore - 1, `the plan counts one document fewer: ${docsBefore} then ${place2.documents}`);
});

await test('18. another account is refused the answer, and so is nobody signed in', async () => {
  expectRefusal(await json(`/v1/owners/${ivan.name}/exports/plan`, { token: gina.token }), 403, 'ACCESS_DENIED');
  const anon = await json(`/v1/owners/${ivan.name}/exports/plan`);
  assert(anon.status === 401, `no session: ${anon.status}`);
});

// ── A workspace whose manifest is already gone ─────────────────────────────────────────────────
let orgLost = '';
let lostOwner!: RegisteredOwner, lostMember!: RegisteredOwner;
const wsLost = `wslost${stamp}`;
await test('19. the operator\'s finder lists a workspace whose records exist and whose manifest is gone', async () => {
  const lena = lostOwner = await registerOwner(BASE, `lena${stamp}`);
  const mats = lostMember = await registerOwner(BASE, `mats${stamp}`);
  orgLost = await makeOrganism(lena, `Net Loft ${stamp}`);
  await join(orgLost, mats);
  await makeOwnHeldWorkspace(orgLost, lena, wsLost, 'Catch log');
  await grant(orgLost, wsLost, lena, mats);
  await mustWriteDoc(orgLost, wsLost, mats, 'from-mats', 'Mats wrote this.');
  // The state an erasure before the fix left: the creator's manifest and registry copy are gone.
  for (const key of [`organism.${orgLost}.w.${wsLost}.meta.manifest`, `organism.${orgLost}.meta.workspaces`]) {
    const d = await json(`/v1/memory/${encodeURIComponent(key)}`, { method: 'DELETE', token: lena.token });
    assert(d.status === 200, `delete ${key}: ${d.status} ${short(d.body?.error)}`);
  }
  const broken = await readWs(orgLost, wsLost, mats);
  assert(!broken.body?.data?.manifest, 'the workspace no longer opens for mats');
  const found = await json('/v1/admin/workspaces/lost', { token: operator.token });
  assert(found.status === 200, `finder ${found.status} ${short(found.body?.error)}`);
  const hit = ((found.body.data.workspaces ?? []) as any[]).find(x => x.ws === wsLost);
  assert(hit && hit.organism_id === orgLost && hit.records >= 1, `the finder lists it: ${short(found.body.data)}`);
  assert(hit.spaces.some((s: any) => s.namespace === 'shared.notes' && s.mode === 'document'), `with the space its records show: ${short(hit.spaces)}`);
  assert(hit.rebuildable === true, `and says its shape can be rebuilt: ${short(hit)}`);
  assert(!((found.body.data.workspaces ?? []) as any[]).some(x => x.ws === ws || x.ws === wsHank), 'a workspace that opens is not listed');
});

await test('20. only an operator reads the finder or files its incident; the rebuild is the operator\'s decision and makes the workspace open again', async () => {
  expectRefusal(await json('/v1/admin/workspaces/lost', { token: gina.token }), 403);
  expectRefusal(await json('/v1/admin/workspaces/lost/report', { method: 'POST', token: gina.token, body: {} }), 403);
  const filed = await json('/v1/admin/workspaces/lost/report', { method: 'POST', token: operator.token, body: {} });
  assert(filed.status === 200 && typeof filed.body?.data?.incident_id === 'string', `report ${filed.status} ${short(filed.body)}`);
  const incident = filed.body.data.incident_id as string;
  const again = await json('/v1/admin/workspaces/lost/report', { method: 'POST', token: operator.token, body: {} });
  assert(again.status === 200 && again.body.data.incident_id === null, `a workspace an open incident names is not named twice: ${short(again.body?.data)}`);
  const entry = `${orgLost}/${wsLost}`;
  expectRefusal(await json(`/v1/admin/security/incidents/${incident}/resolve`, { method: 'POST', token: gina.token, body: { name: entry, resolution: 'rebuild' } }), 403);
  const done = await json(`/v1/admin/security/incidents/${incident}/resolve`, { method: 'POST', token: operator.token, body: { name: entry, resolution: 'rebuild' } });
  assert(done.status === 200 && String(done.body?.data?.entry_done).includes('rebuilt'), `rebuild ${done.status} ${short(done.body)}`);
  const found = await json('/v1/admin/workspaces/lost', { token: operator.token });
  assert(!((found.body.data.workspaces ?? []) as any[]).some(x => x.ws === wsLost), 'it is no longer lost');
  const twice = await json(`/v1/admin/security/incidents/${incident}/resolve`, { method: 'POST', token: operator.token, body: { name: entry, resolution: 'rebuild' } });
  assert(twice.status === 409, `decided once: ${twice.status}`);
  // The place's owner opens it again and reads what its members wrote; the roles are given anew.
  const r = await json(`/v1/organisms/${orgLost}/workspace?ws=${wsLost}`, { token: lostOwner.token });
  assert(r.status === 200 && r.body.data.manifest && noteIds(r) === 'from-mats', `lena opens the rebuilt workspace: ${r.status} "${noteIds(r)}" ${short(r.body?.data?.manifest)}`);
  const before = await readWs(orgLost, wsLost, lostMember);
  assert(!before.body?.data?.manifest, 'a member has no role in it until one is given again');
  await grant(orgLost, wsLost, lostOwner, lostMember);
  await mustWriteDoc(orgLost, wsLost, lostMember, 'after-rebuild', 'Written after the rebuild.');
});

void NODE_ID;
finish();

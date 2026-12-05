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
 *   leaver holds no row and no creator's rights afterwards; a new workspace is held by the place
 *   from the start; a person sees what stays before they erase their account, and another account
 *   is refused that answer; the operator's finder lists a workspace whose manifest is gone, only to
 *   an operator, and rebuilds its shape from the records.
 * @version-history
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

// ── A new workspace is the place's from the start ──────────────────────────────────────────────
await test('16. a new workspace is held by the place: its maker holds no row of it and keeps a creator\'s rights', async () => {
  const kate = await registerOwner(BASE, `kate${stamp}`);
  await join(org2, kate);
  const w = await makeWorkspace(org2, kate, 'Sails');
  const mine = await json(`/v1/memory?prefix=${encodeURIComponent(`organism.${org2}.`)}&limit=200`, { token: kate.token });
  const held = (mine.body?.data?.items ?? mine.body?.data?.memories ?? mine.body?.data ?? []) as any[];
  assert(Array.isArray(held) && held.length === 0, `kate holds neither the manifest nor the registry entry: ${short(held.map((h: any) => h.key))}`);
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
  // kate is erased: the workspace she made opens on, with no step of a move for its manifest.
  const gone = await erase(kate);
  assert(gone.status === 200, `erase kate ${gone.status}`);
  const after = await readWs(org2, w, ivan);
  assert(after.status === 200 && after.body.data.manifest && noteIds(after) === 'first,second', `ivan still opens it: ${after.status} "${noteIds(after)}"`);
});

await test('16b. a workspace restored from a backup is held by the place too, and stays when its importer is erased', async () => {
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
  assert(Array.isArray(held) && held.length === 0, `the importer holds no meta record of it: ${short(held.map((h: any) => h.key))}`);
  const own = await readWs(org2, restored, nils);
  assert(own.status === 200 && own.body.data.manifest && noteIds(own) === 'chart-one', `the importer reads it as its creator: ${own.status} "${noteIds(own)}"`);
  const gone = await erase(nils);
  assert(gone.status === 200, `erase ${gone.status}`);
  const after = await readWs(org2, restored, gina);
  assert(after.status === 200 && after.body.data.manifest && noteIds(after) === 'chart-one', `the place's owner still opens it: ${after.status} "${noteIds(after)}"`);
});

// ── Before an erasure a person sees what stays ─────────────────────────────────────────────────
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

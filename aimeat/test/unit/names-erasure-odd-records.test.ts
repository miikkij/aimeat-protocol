/**
 * @file test/unit/names-erasure-odd-records.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An account erasure beside other people's records of any shape (security review portion 59,
 *   change-prover): a registry, a mark, a label or an approval that is not built as the node builds it
 *   stays as it is and the erasure ends; a waiting approval of somebody else keeps the address of its
 *   record, so it can still be decided; both databases find a name typed with capitals; an account whose
 *   profile was deleted first leaves no name behind. SQLite always, PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/names-erasure-odd-records.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { NODE, now, people, twoProviders, type People, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { writeMemoryRecord } from '../../src/services/memory/write.js';
import { createOrganismGate } from '../../src/services/workspace/operations/gate.js';
import { draftBindingOf } from '../../src/services/place/draft-binding.js';
import { filePublishApproval } from '../../src/services/workspace/operations/publish-approval.js';
import { countPlaceContent, departingIdentities } from '../../src/services/workspace/place-held.js';
import type { PendingApprovalRecord } from '../../src/storage/types/approvals.js';

requirePostgresWhenAsked('names-erasure-odd-records');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE, aiProvenance: false } as AimeatConfig;
const ERASED = expect.stringMatching(/^erased:/);

async function bobsOrg(s: TestStorage, p: People, withAlice = false, createdBy = p.bob): Promise<string> {
  const org = randomUUID(), at = now();
  await s.createOrganism({
    id: org, name: 'Choir', description: 'x', type: 'project', interests: [], creatorGhii: p.bob, createdBy, owners: [p.bob], admins: [],
    members: withAlice ? [p.bob, p.alice] : [p.bob], agentGaiis: [], boardId: `b-${org}`, joinPolicy: 'invite', maxMembers: 100, visibility: 'private',
    moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${org}`, createdAt: at, updatedAt: at,
  } as never);
  await s.createMembership({ id: randomUUID(), organismId: org, ghii: p.bob, role: 'creator', status: 'active', joinedAt: at, createdAt: at } as never);
  if (withAlice) await s.createMembership({ id: randomUUID(), organismId: org, ghii: p.alice, role: 'member', status: 'active', joinedAt: at, createdAt: at } as never);
  return org;
}
const erase = (s: TestStorage, p: People) => eraseOwner(s, NODE, p.alice, { nodeId: NODE } as AimeatConfig);
const put = (s: TestStorage, ownerGaii: string, key: string, value: unknown) =>
  s.setMemory({ key, ownerGaii, value, visibility: 'private', tags: [], version: 1, createdAt: now(), updatedAt: now() } as never);
const writeAsBob = (s: TestStorage, p: People, key: string, value: unknown) => writeMemoryRecord({ storage: s, config }, {
  principal: p.bobGhii, targetGaii: p.bobGhii, owner: p.bob, scopes: ['*'], roles: ['owner'],
} as never, { key, value, visibility: 'private', pipeline: 'test', authorisingScope: 'memory:write' } as never);

async function approval(s: TestStorage, over: Partial<PendingApprovalRecord> & { actor: string }) {
  const id = randomUUID();
  await s.createPendingApproval({
    id, organismId: randomUUID(), action: 'egress', risk: 'high', approverRole: 'owner', status: 'pending', createdAt: now(), updatedAt: now(), ...over,
  });
  return { id, read: () => s.getPendingApproval(id) };
}
const nested = (depth: number, inner: unknown): unknown => {
  let v = inner;
  for (let i = 0; i < depth; i++) v = [v];
  return v;
};
/** Lists around `inner`, almost as deep as JSON.stringify writes one here, which is what a store can hold. */
function deep(inner: unknown): unknown {
  let depth = 500;
  try {
    for (;;) { JSON.stringify(nested(depth + 100, inner)); depth += 100; }
  } catch { return nested(depth - 300, inner); }
}

describe.each(names)('an erasure beside records of any shape (%s)', which => {
  beforeEach(() => setThisNodeId(NODE));

  it.each([
    ['an empty entry', (_p: People) => ({ workspaces: [null] })],
    ['an empty entry and a note', (p: People) => ({ workspaces: [null], note: p.aliceGhii })],
    ['a map in place of the list', (p: People) => ({ workspaces: { a: { id: 'a', createdBy: p.aliceGhii } } })],
    ['a text in place of the list', (p: People) => ({ workspaces: p.aliceGhii })],
    ['a list in place of the record', (p: People) => [p.aliceGhii]],
  ])('a workspace registry with %s, of an organism the account never joined, stays as it is', async (_n, value) => {
    const s = storageOf(which);
    const p = await people(s);
    const key = `organism.${await bobsOrg(s, p)}.meta.workspaces`;
    expect(await writeAsBob(s, p, key, value(p)), 'the creator of the organism writes this record').toMatchObject({ ok: true });
    const before = await s.getMemory(p.bobGhii, key);
    await erase(s, p);
    expect(await s.getOwner(p.alice)).toBeNull();
    expect(await s.getMemory(p.bobGhii, key)).toEqual(before);
  }, 60_000);

  it('beside odd entries the archiver\'s name still goes, and the rest of the record stays', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const key = `organism.${await bobsOrg(s, p)}.meta.workspaces`;
    const entry = { id: 'ws-1', name: 'Songs', createdBy: p.bob, archived: true };
    await put(s, p.bobGhii, key, { note: 'ours', workspaces: [null, 'x', { ...entry, archivedBy: p.aliceGhii }, { id: 'ws-2', archivedBy: 7 }] });
    await erase(s, p);
    expect((await s.getMemory(p.bobGhii, key))?.value).toEqual({ note: 'ours', workspaces: [null, 'x', { ...entry, archivedBy: ERASED }, { id: 'ws-2', archivedBy: 7 }] });
  }, 60_000);

  it.each([
    ['a map in place of the list', (p: People) => ({ workspaces: { a: { id: 'a', createdBy: p.alice } } })],
    ['an empty entry beside a workspace of the member', (p: People) => ({ workspaces: [null, { id: 'ws-1', name: 'Songs', createdBy: p.alice }, { id: 'ws-2', createdBy: 7 }] })],
  ])('a workspace registry with %s, of an organism the account is a member of, does not stop the erasure', async (_n, value) => {
    const s = storageOf(which);
    const p = await people(s);
    const org = await bobsOrg(s, p, true);
    const key = `organism.${org}.meta.workspaces`;
    await put(s, p.bobGhii, key, value(p));
    await put(s, p.aliceGhii, `organism.${org}.w.ws-1.songs.one.latest`, { title: 'One' });
    await erase(s, p);
    expect(await s.getOwner(p.alice)).toBeNull();
    expect((await s.getMemory(`organism:${org}`, `organism.${org}.w.ws-1.songs.one.latest`))?.value, 'what the member wrote stays').toEqual({ title: 'One' });
  }, 60_000);

  it.each([
    ['a map in place of the list', { objectTypes: { a: 1 } }],
    ['an empty entry in the list', { objectTypes: [null, { name: 'Songs', namespace: 'songs', mode: 'document' }] }],
  ])('the count of what stays reads a manifest with %s', async (_n, manifest) => {
    const s = storageOf(which);
    const p = await people(s);
    const org = await bobsOrg(s, p, true);
    await put(s, p.bobGhii, `organism.${org}.meta.workspaces`, { workspaces: [{ id: 'ws-1', name: 'W', createdBy: p.bob }] });
    await put(s, p.bobGhii, `organism.${org}.w.ws-1.meta.manifest`, manifest);
    await put(s, p.aliceGhii, `organism.${org}.w.ws-1.songs.one.latest`, { markdown: 'One' });
    const [counts] = await countPlaceContent({ storage: s, config }, await departingIdentities(s, NODE, p.alice));
    expect(counts!.documents + counts!.records).toBe(1);
  }, 60_000);

  it.each([
    ['marks that are no list', (p: People) => ({ thanks: p.aliceGhii, up: { by: p.aliceGhii } }), (p: People) => ({ thanks: p.aliceGhii, up: { by: p.aliceGhii } })],
    ['marks that are no text', (p: People) => ({ thanks: [7, null, p.aliceGhii, p.bobGhii] }), (p: People) => ({ thanks: [7, null, p.bobGhii] })],
    ['a list in place of the marks', (p: People) => [p.aliceGhii], (p: People) => [p.aliceGhii]],
  ])('a post with %s does not stop the erasure', async (_n, reactions, left) => {
    const s = storageOf(which);
    const p = await people(s);
    const boardId = `board-${randomUUID()}`, id = `post-${randomUUID()}`;
    await s.createBoard({ id: boardId, name: 'Garden', visibility: 'public', ownerGaii: p.bobGhii, allowedGaiis: [], createdAt: now() });
    await s.createPost({ id, boardId, authorGaii: p.bobGhii, title: 'Tulips', body: 'Up', tags: [], reactions: reactions(p) as never, createdAt: now() });
    await erase(s, p);
    expect(await s.getOwner(p.alice)).toBeNull();
    expect((await s.getPost(boardId, id))?.reactions).toEqual(left(p));
  }, 60_000);

  it.each([
    ['odd events and an odd suggestion', (p: People) => ({ history: [null, 'x', { by: 7 }, { by: p.aliceGhii, at: now() }], suggestion: p.aliceGhii }),
      (p: People) => ({ history: [null, 'x', { by: 7 }, { by: ERASED, at: expect.any(String) }], suggestion: p.aliceGhii })],
  ])('a label with %s does not stop the erasure', async (_n, odd, left) => {
    const s = storageOf(which);
    const p = await people(s);
    const target = { kind: 'memory' as const, scope: `organism:${randomUUID()}`, key: 'plan' };
    await s.putContentLabel({
      id: randomUUID(), ...target, ownerGaii: null, label: 'internal', source: 'human', locked: false,
      justification: 'as agreed', humanSaid: null, setBy: p.aliceGhii, updatedAt: now(), ...odd(p),
    } as never);
    await erase(s, p);
    expect(await s.getOwner(p.alice)).toBeNull();
    expect(await s.getContentLabel(target)).toMatchObject({ setBy: ERASED, ...left(p) });
  }, 60_000);

  it('an approval as deep as the store takes loses the name and does not stop the erasure', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const waiting = await approval(s, { actor: p.bobGhii, arguments: { nested: deep({ to: p.aliceGhii }) } });
    await erase(s, p);
    expect(await s.getOwner(p.alice)).toBeNull();
    const text = JSON.stringify((await waiting.read())?.arguments);
    expect(text).not.toContain(p.alice);
    expect(text).toMatch(/"to":"erased:/);
  }, 60_000);

  it('a record an organism holds, as deep as the store takes, does not stop the erasure of who wrote it', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const org = await bobsOrg(s, p, true);
    const key = `organism.${org}.w.ws-1.plan`;
    await put(s, p.aliceGhii, key, { nested: deep({ createdBy: p.alice }) });
    await erase(s, p);
    expect(JSON.stringify((await s.getMemory(`organism:${org}`, key))?.value)).toMatch(/"createdBy":"erased:/);
  }, 60_000);

  // PostgreSQL stores these columns as jsonb, which takes no such text.
  it.skipIf(which !== 'sqlite')('a stored text that is no JSON stays as it is', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const boardId = `board-${randomUUID()}`, id = `post-${randomUUID()}`;
    await s.createBoard({ id: boardId, name: 'Garden', visibility: 'public', ownerGaii: p.bobGhii, allowedGaiis: [], createdAt: now() });
    await s.createPost({ id, boardId, authorGaii: p.bobGhii, title: 'Tulips', body: 'Up', tags: [], reactions: {}, createdAt: now() });
    const waiting = await approval(s, { actor: p.bobGhii, arguments: {} });
    const labelId = randomUUID();
    await s.putContentLabel({
      id: labelId, kind: 'memory', scope: `organism:${randomUUID()}`, key: 'plan', ownerGaii: null, label: 'internal', source: 'human', locked: false,
      suggestion: null, justification: 'x', humanSaid: null, history: [], setBy: p.bobGhii, updatedAt: now(),
    });
    const db = (s as any).db, broken = `{"${p.aliceGhii}`;
    db.prepare('UPDATE board_posts SET reactions = ? WHERE id = ?').run(broken, id);
    db.prepare('UPDATE pending_approvals SET arguments = ? WHERE id = ?').run(broken, waiting.id);
    db.prepare('UPDATE content_labels SET history = ?, suggestion = ? WHERE id = ?').run(broken, broken, labelId);
    try {
      await erase(s, p);
      expect(await s.getOwner(p.alice)).toBeNull();
      expect(db.prepare('SELECT reactions AS v FROM board_posts WHERE id = ?').get(id).v).toBe(broken);
      expect(db.prepare('SELECT arguments AS v FROM pending_approvals WHERE id = ?').get(waiting.id).v).toBe(broken);
      expect(db.prepare('SELECT history || suggestion AS v FROM content_labels WHERE id = ?').get(labelId).v).toBe(broken + broken);
    } finally {
      for (const [table, rowId] of [['board_posts', id], ['pending_approvals', waiting.id], ['content_labels', labelId]]) db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(rowId);
    }
  }, 60_000);

  it('a waiting publish approval of a record whose id is a member\'s identity is still approved', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const org = await bobsOrg(s, p);
    const base = `organism.${org}.w.ws-1.rota.${p.aliceGhii}`;
    await put(s, p.bobGhii, `organism.${org}.w.ws-1.meta.manifest`, { objectTypes: [{ name: 'Rota', namespace: 'rota' }] });
    await put(s, p.bobGhii, `organism.${org}.meta.workspaces`, { workspaces: [{ id: 'ws-1', name: 'W', createdBy: p.bob }] });
    expect(await writeAsBob(s, p, `${base}.draft`, { shift: 'am' }), 'the key is allowed').toMatchObject({ ok: true });
    const filed = await filePublishApproval(s, { organismId: org, ws: 'ws-1', namespace: 'rota', instance: p.aliceGhii, actor: p.bobGhii, expectedVersion: null, note: `for ${p.aliceGhii}` }, {});
    expect(filed).toMatchObject({ ok: true });
    await erase(s, p);
    const after = await s.getPendingApproval((filed as { approval: { id: string } }).approval.id);
    // What POST /v1/organisms/:id/approvals/:aid runs on "approve" (routes/organisms/gates.ts).
    const a = after!.arguments as { instance: string; namespace: string; ws: string; draft: unknown; note: string };
    expect(a.note, 'a text loses the name').toMatch(/^for erased:/);
    expect(await createOrganismGate(config, s).publishDraft(org, a.ws, a.namespace, a.instance, p.bobGhii, null, draftBindingOf(a.draft))).toMatchObject({ ok: true });
  }, 60_000);

  it('every address in a waiting approval of somebody else stays, its other fields lose the name', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const key = `organism.o.w.ws-1.rota.${p.star}`;
    const held = await approval(s, {
      actor: `bot#${p.bobGhii}`, action: 'agent-policy:delete',
      arguments: { kind: 'delete', ws: p.star, summary: `ask ${p.aliceGhii}`, target: { key, namespace: p.star, ids: [p.aliceGhii], keys: [key], count: 1, createdBy: p.alice } },
    });
    const sections = await approval(s, {
      actor: p.bobGhii, action: 'workspace-sections',
      arguments: { kind: 'sections', ws: 'ws-1', space: p.aliceGhii, label: p.aliceGhii, ops: [{ op: 'add', id: 's1', name: p.aliceGhii, parentId: null }, { op: 'file', id: 's1', doc: p.aliceGhii }] },
    });
    const free = await approval(s, { actor: p.bobGhii, arguments: { to: p.aliceGhii, body: { instance: p.aliceGhii, target: { key: p.aliceGhii } }, target: p.aliceGhii } });
    await erase(s, p);
    expect((await held.read())?.arguments).toEqual({
      kind: 'delete', ws: p.star, summary: expect.stringMatching(/^ask erased:/), target: { key, namespace: p.star, ids: [p.aliceGhii], keys: [key], count: 1, createdBy: ERASED },
    });
    expect((await sections.read())?.arguments).toEqual({
      kind: 'sections', ws: 'ws-1', space: p.aliceGhii, label: ERASED, ops: [{ op: 'add', id: 's1', name: ERASED, parentId: null }, { op: 'file', id: 's1', doc: p.aliceGhii }],
    });
    expect((await free.read())?.arguments).toEqual({ to: ERASED, body: { instance: ERASED, target: { key: ERASED } }, target: ERASED });
  }, 60_000);

  it('a decided approval names nobody, its address included', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const done = await approval(s, { actor: p.bobGhii, action: 'publish', status: 'approved', decidedBy: p.bob, decidedAt: now(), arguments: { ws: 'ws-1', namespace: 'rota', instance: p.aliceGhii } });
    await erase(s, p);
    expect((await done.read())?.arguments).toEqual({ ws: 'ws-1', namespace: 'rota', instance: ERASED });
  }, 60_000);

  it('a full identity typed with capitals goes from another person\'s approval', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const typed = `A${p.aliceGhii.slice(1)}`;
    const waiting = await approval(s, { actor: p.bobGhii, prompt: `Send the plan to ${typed}?`, arguments: { to: typed } });
    const noted = await approval(s, { actor: p.bobGhii, status: 'approved', decidedBy: p.bob, decidedAt: now(), resolutionNote: `approved: ${typed} asked` });
    await erase(s, p);
    for (const row of [waiting, noted]) expect(JSON.stringify(await row.read()).toLowerCase()).not.toContain(p.aliceGhii);
  }, 60_000);

  it('an account whose profile was deleted first leaves no name in the records that stay', async () => {
    const s = storageOf(which);
    const p = await people(s);
    // `createdBy` is decided by the cascade alone; who archived is read once more after the commit.
    const org = await bobsOrg(s, p, false, p.aliceGhii);
    const at = now();
    const key = `organism.${org}.w.ws-1.plan`;
    await put(s, p.bobGhii, key, { a: 1 });
    await s.archiveMemoryByKey(key, { archivedRoot: `rec:${key}`, archivedBy: p.aliceGhii, archivedAt: at, match: 'exact' });
    await s.updateOrganism(org, { archived: true, archivedAt: at, archivedBy: p.aliceGhii, updatedAt: at });
    const asked = await approval(s, { actor: p.bobGhii, status: 'approved', decidedBy: p.star, decidedAt: at });
    expect(await s.deleteGHII(p.aliceGhii)).toBe(true);
    await erase(s, p);
    expect(await s.getOwner(p.alice)).toBeNull();
    const organism = await s.getOrganism(org);
    expect([(await s.getMemory(p.bobGhii, key))?.archivedBy, organism?.archivedBy, organism?.createdBy, (await asked.read())?.decidedBy]).toEqual([ERASED, ERASED, ERASED, ERASED]);
  }, 60_000);
});

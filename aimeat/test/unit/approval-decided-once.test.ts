/**
 * @file test/unit/approval-decided-once.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One approval takes one decision (security review portion 59, F-cb62d9abe3, F-dda0ed8bcd and
 *   coherence C4). Each case holds one writer between its read and its write and lets another one finish
 *   first: two people on the approval endpoint, two on a member's suggestion, the deadline sweep, the
 *   steps a member adds, the note of a repeated ask and the mark of a first use. The use that stays is
 *   beside them: a publish that is refused leaves the approval waiting. SQLite always, PostgreSQL when
 *   DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/approval-decided-once.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { NODE, holdFirst, now, people, twoProviders, type People } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, issueJWT } from '../../src/auth/jwt.js';
import { optionalAuth } from '../../src/auth/middleware.js';
import type { OrganismRecord, PendingApprovalRecord, Storage } from '../../src/storage/interface.js';
import { organismsRouter } from '../../src/routes/organisms.js';
import { grantWorkspaceRole } from '../../src/services/place/roles.js';
import { decideSuggestion } from '../../src/services/workspace/operations/suggestions.js';
import { setWorkspaceSections, isRefusal } from '../../src/services/workspace/member-changes.js';
import { expireOverdueApprovals } from '../../src/services/workspace/gate-expiry.js';
import { holdForApproval, fingerprintOf, type HoldSpec } from '../../src/services/place/held-approval.js';
import { filePublishApproval } from '../../src/services/workspace/operations/publish-approval.js';

requirePostgresWhenAsked('approval-decided-once');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE, organismDecisionLogCap: 0 } as AimeatConfig;
const WS = 'ws-notes';

const servers = new Map<string, Server>();
beforeAll(async () => {
  const k = await generateKeyPair();
  await initNodeKeys(k.publicKey, k.privateKey);
  setThisNodeId(NODE);
  for (const name of names) {
    const app = express();
    app.use(express.json());
    app.use(optionalAuth());
    app.use(organismsRouter(config, storageOf(name)));
    app.use((e: Error, _q: express.Request, res: express.Response, _n: express.NextFunction) => { res.status(500).json({ ok: false, error: { code: 'THROWN', message: e.message } }); });
    const server = app.listen(0);
    await new Promise(r => server.once('listening', r));
    servers.set(name, server);
  }
}, 60_000);
afterAll(() => { for (const s of servers.values()) s.close(); });

interface World { orgId: string; root: string; carol: string; dave: string; p: People }

async function put(s: Storage, ownerGaii: string, key: string, value: unknown): Promise<void> {
  await s.setMemory({ key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now() });
}

/** carol made the organism and its workspace, dave is an admin of it, bob a plain member who contributes. */
async function world(s: Storage): Promise<World> {
  const p = await people(s);
  const q = await people(s);
  const [carol, dave] = [q.alice, q.bob];
  const orgId = `org-${randomUUID()}`;
  await s.createOrganism({
    id: orgId, name: 'Choir', description: 'x', type: 'project', interests: [], creatorGhii: carol, createdBy: carol, owners: [carol], admins: [dave],
    members: [carol, dave, p.bob], agentGaiis: [], boardId: `b-${orgId}`, joinPolicy: 'open', maxMembers: 100, visibility: 'private',
    moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${orgId}`, createdAt: now(), updatedAt: now(),
  } as unknown as OrganismRecord);
  for (const [ghii, role] of [[carol, 'creator'], [dave, 'admin'], [p.bob, 'member']] as const) {
    await s.createMembership({ id: randomUUID(), organismId: orgId, ghii, role, status: 'active', joinedAt: now() });
  }
  const root = `organism.${orgId}.w.${WS}`;
  const holder = `${carol}@${NODE}`;
  await put(s, holder, `organism.${orgId}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Notes', createdBy: carol }] });
  await put(s, holder, `${root}.meta.manifest`, {
    manifestVersion: '1.0', id: orgId, name: 'Notes', kind: 'project', status: 'active',
    objectTypes: [{ name: 'note', namespace: 'shared.notes', schemaRef: 'schema:note@1', mode: 'document', backing: 'memory', writeRole: 'member' }],
  });
  await put(s, holder, `${root}.meta.sections.note`, { sections: [{ id: 'sec-a', name: 'Drafts', parentId: null, documents: [] }] });
  await grantWorkspaceRole(s, config, { creatorGhii: holder, orgId, ws: WS, grantee: p.bob, role: 'contributor', source: 'grant',grantedBy: holder });
  return { orgId, root, carol, dave, p };
}

async function decide(which: string, orgId: string, id: string, who: string, body: Record<string, unknown>): Promise<{ status: number; code?: string }> {
  const token = await issueJWT({ sub: who, owner: who, node: NODE, roles: ['owner'], scopes: ['*'] } as never, 600);
  const r = await fetch(`http://127.0.0.1:${(servers.get(which)!.address() as AddressInfo).port}/v1/organisms/${orgId}/approvals/${id}`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body),
  });
  const j = await r.json() as { error?: { code?: string } };
  return { status: r.status, ...(j.error?.code ? { code: j.error.code } : {}) };
}

async function approval(s: Storage, orgId: string, over: Partial<PendingApprovalRecord>): Promise<string> {
  const id = randomUUID();
  await s.createPendingApproval({
    id, organismId: orgId, actor: `helper#carol@${NODE}`, action: 'send_letter', arguments: { letter: 1 }, risk: 'medium', approverRole: 'admin',
    status: 'pending', createdAt: now(), updatedAt: now(), ...over,
  });
  return id;
}

/** The names of the approvals of an organism with one action. */
const ofAction = async (s: Storage, orgId: string, action: string) => (await s.listPendingApprovals(orgId)).filter(a => a.action === action);

describe.each(names)('one approval, one decision (%s)', which => {
  it.each([['approve', 'reject', 'rejected'], ['reject', 'approve', 'approved']])(
    'a person who chose %s after another chose %s is told it is decided, and the first decision stays', async (late, first, stays) => {
      const s = storageOf(which);
      const w = await world(s);
      const id = await approval(s, w.orgId, {});
      const held = holdFirst(s, 'updatePendingApproval', 'before', a => a[0] === id);
      const second = decide(which, w.orgId, id, w.carol, { decision: late, note: 'late' });
      await held.began;
      const answered = await decide(which, w.orgId, id, w.dave, { decision: first, note: 'first' });
      held.release();
      const lateAnswer = await second;
      held.restore();
      expect(answered.status).toBe(200);
      expect(lateAnswer).toEqual({ status: 409, code: 'ALREADY_RESOLVED' });
      expect(await s.getPendingApproval(id)).toMatchObject({ status: stays, resolutionNote: 'first', decidedBy: `${w.dave}@${NODE}` });
    }, 60_000);

  it('a publish that is under way is decided: a rejection beside it is told so, and the note is published', async () => {
    const s = storageOf(which);
    const w = await world(s);
    const base = `${w.root}.shared.notes.doc-1`;
    await put(s, `${w.carol}@${NODE}`, `${base}.draft`, { title: 'Hello', body: 'text' });
    const id = await approval(s, w.orgId, { action: 'publish', arguments: { namespace: 'shared.notes', instance: 'doc-1', ws: WS } });
    const held = holdFirst(s, 'listAllMemory', 'before', a => (a[0] as { prefix?: string } | undefined)?.prefix === `${base}.`);
    const publishing = decide(which, w.orgId, id, w.carol, { decision: 'approve' });
    await held.began;
    const rejected = await decide(which, w.orgId, id, w.dave, { decision: 'reject' });
    held.release();
    const published = await publishing;
    held.restore();
    expect(published.status).toBe(200);
    expect(rejected).toEqual({ status: 409, code: 'ALREADY_RESOLVED' });
    expect((await s.getPendingApproval(id))?.status).toBe('approved');
    expect((await s.getMemoryByKeysAnyOwner([`${base}.latest`])).length).toBe(1);
  }, 60_000);

  it('a publish that is refused or fails leaves the approval waiting, with no decider on it', async () => {
    const s = storageOf(which);
    const w = await world(s);
    const base = `${w.root}.shared.notes.doc-2`;
    const id = await approval(s, w.orgId, { action: 'publish', arguments: { namespace: 'shared.notes', instance: 'doc-2', ws: WS } });
    expect(await decide(which, w.orgId, id, w.carol, { decision: 'approve', note: 'yes' })).toEqual({ status: 404, code: 'NOT_FOUND' });
    const waiting = await s.getPendingApproval(id);
    expect(waiting?.status).toBe('pending');
    expect([waiting?.decidedBy, waiting?.decidedAt, waiting?.resolutionNote]).toEqual([undefined, undefined, undefined]);

    // A read that fails inside the publish, as a dropped connection does.
    const t = s as unknown as Record<string, unknown>;
    const real = s.listAllMemory.bind(s);
    t.listAllMemory = async (o: { prefix?: string }) => { if (o?.prefix === `${base}.`) throw new Error('connection lost'); return real(o as never); };
    let failed: { status: number };
    try { failed = await decide(which, w.orgId, id, w.carol, { decision: 'approve' }); } finally { delete t.listAllMemory; }
    expect(failed.status).toBe(500);
    expect((await s.getPendingApproval(id))?.status).toBe('pending');

    // The draft is there now, and the same approval is approved.
    await put(s, `${w.carol}@${NODE}`, `${base}.draft`, { title: 'Hello', body: 'text' });
    expect((await decide(which, w.orgId, id, w.carol, { decision: 'approve', note: 'yes' })).status).toBe(200);
    expect(await s.getPendingApproval(id)).toMatchObject({ status: 'approved', resolutionNote: 'yes', decidedBy: `${w.carol}@${NODE}` });
  }, 60_000);

  it('the deadline sweep does not end an approval that was given after it made its list', async () => {
    const s = storageOf(which);
    const w = await world(s);
    const deadline = new Date(Date.now() + 1500).toISOString();
    const id = await approval(s, w.orgId, { deadline });
    const held = holdFirst(s, 'listOverduePendingApprovals', 'after');
    const sweeping = expireOverdueApprovals(s, new Date(Date.now() + 60_000).toISOString());
    await held.began;
    const given = await s.updatePendingApproval(id, { status: 'approved', decidedBy: w.carol, decidedAt: now(), updatedAt: now() });
    held.release();
    await sweeping;
    held.restore();
    expect(given?.status).toBe('approved');
    expect(await s.getPendingApproval(id)).toMatchObject({ status: 'approved', decidedBy: w.carol });
  }, 60_000);
});

/** bob's suggestion to add one section, and the ids he may add later. */
async function suggested(s: Storage, w: World, section: string): Promise<{ id: string; bob: { principal: string; owner: string; roles: string[] } }> {
  const bob = { principal: w.p.bobGhii, owner: w.p.bob, roles: ['owner'] };
  const r = await setWorkspaceSections({ storage: s, config }, bob, { orgId: w.orgId, ws: WS, space: 'note', sections: [
    { id: 'sec-a', name: 'Drafts', parentId: null, documents: [] }, { id: section, name: section, parentId: null, documents: [] },
  ] } as never);
  if (isRefusal(r)) throw new Error(`${r.code}: ${r.message}`);
  if (!r.suggestion) throw new Error(`no suggestion: ${r.status}`);
  return { id: r.suggestion.id, bob };
}
const opIds = (a: PendingApprovalRecord | null | undefined): string[] => ((a?.arguments as { ops?: Array<{ id: string }> } | undefined)?.ops ?? []).map(o => o.id);
const sectionIds = async (s: Storage, w: World): Promise<string[]> =>
  (((await s.getMemory(`${w.carol}@${NODE}`, `${w.root}.meta.sections.note`))?.value as { sections?: Array<{ id: string }> })?.sections ?? []).map(x => x.id);

describe.each(names)("a member's suggestion, decided once (%s)", which => {
  const as = (owner: string) => ({ principal: `${owner}@${NODE}`, owner, roles: ['owner'] });

  it('declined by one admin, it is not applied by another who read it before', async () => {
    const s = storageOf(which);
    const w = await world(s);
    const { id } = await suggested(s, w, 'sec-b');
    // The approver has read the suggestion and checks the workspace; the decline lands meanwhile.
    const held = holdFirst(s, 'getMembership', 'before', a => a[0] === w.orgId && a[1] === w.p.bob);
    const approving = decideSuggestion({ storage: s, config }, as(w.carol), { orgId: w.orgId, id, decision: 'approve' });
    await held.began;
    const declined = await decideSuggestion({ storage: s, config }, as(w.dave), { orgId: w.orgId, id, decision: 'decline', note: 'no' });
    held.release();
    const approved = await approving;
    held.restore();
    expect(isRefusal(declined) ? declined.code : declined.suggestion.status).toBe('declined');
    expect(isRefusal(approved) ? `${approved.status} ${approved.code}` : approved.suggestion.status).toBe('409 ALREADY_RESOLVED');
    expect(await sectionIds(s, w)).toEqual(['sec-a']);
    expect(await s.getPendingApproval(id)).toMatchObject({ status: 'rejected', decidedBy: `${w.dave}@${NODE}` });
  }, 60_000);

  it('approved, it holds the steps that were approved: a step added at that moment is a suggestion of its own', async () => {
    const s = storageOf(which);
    const w = await world(s);
    const { id } = await suggested(s, w, 'sec-b');
    const held = holdFirst(s, 'updatePendingApproval', 'before', a => a[0] === id);
    const adding = suggested(s, w, 'sec-c');
    await held.began;
    const approved = await decideSuggestion({ storage: s, config }, as(w.carol), { orgId: w.orgId, id, decision: 'approve' });
    held.release();
    const added = await adding;
    held.restore();
    expect(isRefusal(approved) ? approved.code : approved.suggestion.status).toBe('approved');
    expect(opIds(await s.getPendingApproval(id))).toEqual(['sec-b']);
    expect(added.id).not.toBe(id);
    expect((await s.getPendingApproval(added.id))?.status).toBe('pending');
    expect(opIds(await s.getPendingApproval(added.id))).toContain('sec-c');
  }, 60_000);

  it('two steps added at the same moment are both in the suggestion', async () => {
    const s = storageOf(which);
    const w = await world(s);
    const { id } = await suggested(s, w, 'sec-b');
    const held = holdFirst(s, 'updatePendingApproval', 'before', a => a[0] === id);
    const first = suggested(s, w, 'sec-c');
    await held.began;
    const second = await suggested(s, w, 'sec-d');
    held.release();
    expect([(await first).id, second.id]).toEqual([id, id]);
    held.restore();
    const stored = await s.getPendingApproval(id);
    expect(opIds(stored)).toEqual(expect.arrayContaining(['sec-b', 'sec-c', 'sec-d']));
    expect((stored?.arguments as { revision?: number }).revision).toBe(3);
  }, 60_000);

  it('a suggestion whose change is refused waits again and is approved later', async () => {
    const s = storageOf(which);
    const w = await world(s);
    const { id } = await suggested(s, w, 'sec-b');
    const stored = await s.getPendingApproval(id);
    const good = stored!.arguments as Record<string, unknown>;
    await s.updatePendingApproval(id, { arguments: { ...good, ops: 'broken' } });
    const refused = await decideSuggestion({ storage: s, config }, as(w.carol), { orgId: w.orgId, id, decision: 'approve' });
    expect(isRefusal(refused) && refused.code).toBe('INVALID_STATE');
    expect((await s.getPendingApproval(id))?.status).toBe('pending');
    await s.updatePendingApproval(id, { arguments: good });
    const done = await decideSuggestion({ storage: s, config }, as(w.carol), { orgId: w.orgId, id, decision: 'approve' });
    expect(isRefusal(done) ? done.code : done.suggestion.status).toBe('approved');
    expect(await sectionIds(s, w)).toEqual(['sec-a', 'sec-b']);
  }, 60_000);
});

describe.each(names)('the note of a repeated ask (%s)', which => {
  const spec = (orgId: string, principal: string, note?: string): HoldSpec => ({
    orgId, principal, action: 'agent_policy_act', kind: 'delete', parts: ['doc-1'], summary: 'Delete doc-1', approverRole: 'admin', decideUrl: '/v1/profile',
    ...(note ? { note } : {}), codes: { required: 'APPROVAL_REQUIRED', declined: 'APPROVAL_DECLINED' },
    words: { required: id => `waits ${id}`, declined: id => `declined ${id}` },
  }) as HoldSpec;

  it('does not take away the mark of the first use, so the approval passes its act once', async () => {
    const s = storageOf(which);
    const w = await world(s);
    const agent = `helper#${w.carol}@${NODE}`;
    await holdForApproval(s, spec(w.orgId, agent));
    const [filed] = await ofAction(s, w.orgId, 'agent_policy_act');
    expect((filed.arguments as { fingerprint?: string }).fingerprint).toBe(fingerprintOf('delete', ['doc-1']));
    const held = holdFirst(s, 'updatePendingApproval', 'before', a => a[0] === filed.id);
    const asking = holdForApproval(s, spec(w.orgId, agent, 'please'));
    await held.began;
    await s.updatePendingApproval(filed.id, { status: 'approved', decidedBy: w.carol, decidedAt: now(), updatedAt: now() });
    expect(await holdForApproval(s, spec(w.orgId, agent)), 'the approved act runs').toBeNull();
    const used = ((await s.getPendingApproval(filed.id))?.arguments as { used_at?: string }).used_at;
    held.release();
    const again = await asking;
    held.restore();
    expect(used).toBeTruthy();
    expect(((await s.getPendingApproval(filed.id))?.arguments as { used_at?: string }).used_at).toBe(used);
    // Asked again inside the window of the first use, the same act passes as before.
    expect(again).toBeNull();
  }, 60_000);

  it('a new note replaces the earlier one while the ask waits', async () => {
    const s = storageOf(which);
    const w = await world(s);
    const agent = `helper#${w.carol}@${NODE}`;
    await holdForApproval(s, spec(w.orgId, agent, 'one'));
    const second = await holdForApproval(s, spec(w.orgId, agent, 'two'));
    expect(second?.code).toBe('APPROVAL_REQUIRED');
    const rows = await ofAction(s, w.orgId, 'agent_policy_act');
    expect(rows.map(r => (r.arguments as { note?: string }).note)).toEqual(['two']);
  }, 60_000);

  it('a note on a publish that was decided meanwhile changes nothing on the decided approval', async () => {
    const s = storageOf(which);
    const w = await world(s);
    const actor = `helper#${w.carol}@${NODE}`;
    await put(s, `${w.carol}@${NODE}`, `${w.root}.shared.notes.doc-3.draft`, { title: 'Hello', body: 'text' });
    const ask = (note: string) => filePublishApproval(s, { organismId: w.orgId, ws: WS, namespace: 'shared.notes', instance: 'doc-3', actor, expectedVersion: null, note, reusePending: true }, { enabled: true, approverRole: 'admin' });
    const filed = await ask('one');
    if (!filed.ok) throw new Error('not filed');
    const held = holdFirst(s, 'updatePendingApproval', 'before', a => a[0] === filed.approval.id);
    const asking = ask('two');
    await held.began;
    await s.updatePendingApproval(filed.approval.id, { status: 'rejected', decidedBy: w.carol, decidedAt: now(), resolutionNote: 'no', updatedAt: now() });
    held.release();
    const again = await asking;
    held.restore();
    expect(await s.getPendingApproval(filed.approval.id)).toMatchObject({ status: 'rejected', resolutionNote: 'no', arguments: { note: 'one' } });
    // The caller hears of an approval that really waits for the draft it asked to publish.
    if (!again.ok) throw new Error('refused');
    expect(again.approval.id).not.toBe(filed.approval.id);
    expect(await s.getPendingApproval(again.approval.id)).toMatchObject({ status: 'pending', arguments: { note: 'two' } });
  }, 60_000);
});

/**
 * @file test/unit/names-left-by-erasures.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The start step for the names that account erasures before 2026-12-25 left in other people's
 *   records (services/owner/names-left-once.ts, security review portion 59). A name nobody holds goes, a
 *   contact linked before its account was made loses the link, the live accounts' rows and another node's
 *   names stay, a second start changes nothing, and rows older than the account that has their name are
 *   the operator's to decide. SQLite always, PostgreSQL when DATABASE_URL is set.
 *
 *   Every test has a node id of its own: the step reads a whole node, and the PostgreSQL database keeps
 *   the rows of other files.
 * @usage cd aimeat && pnpm exec vitest run test/unit/names-left-by-erasures.test.ts
 * @version-history
 *   2026-12-26 — Who archived an organism, a workspace or a record, who deleted a record, who invited a member.
 *     A damaged JSON column stays as it is, and a page of marks waits for a board that is being deleted.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { decideIncidentCase } from '../../src/services/incident-acts/decisions.js';
import { listSecurityIncidents } from '../../src/services/security-incident.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { reserveErasedName } from '../../src/services/owner/erasure-pending.js';
import { NAMES_LEFT_INCIDENT_TYPE, NAMES_LEFT_KEY, settleNamesLeftOnce } from '../../src/services/owner/names-left-once.js';
import type { HelpQuestionRecord, HelpRouteRecord } from '../../src/storage/types/help.js';
import type { ContentLabelRow } from '../../src/storage/types/content-labels.js';
import type { PendingApprovalRecord } from '../../src/storage/types/approvals.js';

requirePostgresWhenAsked('names-left-by-erasures');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const MINUTE = 60_000, HOUR = 60 * MINUTE;
const at = (ms: number): string => new Date(ms).toISOString();
const ago = (ms: number): string => at(Date.now() - ms);
const tag = (): string => randomUUID().slice(0, 8);
const base = loadConfig({}).config;
afterAll(() => setThisNodeId('erasure-buffers'));

/** A node of its own in the shared storage, with bob, whose records hold the names. */
async function node(s: TestStorage) {
  const nodeId = `left-${tag()}`;
  setThisNodeId(nodeId);
  const config: AimeatConfig = { ...base, nodeId };
  const register = async (name: string, createdAt: string): Promise<string> => {
    const ghii = `${name}@${nodeId}`;
    await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt });
    await s.createGHII({ ghii, username: name, nodeId, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt, updatedAt: createdAt });
    return ghii;
  };
  const bob = `bob${tag()}`, bobGhii = await register(bob, ago(100 * HOUR));

  /** One row of every kind that names `who`, written at `when`. */
  const rows = async (who: string, when: string) => {
    const contact = await contactOf(who, when);
    const q: HelpQuestionRecord = {
      id: `hq_${randomUUID()}`, ownerGhii: bobGhii, askedBy: bobGhii, subject: 'Choir notes', question: 'How?', tried: '', topics: [], attachments: [],
      audience: 'people', state: 'solved', answeredBy: who, answeredByAi: false, answer: 'Ask the conductor.', thanks: '', rewardMorsels: 0, saved: false, savedConfirmedAt: null,
      stale: false, deadline: when, remindedAt: null, version: 1, createdAt: when, updatedAt: when, closedAt: when,
    };
    await s.createHelpQuestion(q);
    const r: HelpRouteRecord = {
      id: `hr_${randomUUID()}`, questionId: q.id, helperGhii: bobGhii, conversationId: `conv-${randomUUID()}`, routedAt: when, outcome: 'referred', outcomeAt: when,
      referredTo: who, draft: null, answer: '', answeredByAi: false, keepAllowed: false,
    };
    await s.addHelpRoute(r);
    const messageId = randomUUID();
    await s.addMessageReaction({ messageId, reaction: 'ok', reactorGhii: who, createdAt: when });
    await s.addMessageReaction({ messageId, reaction: 'ok', reactorGhii: bobGhii, createdAt: when });
    const boardId = `board-${randomUUID()}`, postId = `post-${randomUUID()}`;
    await s.createBoard({ id: boardId, name: 'Garden', visibility: 'public', ownerGaii: bobGhii, allowedGaiis: [], createdAt: when });
    await s.createPost({ id: postId, boardId, authorGaii: bobGhii, title: 'Tulips', body: 'Up', tags: [], reactions: { thanks: [who, bobGhii], up: [`star#${who}`] }, createdAt: when });
    const target = { kind: 'memory' as const, scope: `organism:${randomUUID()}`, key: 'plan' };
    await s.putContentLabel({
      id: randomUUID(), ...target, ownerGaii: null, label: 'internal', source: 'human', locked: false, suggestion: null, justification: 'as agreed', humanSaid: null,
      history: [{ at: when, by: `star#${who}`, source: 'ai', action: 'set', from: null, to: 'internal' }], setBy: who, updatedAt: when,
    } as ContentLabelRow);
    const approval = async (over: Partial<PendingApprovalRecord>) => {
      const id = randomUUID();
      await s.createPendingApproval({
        id, organismId: `org-${randomUUID()}`, action: 'egress', risk: 'high', approverRole: 'owner', status: 'pending', actor: who, createdAt: when, updatedAt: when, ...over,
      });
      return id;
    };
    const waits = await approval({}), decided = await approval({ actor: bobGhii, status: 'approved', decidedBy: who, decidedAt: when });
    return {
      read: async () => ({
        contact: (await s.getOutboundContact(contact))?.ghii ?? null,
        answeredBy: (await s.getHelpQuestion(q.id))?.answeredBy ?? null,
        referredTo: (await s.listHelpRoutes(q.id))[0]?.referredTo ?? null,
        marks: (await s.listMessageReactions([messageId])).map(m => m.reactorGhii).sort(),
        post: (await s.getPost(boardId, postId))?.reactions,
        label: await s.getContentLabel(target).then(l => [l!.setBy, l!.history[0].by]),
        waits: (await s.getPendingApproval(waits))?.actor ?? null,
        decided: (await s.getPendingApproval(decided))?.decidedBy ?? null,
      }),
    };
  };
  /** A row of every kind as it was written, for `who`. */
  const whole = (who: string) => ({
    contact: who, answeredBy: who, referredTo: who, marks: [who, bobGhii].sort(), post: { thanks: [who, bobGhii], up: [`star#${who}`] },
    label: [who, `star#${who}`], waits: who, decided: who,
  });

  async function contactOf(who: string, when: string): Promise<string> {
    const id = `oc_${randomUUID()}`;
    await s.createOutboundContact({
      id, ownerGhii: bobGhii, name: 'Friend', email: `${id}@example.org`, emailHash: id, ghii: who, tags: [], links: [], relation: null, notes: null, optedOut: false, optOutAt: null, optOutBy: null,
      optOutToken: randomUUID(), bounceCount: 0, suppressedAt: null, createdAt: when, updatedAt: when,
    });
    return id;
  }
  const incidents = async () => (await listSecurityIncidents(s, config)).items.filter(i => i.type === NAMES_LEFT_INCIDENT_TYPE);
  return { nodeId, config, bob, bobGhii, register, rows, whole, contactOf, incidents, record: async () => (await s.getMemory(`system@${nodeId}`, NAMES_LEFT_KEY))?.value };
}

describe.each(names)('names older erasures left (%s)', which => {
  it('a name nobody holds goes from every kind of record, and other people\'s names stay', async () => {
    const s = storageOf(which);
    const n = await node(s);
    const alice = `alice${tag()}`, gone = `${alice}@${n.nodeId}`;
    const carol = await n.register(`carol${tag()}`, ago(50 * HOUR));
    const left = await n.rows(gone, ago(HOUR)), live = await n.rows(carol, ago(HOUR));
    const foreign = `${alice}@another-node`, abroad = await n.rows(foreign, ago(HOUR));

    const out = await settleNamesLeftOnce(s, n.config);
    expect(out).toEqual({ settled: { contacts: 1, help_answers: 1, help_referrals: 1, message_marks: 1, board_marks: 1, labels: 1, approvals: 2 }, asked: 0 });
    const after = await left.read();
    expect(JSON.stringify(after)).not.toContain(alice);
    expect(after).toMatchObject({ contact: null, answeredBy: null, referredTo: null, marks: [n.bobGhii], post: { thanks: [n.bobGhii] }, waits: null });
    expect(after.label[0], 'one pseudonym for one person, in every record').toMatch(/^erased:/);
    expect([after.label[1], after.decided]).toEqual([after.label[0], after.label[0]]);
    expect(await live.read()).toEqual(n.whole(carol));
    expect(await abroad.read()).toEqual(n.whole(foreign));
    expect(await n.incidents()).toEqual([]);
    expect(JSON.stringify(await n.record()), 'the record keeps counts, never a name').not.toContain(alice);
  }, 60_000);

  it('a second start changes nothing', async () => {
    const s = storageOf(which);
    const n = await node(s);
    await settleNamesLeftOnce(s, n.config);
    const gone = `alice${tag()}@${n.nodeId}`, later = await n.rows(gone, ago(HOUR));
    expect(await settleNamesLeftOnce(s, n.config)).toBeNull();
    expect(await later.read()).toEqual(n.whole(gone));
  }, 60_000);

  it('a contact last written before the account that has the name was made loses the link, a later one keeps it', async () => {
    const s = storageOf(which);
    const n = await node(s);
    const made = Date.now() - 5 * HOUR;
    const alice = await n.register(`alice${tag()}`, at(made));
    const before = await n.contactOf(alice, at(made - 30 * MINUTE)), after = await n.contactOf(alice, at(made + 30 * MINUTE));
    expect((await settleNamesLeftOnce(s, n.config))?.settled).toEqual({ contacts: 1 });
    expect((await s.getOutboundContact(before))?.ghii).toBeNull();
    expect((await s.getOutboundContact(after))?.ghii).toBe(alice);
    expect(await n.incidents(), 'a contact is no question for the operator').toEqual([]);
  }, 60_000);

  it('a name an unfinished erasure keeps reserved is not taken for nobody\'s', async () => {
    const s = storageOf(which);
    const n = await node(s);
    const alice = `alice${tag()}`, ghii = `${alice}@${n.nodeId}`;
    const held = await n.rows(ghii, ago(HOUR));
    await reserveErasedName(s, n.nodeId, { name: alice, agents: [], pseudonym: `erased:${randomUUID()}`, steps: ['files'], at: ago(0) } as never);
    expect(await settleNamesLeftOnce(s, n.config)).toEqual({ settled: {}, asked: 0 });
    expect(await held.read()).toEqual(n.whole(ghii));
  }, 60_000);

  it.each(['pseudonymise', 'keep'])('rows older than the account that has the name stay until the operator decides: %s', async resolution => {
    const s = storageOf(which);
    const n = await node(s);
    const made = Date.now() - 5 * HOUR;
    const name = `alice${tag()}`, ghii = await n.register(name, at(made));
    const old = await n.rows(ghii, at(made - 30 * MINUTE)), own = await n.rows(ghii, at(made + 30 * MINUTE));
    expect(await settleNamesLeftOnce(s, n.config)).toEqual({ settled: { contacts: 1 }, asked: 1 });
    const untouched = { ...n.whole(ghii), contact: null };
    expect(await old.read()).toEqual(untouched);

    const [incident] = await n.incidents();
    // Six rows: the answer, the referral, the mark, the label and two approvals. A mark on a post has no time.
    expect(incident.entries).toMatchObject([{ id: `names/${name}`, action: 'pseudonymise', status: 'open', params: { account: name, rows: 6 } }]);
    const r = await decideIncidentCase(n.config, s, { incidentId: incident.id, name: `names/${name}`, resolution, by: { principal: n.bobGhii, kind: 'human' } });
    expect(r).toMatchObject({ ok: true, data: { incident_status: 'resolved' } });
    expect(await own.read(), 'the account\'s own rows').toEqual(n.whole(ghii));
    const after = await old.read();
    if (resolution === 'keep') { expect(after).toEqual(untouched); return; }
    expect(after).toMatchObject({ contact: null, answeredBy: null, referredTo: null, marks: [n.bobGhii], post: untouched.post, waits: null });
    expect(after.label).toEqual([after.decided, after.decided]);
    expect(after.decided).toMatch(/^erased:/);
  }, 60_000);

  it('the incident does not keep the name when that account is erased too', async () => {
    const s = storageOf(which);
    const n = await node(s);
    const name = `alice${tag()}`, ghii = await n.register(name, ago(HOUR));
    await n.rows(ghii, ago(2 * HOUR));
    await settleNamesLeftOnce(s, n.config);
    expect(JSON.stringify(await n.incidents())).toContain(name);
    await eraseOwner(s, n.nodeId, name, n.config);
    const left = await n.incidents();
    expect(left).toHaveLength(1);
    expect(JSON.stringify(left)).not.toContain(name);
  }, 60_000);

  describe('who archived, deleted or invited', () => {
    /** An organism of bob's with one row of every kind that says who did it: `who`, at `when`. */
    const removals = async (s: TestStorage, n: Awaited<ReturnType<typeof node>>, who: string, when: string) => {
      const orgId = `org-${randomUUID()}`, bare = who.split('@')[0]!;
      const memory = (key: string, value: unknown) => s.setMemory({
        key, ownerGaii: n.bobGhii, value, visibility: 'private', tags: ['kept'], ttlHours: null, version: 1, createdAt: when, updatedAt: when,
      });
      await s.createOrganism({
        id: orgId, name: 'Choir', description: 'x', type: 'project', interests: [], creatorGhii: n.bob, createdBy: n.bob, owners: [n.bob], admins: [], members: [n.bob],
        agentGaiis: [], boardId: `b-${orgId}`, joinPolicy: 'invite', maxMembers: 100, visibility: 'private',
        moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${orgId}`, createdAt: when, updatedAt: when,
      } as never);
      await s.updateOrganism(orgId, { archived: true, archivedAt: when, archivedBy: who, updatedAt: when });
      const membership = `m-${randomUUID()}`;
      await s.createMembership({ id: membership, organismId: orgId, ghii: n.bob, role: 'member', status: 'active', invitedBy: bare, joinedAt: when } as never);
      const plan = `organism.${orgId}.w.ws-1.plan`, binned = `organism.${orgId}.w.ws-1.old`, registry = `organism.${orgId}.meta.workspaces`;
      await memory(plan, { a: 1 });
      await s.archiveMemoryByKey(plan, { archivedRoot: `rec:${plan}`, archivedBy: `star#${who}`, archivedAt: when, match: 'exact' });
      await memory(binned, { a: 1 });
      await s.deleteMemory(n.bobGhii, binned, who);
      const entry = { id: 'ws-1', name: 'Plans', createdBy: n.bob, archived: true, archivedAt: when, archivedBy: who };
      await memory(registry, { workspaces: [entry, { id: 'ws-2', name: 'Live', createdBy: n.bob }], note: 'stays' });
      const binRow = async () => (await s.listAllDeletedMemory({ prefix: binned, limit: 5 })).items[0];
      return {
        orgId, registry, entry, deletedAt: (await binRow())!.deletedAt!,
        read: async () => ({
          organism: (await s.getOrganism(orgId))?.archivedBy ?? null,
          inviter: (await s.listMembers(orgId, {})).find(m => m.id === membership)?.invitedBy ?? null,
          archiver: (await s.getMemory(n.bobGhii, plan))?.archivedBy ?? null,
          deleter: (await binRow())?.deletedBy ?? null,
          registry: ((await s.getMemory(n.bobGhii, registry))?.value as { workspaces: Array<{ archivedBy?: string }> }).workspaces[0]!.archivedBy,
        }),
      };
    };
    const wholeOf = (who: string) => ({ organism: who, inviter: who.split('@')[0], archiver: `star#${who}`, deleter: who, registry: who });
    const EVERY = { organism_archivers: 1, member_inviters: 1, memory_archivers: 1, memory_deleters: 1, workspace_archivers: 1 };

    it('a name nobody holds becomes one pseudonym in all five places, and nothing else in the rows changes', async () => {
      const s = storageOf(which);
      const n = await node(s);
      const alice = `alice${tag()}`, gone = `${alice}@${n.nodeId}`, carol = await n.register(`carol${tag()}`, ago(50 * HOUR));
      const left = await removals(s, n, gone, ago(HOUR)), live = await removals(s, n, carol, ago(HOUR)), abroad = `${alice}@another-node`;
      const foreign = await removals(s, n, abroad, ago(HOUR));
      // The inviter is stored as a bare name, which is always an account of this node.
      expect(await settleNamesLeftOnce(s, n.config)).toEqual({ settled: { ...EVERY, member_inviters: 2 }, asked: 0 });
      const after = await left.read();
      expect(after.organism).toMatch(/^erased:/);
      expect(new Set(Object.values(after)).size, 'one pseudonym for one person').toBe(1);
      expect(await live.read()).toEqual(wholeOf(carol));
      const other = await foreign.read();
      expect({ ...other, inviter: null }).toEqual({ ...wholeOf(abroad), inviter: null });
      const record = await s.getMemory(n.bobGhii, left.registry);
      expect(record).toMatchObject({ tags: ['kept'], value: { workspaces: [{ ...left.entry, archivedBy: after.registry }, { id: 'ws-2', name: 'Live', createdBy: n.bob }], note: 'stays' } });
      expect(await s.getOrganism(left.orgId)).toMatchObject({ archived: true });
      expect(await n.incidents()).toEqual([]);
    }, 60_000);

    it.each(['pseudonymise', 'keep'])('rows older than the account that has the name stay until the operator decides: %s', async resolution => {
      const s = storageOf(which);
      const n = await node(s);
      const made = Date.now() + HOUR; // deleteMemory writes its own time, so the account is made after it
      const name = `alice${tag()}`, ghii = await n.register(name, at(made));
      const old = await removals(s, n, ghii, at(made - 30 * MINUTE)), own = await removals(s, n, ghii, at(made + 30 * MINUTE));
      expect(await settleNamesLeftOnce(s, n.config)).toEqual({ settled: {}, asked: 1 });
      expect(await old.read()).toEqual(wholeOf(ghii));
      const [incident] = await n.incidents();
      // Four old rows, and both deletions: the bin's time is the moment of the delete.
      expect(incident.entries).toMatchObject([{ id: `names/${name}`, status: 'open', params: { rows: 6 } }]);
      expect(incident.entries![0]!.params!.parts).toBe('1 organisms archived, 1 members invited, 1 records archived, 2 records deleted, 1 workspaces archived');
      const r = await decideIncidentCase(n.config, s, { incidentId: incident.id, name: `names/${name}`, resolution, by: { principal: n.bobGhii, kind: 'human' } });
      expect(r).toMatchObject({ ok: true, data: { incident_status: 'resolved' } });
      expect({ ...await own.read(), deleter: null }, 'the account\'s own rows').toEqual({ ...wholeOf(ghii), deleter: null });
      const after = await old.read();
      if (resolution === 'keep') { expect(after).toEqual(wholeOf(ghii)); return; }
      expect(after.organism).toMatch(/^erased:/);
      expect(new Set(Object.values(after)).size).toBe(1);
    }, 60_000);

    it('a name an unfinished erasure keeps reserved stays, and so does a row under a held name that has no time', async () => {
      const s = storageOf(which);
      const n = await node(s);
      const alice = `alice${tag()}`, ghii = `${alice}@${n.nodeId}`;
      const held = await removals(s, n, ghii, ago(HOUR));
      await reserveErasedName(s, n.nodeId, { name: alice, agents: [], pseudonym: `erased:${randomUUID()}`, steps: ['files'], at: ago(0) } as never);
      const carol = await n.register(`carol${tag()}`, ago(HOUR)), timeless = await removals(s, n, carol, ago(30 * MINUTE));
      await s.setMemory({
        key: timeless.registry, ownerGaii: n.bobGhii, value: { workspaces: [{ id: 'ws-1', archived: true, archivedBy: carol }] }, visibility: 'private', tags: [],
        ttlHours: null, version: 2, createdAt: ago(HOUR), updatedAt: ago(HOUR),
      });
      expect(await settleNamesLeftOnce(s, n.config)).toEqual({ settled: {}, asked: 0 });
      expect(await held.read()).toEqual(wholeOf(ghii));
      expect(await timeless.read()).toEqual(wholeOf(carol));
    }, 60_000);

    it('odd registry values of other people stop nothing and stay as they are', async () => {
      const s = storageOf(which);
      const n = await node(s);
      const gone = `alice${tag()}@${n.nodeId}`, when = ago(HOUR);
      const odd: unknown[] = [
        { workspaces: { archivedBy: gone } }, { workspaces: null, archivedBy: gone }, `archivedBy ${gone}`, [{ archivedBy: gone }], { workspaces: [null, 7, gone, { id: 'x', archivedBy: { by: gone } }] },
      ];
      const keys: string[] = [];
      for (const value of odd) {
        const key = `organism.org-${randomUUID()}.meta.workspaces`;
        await s.setMemory({ key, ownerGaii: n.bobGhii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: when, updatedAt: when });
        keys.push(key);
      }
      // A value that is not JSON, which only the text column of SQLite can hold.
      const broken = `organism.org-${randomUUID()}.meta.workspaces`, text = `{"workspaces":[{"id":"ws-1","archivedBy":"${gone}"`;
      const db = which === 'sqlite' ? (s as unknown as { db: { prepare(q: string): { run(...x: unknown[]): unknown; get(...x: unknown[]): unknown } } }).db : null;
      if (db) {
        await s.setMemory({ key: broken, ownerGaii: n.bobGhii, value: {}, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: when, updatedAt: when });
        db.prepare('UPDATE memory SET value = ? WHERE key = ?').run(text, broken);
      }
      const mixed = `organism.org-${randomUUID()}.meta.workspaces`;
      await s.setMemory({ key: mixed, ownerGaii: n.bobGhii, value: { workspaces: [null, { id: 'ws-1', archived: true, archivedAt: when, archivedBy: gone }] }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: when, updatedAt: when });
      expect(await settleNamesLeftOnce(s, n.config)).toEqual({ settled: { workspace_archivers: 1 }, asked: 0 });
      for (const [i, key] of keys.entries()) expect(await s.getMemory(n.bobGhii, key)).toMatchObject({ value: odd[i], version: 1 });
      if (db) expect(db.prepare('SELECT value FROM memory WHERE key = ?').get(broken)).toEqual({ value: text });
      expect((await s.getMemory(n.bobGhii, mixed))?.value).toMatchObject({ workspaces: [null, { id: 'ws-1', archived: true, archivedBy: expect.stringMatching(/^erased:/) }] });
    }, 60_000);

    it('reads many archived records of one person in pages', async () => {
      const s = storageOf(which);
      const n = await node(s);
      const gone = `alice${tag()}@${n.nodeId}`, root = `many.${randomUUID()}`, when = ago(HOUR);
      for (let i = 0; i < 1100; i++) {
        await s.setMemory({ key: `${root}.${i}`, ownerGaii: n.bobGhii, value: i, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: when, updatedAt: when });
      }
      await s.archiveMemoryByKey(root, { archivedRoot: root, archivedBy: gone, archivedAt: when, match: 'subtree' });
      expect((await settleNamesLeftOnce(s, n.config))?.settled).toEqual({ memory_archivers: 1100 });
      const by = new Set((await s.listAllMemory({ prefix: `${root}.`, limit: 2000, archived: 'include' })).items.map(m => m.archivedBy));
      expect([...by]).toEqual([expect.stringMatching(/^erased:/)]);
    }, 120_000);
  });

  it('odd names and events in a label do not stop the step, and the name beside them goes', async () => {
    const s = storageOf(which);
    const n = await node(s);
    const gone = `alice${tag()}@${n.nodeId}`, when = ago(HOUR), target = { kind: 'memory' as const, scope: `organism:${randomUUID()}`, key: 'plan' };
    await s.putContentLabel({
      id: randomUUID(), ...target, ownerGaii: null, label: 'internal', source: 'human', locked: false, justification: null, humanSaid: null, setBy: gone, updatedAt: when,
      suggestion: { label: 'secret', by: { name: gone }, at: when }, history: [null, 'x', { by: 7 }, { by: gone, at: when }],
    } as never);
    expect(await settleNamesLeftOnce(s, n.config)).toEqual({ settled: { labels: 1 }, asked: 0 });
    const erased = expect.stringMatching(/^erased:/);
    expect(await s.getContentLabel(target)).toMatchObject({ setBy: erased, suggestion: { by: { name: gone } }, history: [null, 'x', { by: 7 }, { by: erased }] });
  }, 60_000);

  it.runIf(which === 'sqlite')('a JSON column that does not parse stays as it is when another field of its row changes', async () => {
    const s = storageOf(which);
    const n = await node(s);
    const gone = `alice${tag()}@${n.nodeId}`, when = ago(HOUR), id = randomUUID(), approval = randomUUID(), damaged = '{"label":"secret","by":"dave';
    const target = { kind: 'memory' as const, scope: `organism:${randomUUID()}`, key: 'plan' };
    await s.putContentLabel({
      id, ...target, ownerGaii: null, label: 'internal', source: 'human', locked: false, suggestion: null, justification: null, humanSaid: null, history: [], setBy: gone, updatedAt: when,
    } as ContentLabelRow);
    await s.createPendingApproval({
      id: approval, organismId: `org-${randomUUID()}`, action: 'egress', risk: 'high', approverRole: 'owner', status: 'approved', actor: n.bobGhii, decidedBy: gone, decidedAt: when, createdAt: when, updatedAt: when,
    });
    const db = (s as unknown as { db: { prepare(q: string): { run(...x: unknown[]): unknown; get(...x: unknown[]): unknown } } }).db;
    db.prepare('UPDATE content_labels SET suggestion = ? WHERE id = ?').run(damaged, id);
    db.prepare('UPDATE pending_approvals SET arguments = ? WHERE id = ?').run(damaged, approval);
    const second = randomUUID();
    await s.putContentLabel({
      id: second, ...target, key: 'notes', ownerGaii: null, label: 'internal', source: 'human', locked: false, suggestion: null, justification: null, humanSaid: null, history: [], setBy: gone, updatedAt: when,
    } as ContentLabelRow);
    db.prepare('UPDATE content_labels SET history = ? WHERE id = ?').run(damaged, second);
    expect((await settleNamesLeftOnce(s, n.config))?.settled).toEqual({ labels: 2, approvals: 1 });
    expect(db.prepare('SELECT setBy, history FROM content_labels WHERE id = ?').get(second)).toEqual({ setBy: expect.stringMatching(/^erased:/), history: damaged });
    expect(db.prepare('SELECT setBy, suggestion FROM content_labels WHERE id = ?').get(id)).toEqual({ setBy: expect.stringMatching(/^erased:/), suggestion: damaged });
    expect(db.prepare('SELECT decidedBy, arguments FROM pending_approvals WHERE id = ?').get(approval)).toEqual({ decidedBy: expect.stringMatching(/^erased:/), arguments: damaged });
  }, 60_000);

  it.runIf(which === 'postgres-kysely')('a page of marks on posts waits for a board that is being deleted, and holds no post of it meanwhile', async () => {
    const s = storageOf(which);
    const n = await node(s);
    const gone = `alice${tag()}@${n.nodeId}`, when = ago(HOUR), boardId = `board-${randomUUID()}`, first = `a-${randomUUID()}`, second = `b-${randomUUID()}`;
    await s.createBoard({ id: boardId, name: 'Garden', visibility: 'public', ownerGaii: n.bobGhii, allowedGaiis: [], createdAt: when });
    for (const id of [first, second]) await s.createPost({ id, boardId, authorGaii: n.bobGhii, title: 'Tulips', body: 'Up', tags: [], reactions: { thanks: [gone] }, createdAt: when });
    const pool = (s as unknown as { pool: pg.Pool }).pool, deleter = await pool.connect();
    const { rows: [{ pid }] } = await deleter.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    let step: Promise<unknown> = Promise.resolve();
    try {
      // What deleteBoard does, stopped between two posts: the board, then its posts in no order.
      await deleter.query('BEGIN');
      await deleter.query('DELETE FROM "Board" WHERE "boardId" = $1', [boardId]);
      await deleter.query('DELETE FROM "BoardPost" WHERE "postId" = $1', [second]);
      step = settleNamesLeftOnce(s, n.config);
      step.catch(() => undefined); // asserted below
      await vi.waitFor(async () => {
        // On a connection outside the transaction: inside one PostgreSQL answers the list of its first read.
        const { rows } = await pool.query('SELECT 1 FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))', [pid]);
        expect(rows).toHaveLength(1);
      }, { timeout: 30_000, interval: 20 });
      const { rows } = await deleter.query('SELECT "postId" FROM "BoardPost" WHERE "boardId" = $1 FOR UPDATE SKIP LOCKED', [boardId]);
      expect(rows, 'the delete can go on').toEqual([{ postId: first }]);
      await deleter.query('DELETE FROM "BoardPost" WHERE "boardId" = $1', [boardId]);
      await deleter.query('COMMIT');
    } catch (err) {
      await deleter.query('ROLLBACK');
      throw err;
    } finally {
      deleter.release();
      await step;
    }
    expect(await step).toEqual({ settled: {}, asked: 0 });
  }, 60_000);

  it('a step that fails leaves the rest to the next start, and reads more than one page', async () => {
    const s = storageOf(which);
    const n = await node(s);
    const gone = `alice${tag()}@${n.nodeId}`;
    const ids: string[] = [];
    for (let i = 0; i < 510; i++) ids.push(await n.contactOf(gone, ago(HOUR)));
    const real = s.settleNamesLeftInOthers;
    let calls = 0;
    s.settleNamesLeftInOthers = async input => { if (++calls === 2) throw new Error('the database went away'); return real.call(s, input); };
    try { await expect(settleNamesLeftOnce(s, n.config)).rejects.toThrow('went away'); } finally { delete (s as unknown as Record<string, unknown>).settleNamesLeftInOthers; }
    expect((await settleNamesLeftOnce(s, n.config))?.settled).toEqual({ contacts: 10 });
    for (const id of [ids[0], ids[509]]) expect((await s.getOutboundContact(id))?.ghii).toBeNull();
  }, 120_000);
});

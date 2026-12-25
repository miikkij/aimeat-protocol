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
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { decideIncidentCase } from '../../src/services/incident-decisions.js';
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

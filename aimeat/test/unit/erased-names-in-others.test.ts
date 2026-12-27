/**
 * @file test/unit/erased-names-in-others.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The name of an account that is erased, inside the values of other people's records
 *   (security review portion 59: F-e8f33f27eb, F-29bd08f5de, F-1b581e15b8, C3): the marks on another
 *   person's board post or message, the link of a contact card, the names in a classification label of an organism's content, and the approvals of an organism.
 *   The storage functions both providers' erasure uses run here on real rows; other people's marks,
 *   labels and approvals, and those of an account whose name only looks alike, stay as they were. SQLite
 *   always, PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/erased-names-in-others.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { NODE, now, people, twoProviders, type People, type TestStorage } from './erasure-test-kit.js';
import { erasedPartyPseudonym } from '../../src/storage/erased-party.js';
import { erasedNames } from '../../src/storage/erased-names.js';
import { eraseNamesInOthersRecords } from '../../src/storage/providers/sqlite/repos/named-in-others-erasure.js';
import { eraseNamesInOthersRecordsDb } from '../../src/storage/providers/postgres-kysely/methods/named-in-others-erasure.js';
import type { ContentLabelRow } from '../../src/storage/types/content-labels.js';
import type { PendingApprovalRecord } from '../../src/storage/types/approvals.js';
import { inviteEmailHash } from '../../src/services/invitations.js';
import { promoteContactsForVerifiedEmail } from '../../src/services/contact-record/verified-email.js';
import { ensureContact } from '../../src/services/outbound/outbound-service.js';
import { holdForApproval, type HoldSpec } from '../../src/services/place/held-approval.js';

requirePostgresWhenAsked('erased-names-in-others');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();
const HOUR = 3600_000;

/** What the erasure of alice runs. `since`: a new holder of the name made at that time; null: nobody has it. */
async function takeOut(s: TestStorage, p: People, which: string, late?: { since: string | null }): Promise<string> {
  const pseudonym = erasedPartyPseudonym();
  // The provider's own handle, which its erasure passes too.
  await s.transaction(async () => { const db = (s as any).db;
    if (which === 'sqlite') eraseNamesInOthersRecords(db, p.alice, [p.aliceGhii], pseudonym, late?.since ?? null);
    else await eraseNamesInOthersRecordsDb(db, p.alice, [p.aliceGhii], pseudonym, late && (async () => late.since));
  });
  return pseudonym;
}

async function postOf(s: TestStorage, p: People, reactions: Record<string, string[]>) {
  const boardId = `board-${randomUUID()}`, id = `post-${randomUUID()}`;
  await s.createBoard({ id: boardId, name: 'Garden', visibility: 'public', ownerGaii: p.bobGhii, allowedGaiis: [], createdAt: now() });
  await s.createPost({ id, boardId, authorGaii: p.bobGhii, title: 'Tulips', body: 'Up', tags: [], reactions, createdAt: now() });
  return { marks: async () => (await s.getPost(boardId, id))?.reactions };
}

async function labelOf(s: TestStorage, over: Partial<ContentLabelRow>) {
  const target = { kind: 'memory' as const, scope: `organism:${randomUUID()}`, key: 'plan' };
  await s.putContentLabel({
    id: randomUUID(), ...target, ownerGaii: null, label: 'internal', source: 'human', locked: false, suggestion: null,
    justification: 'as agreed', humanSaid: null, history: [], setBy: 'x', updatedAt: ago(HOUR), ...over,
  });
  return { read: async () => (await s.getContentLabel(target))! };
}

const ORG = () => `org-${randomUUID()}`;
async function approval(s: TestStorage, over: Partial<PendingApprovalRecord> & { actor: string }) {
  const id = randomUUID();
  await s.createPendingApproval({
    id, organismId: ORG(), action: 'egress', risk: 'high', approverRole: 'owner', status: 'pending', createdAt: ago(HOUR), updatedAt: ago(HOUR), ...over,
  });
  return { id, read: () => s.getPendingApproval(id) };
}
const spec = (orgId: string, principal: string): HoldSpec => ({
  orgId, principal, action: 'team.gate', kind: 'delete', parts: ['plan'], summary: `${principal} asks to delete plan`, approverRole: 'owner', decideUrl: '/x',
  codes: { required: 'R', declined: 'D' }, words: { required: () => 'wait', declined: () => 'no' },
});

describe.each(names)('the erased name in other people\'s records (%s)', which => {
  it('a mark goes, with the marks of the account\'s agents, one of which was removed before', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const near = `m${p.aliceGhii}`, longer = `${p.aliceGhii}-2`;
    const mixed = await postOf(s, p, { thanks: [p.aliceGhii, p.bobGhii, near], up: [p.star, `gone#${p.aliceGhii}`], constructor: [longer] });
    const others = await postOf(s, p, { thanks: [p.bobGhii, near] });
    await takeOut(s, p, which);
    expect(await mixed.marks()).toEqual({ thanks: [p.bobGhii, near], constructor: [longer] });
    expect(await others.marks()).toEqual({ thanks: [p.bobGhii, near] });
  });

  it('a label and its history stay, and name the pseudonym', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const at = ago(HOUR);
    const label = await labelOf(s, {
      setBy: p.aliceGhii,
      suggestion: { label: 'public', by: p.star, at, source: 'ai', why: 'CANNOT_LOWER', reason: 'It is published.' },
      history: [
        { at, by: p.aliceGhii, source: 'human', action: 'set', from: null, to: 'internal', justification: 'as agreed' },
        { at, by: p.bobGhii, source: 'human', action: 'set', from: 'internal', to: 'internal' },
        { at, by: `gone#${p.aliceGhii}`, source: 'ai', action: 'suggest', from: 'internal', to: 'public' },
      ],
    });
    const before = await label.read();
    const theirs = await labelOf(s, { setBy: p.bobGhii, history: [{ at, by: `m${p.aliceGhii}`, source: 'human', action: 'set', from: null, to: 'internal' }] });
    const untouched = await theirs.read();
    const pseudonym = await takeOut(s, p, which);
    const after = await label.read();
    expect(JSON.stringify(after)).not.toContain(p.alice);
    expect(after).toEqual({
      ...before, setBy: pseudonym, suggestion: { ...before.suggestion, by: pseudonym },
      history: [{ ...before.history[0], by: pseudonym }, before.history[1], { ...before.history[2], by: pseudonym }],
    });
    expect(await theirs.read()).toEqual(untouched);
  });

  it('a change of a label read before the erasure is written on the label as it is after', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const at = ago(HOUR);
    const label = await labelOf(s, { setBy: p.aliceGhii, history: [{ at, by: p.aliceGhii, source: 'human', action: 'set', from: null, to: 'internal' }] });
    const read = await label.read();
    await takeOut(s, p, which);
    expect(await s.putContentLabel({ ...read, label: 'secret', updatedAt: now() }, { unchangedSince: read }), 'the old copy is not written back').toBe(false);
  });

  it.each(['the person', 'an agent', 'an agent removed before'])('approvals of %s: the waiting one goes, a decision stays without the name', async who => {
    const s = storageOf(which);
    const p = await people(s);
    const actor = who === 'the person' ? p.aliceGhii : who === 'an agent' ? p.star : `gone#${p.aliceGhii}`;
    const args = { kind: 'delete', fingerprint: 'f1', ws: 'ws-1', note: `for ${p.bob}`, target: { createdBy: p.alice, holder: p.aliceGhii } };
    const waiting = await approval(s, { actor, arguments: args });
    const decided = { decidedBy: p.bob, decidedAt: ago(HOUR), arguments: args };
    const yes = await approval(s, { actor, status: 'approved', prompt: `${p.alice} suggests adding the space "Seeds".`, resolutionNote: `approved: as ${actor} asked`, ...decided });
    const no = await approval(s, { actor, status: 'rejected', prompt: `${actor} asks to delete plan`, resolutionNote: 'declined: not yet', ...decided });
    const pseudonym = await takeOut(s, p, which);

    expect(await waiting.read()).toBeNull();
    for (const row of [yes, no]) expect(JSON.stringify(await row.read())).not.toContain(p.alice);
    expect(await yes.read()).toMatchObject({
      actor: pseudonym, status: 'approved', decidedBy: p.bob, prompt: `${pseudonym} suggests adding the space "Seeds".`, resolutionNote: `approved: as ${pseudonym} asked`,
      arguments: { ...args, target: { createdBy: pseudonym, holder: pseudonym } }, createdAt: expect.any(String),
    });
    expect(await no.read()).toMatchObject({ actor: pseudonym, status: 'rejected', prompt: `${pseudonym} asks to delete plan`, resolutionNote: 'declined: not yet' });
  });

  it('somebody else\'s waiting approval still waits, and a decision the account made stands without its name', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const near = `m${p.aliceGhii}`;
    const open = await approval(s, { actor: p.bobGhii, prompt: `${p.bobGhii} asks ${p.aliceGhii}.`, arguments: { requester: p.alice, title: p.alice } });
    const made = await approval(s, { actor: p.bobGhii, status: 'approved', decidedBy: p.alice, decidedAt: ago(HOUR), resolutionNote: 'approved: good' });
    const theirs = await approval(s, { actor: near, prompt: `${near} asks x@${p.aliceGhii}-2`, arguments: { a: near, b: [`${p.aliceGhii}.example`] } });
    const untouched = await theirs.read();
    const pseudonym = await takeOut(s, p, which);
    // `title` is not a field for a name, so a word that equals the account's name stays a word.
    expect(await open.read()).toMatchObject({ actor: p.bobGhii, status: 'pending', prompt: `${p.bobGhii} asks ${pseudonym}.`, arguments: { requester: pseudonym, title: p.alice } });
    expect(await made.read()).toMatchObject({ actor: p.bobGhii, status: 'approved', decidedBy: pseudonym, resolutionNote: 'approved: good' });
    expect(await theirs.read()).toEqual(untouched);
  });

  it('an approved ask does not pass for the next agent of the same name', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const orgId = ORG();
    const first = await holdForApproval(s, spec(orgId, p.star));
    await s.updatePendingApproval(first!.details.approval_id, { status: 'approved', decidedBy: p.bob, decidedAt: now(), updatedAt: now() });
    await takeOut(s, p, which);
    const next = await holdForApproval(s, spec(orgId, p.star));
    expect(next?.details.status).toBe('pending');
    expect(next?.details.approval_id).not.toBe(first!.details.approval_id);
  });

  it('a contact card loses the link to the account only, and a new proof of the address links it again', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const card = async (email: string, ghii: string) => {
      const c = await ensureContact(s, p.bobGhii, { name: 'Friend', email });
      await s.linkOutboundContact(c.id, ghii, ago(HOUR));
      await s.setOutboundOptOut(c.id, { optedOut: true, by: 'recipient' }, ago(HOUR));
      return { id: c.id, before: (await s.getOutboundContact(c.id))! };
    };
    const hers = await card(`${p.alice}@example.org`, p.aliceGhii), near = await card(`m${p.alice}@example.org`, `m${p.aliceGhii}`);
    expect(hers.before).toMatchObject({ ghii: p.aliceGhii, optedOut: true });
    await takeOut(s, p, which);
    expect(await s.getOutboundContact(hers.id)).toEqual({ ...hers.before, ghii: null });
    expect(await s.getOutboundContact(near.id)).toEqual(near.before);
    expect(await promoteContactsForVerifiedEmail(s, inviteEmailHash(`${p.alice}@example.org`), p.aliceGhii)).toBe(1);
  });

  it('a mark on a message goes with the agent that made it, other people\'s marks stay', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const messageId = randomUUID();
    for (const [reactorGhii, byAgent] of [[p.aliceGhii, p.star], [p.bobGhii, undefined], [`m${p.aliceGhii}`, undefined]] as const) {
      await s.addMessageReaction({ messageId, reaction: 'ok', reactorGhii, ...(byAgent ? { byAgent } : {}), createdAt: now() });
    }
    await takeOut(s, p, which);
    expect((await s.listMessageReactions([messageId])).map(r => r.reactorGhii).sort()).toEqual([p.bobGhii, `m${p.aliceGhii}`].sort());
  });

  it('after the commit, what the next holder of the name wrote stays, and what was late does not', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const since = ago(HOUR / 2), late = ago(HOUR), theirs = now();
    const marked = await postOf(s, p, { thanks: [p.aliceGhii] });
    const label = await labelOf(s, {
      setBy: p.aliceGhii, updatedAt: theirs,
      history: [{ at: late, by: p.aliceGhii, source: 'human', action: 'set', from: null, to: 'internal' }, { at: theirs, by: p.aliceGhii, source: 'human', action: 'set', from: null, to: 'internal' }],
    });
    const old = await approval(s, { actor: p.aliceGhii });
    const fresh = await approval(s, { actor: p.aliceGhii, createdAt: theirs, updatedAt: theirs, prompt: `${p.alice} suggests adding the space "Seeds".` });
    const messages = [randomUUID(), randomUUID()];
    await s.addMessageReaction({ messageId: messages[0], reaction: 'ok', reactorGhii: p.aliceGhii, createdAt: late });
    await s.addMessageReaction({ messageId: messages[1], reaction: 'ok', reactorGhii: p.aliceGhii, createdAt: theirs });
    await s.addMessageReaction({ messageId: messages[0], reaction: 'ok', reactorGhii: p.bobGhii, createdAt: late });
    const kept = await fresh.read();
    const pseudonym = await takeOut(s, p, which, { since });

    expect(await marked.marks(), 'a mark has no time, so it stays with the holder of the name').toEqual({ thanks: [p.aliceGhii] });
    expect((await label.read()).setBy).toBe(p.aliceGhii);
    expect((await label.read()).history.map(e => e.by)).toEqual([pseudonym, p.aliceGhii]);
    expect(await old.read()).toBeNull();
    expect(await fresh.read()).toEqual(kept);
    const left = (await s.listMessageReactions(messages)).map(r => [r.messageId, r.reactorGhii]);
    expect(left).toHaveLength(2);
    expect(left).toEqual(expect.arrayContaining([[messages[1], p.aliceGhii], [messages[0], p.bobGhii]]));

    await takeOut(s, p, which, { since: null });
    expect(await marked.marks(), 'nobody has the name').toEqual({});
  });
});

describe('a text with a full identity in it', () => {
  const who = erasedNames('alice', [`alice@${NODE}`], 'erased:x');
  it.each([
    [`ask alice@${NODE}.`, 'ask erased:x.'],
    [`"claude#alice@${NODE}" and eco:news#alice@${NODE}, too`, '"erased:x" and erased:x, too'],
    [`(ghii:alice@${NODE})`, '(ghii:erased:x)'],
    [`malice@${NODE} alice@${NODE}-2 alice@${NODE}.example j.alice@${NODE} alice`, `malice@${NODE} alice@${NODE}-2 alice@${NODE}.example j.alice@${NODE} alice`],
  ])('%s', (text, expected) => { expect(who.text(text)).toBe(expected); });
});

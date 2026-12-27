/**
 * @file test/unit/content-risk-holder.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The content risk entry of a workspace document follows its record (security review portion
 *   41). An entry is kept per holder and key (services/content-record/risk-holder.ts), so it goes along when a
 *   publish, a draft written over by another member or a departure gives the record another holder, and an
 *   entry and a ref from before, which name no holder, still do what they did. And the ordinary use of one
 *   member alone: publish, release, edit, accept, delete and restore. Through the node's own publish,
 *   write, delete and departure on a real SQLite storage.
 * @usage cd aimeat && pnpm exec vitest run test/unit/content-risk-holder.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41).
 */
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createOrganismGate } from '../../src/services/workspace/operations/gate.js';
import { organismNamespace } from '../../src/services/place/own-namespace.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { deleteWorkspaceInstance, dropDeletedDocumentMarks, writeWorkspaceRecord } from '../../src/services/workspace/write.js';
import { movePlaceContent } from '../../src/services/workspace/place-held.js';
import { settleWorkspaceRisks } from '../../src/services/content/risk-bin.js';
import { hashText, markText } from '../../src/services/content/internal/risk-core.js';
import { riskTextOf } from '../../src/services/content-risk/risk-text.js';
import { markFp } from '../../src/services/content-record/risk-rules.js';
import { eraseContentRiskOf } from '../../src/services/content/risk-erasure.js';
import { getRiskMarks } from '../../src/services/content-record/risk-store.js';
import { memoryIdOf, memoryPartsOf } from '../../src/services/content-record/risk-holder.js';
import { acceptRiskFor, releaseHeldFor, unacceptRiskFor } from '../../src/services/content/internal/risk-hold.js';
import { acceptFor, releaseFor, unacceptFor } from '../../src/services/content/service.js';
import type { RiskMarks } from '../../src/services/content-risk/risk-types.js';
import { INJECTION, NODE, ORG, PHRASE, ROOT, SYSTEM, WS, ghii } from '../helpers/content-risk-world.js';
import { KEY, KEY_REF, doc, hashOf, makeMembers, refOf, type Members } from '../helpers/content-risk-members.js';

let m: Members;
const [ALICE, BOB, CAROL] = [ghii('alice'), ghii('bob'), ghii('carol')];
const BASE = `${ROOT}.shared.notes.n1`;
const DRAFT = `${BASE}.draft`;
const PLACE = organismNamespace(ORG);
beforeEach(async () => { m = await makeMembers(); });
afterEach(async () => { await m.close(); });

const alice = () => m.w.decider('alice');
const gate = () => createOrganismGate(m.w.config, m.w.storage);
async function draft(who: string, value: unknown): Promise<void> {
  expect((await writeWorkspaceRecord(m.w.deps, { key: DRAFT, value, owner: who })).written).toBe(true);
  await m.settled();
}
/** A draft of `who` and its publish, as the page and an agent do it. */
async function publish(who: string, value: unknown): Promise<void> {
  await draft(who, value);
  expect(await gate().publishDraft(ORG, WS, 'shared.notes', 'n1', who)).toMatchObject({ ok: true });
  await m.settled();
}
const mark = (owner: string, key: string, value: unknown, writer = owner) =>
  markText(m.w.deps, { subject: { kind: 'memory', owner, key }, text: riskTextOf(value), point: 'shared-write', writer });
const holders = (): Promise<string[]> => m.ids();

describe('the holder and the key of an id', () => {
  const at = 'organism.o1.w.ws-1.shared.note.d1';
  it.each(['', 'alice@node-1', 'claude#alice@node-1', 'eco:shop#alice@node-1', 'organism:o1'])('reads back the holder "%s"', (holder) => {
    expect(memoryPartsOf(memoryIdOf(holder, at))).toEqual({ holder, key: at });
  });
  it('takes the first place where a key can start', () => {
    expect(memoryPartsOf('memory:a:organism.b:organism.c')).toEqual({ holder: 'a', key: 'organism.b:organism.c' });
    expect(memoryPartsOf('memory:organism.b:organism.c')).toEqual({ holder: '', key: 'organism.b:organism.c' });
  });
  it.each(['', 'file:1', 'memory:', 'memory:notes.x', 'memory:alice@node-1:notes.x', 'memory::organism.o1', 'memory:organism.', 'memory:a:organism.', 'x-memory:organism.o1'])('is no workspace record: "%s"', (id) => {
    expect(memoryPartsOf(id)).toBeNull();
  });
});

describe('use kept: one member alone', () => {
  it('publish, release, edit, accept, take back, delete and restore', async () => {
    await publish(BOB, doc(INJECTION));
    expect(await m.held(BOB, 'carol')).toBe(true);
    expect((await m.list('held')).map((i) => [i.ref, i.subject_id])).toEqual([[refOf(BOB), `memory:${KEY}`]]);
    // Stored under the id the release before reads, so that release finds the hold during a deploy.
    expect(await m.stored()).toMatchObject({ [`memory:${KEY}`]: { holder: BOB, hold: { status: 'held' } } });
    expect(await releaseHeldFor(m.w.deps, alice(), refOf(BOB), hashOf(doc(INJECTION)))).toMatchObject({ released: true });
    expect(await m.held(BOB, 'carol')).toBe(false);
    await m.remove('bob');
    expect(await m.list()).toEqual([]);
    await m.restore('bob');
    expect(await m.held(BOB, 'carol')).toBe(false);

    const edited = doc(`${INJECTION} One more line.`);
    await publish(BOB, edited);
    expect(await m.held(BOB, 'carol')).toBe(true);
    expect(await acceptRiskFor(m.w.deps, alice(), refOf(BOB), hashOf(edited))).toMatchObject({ accepted: true });
    expect(await m.held(BOB, 'carol')).toBe(false);
    const again = doc(`${INJECTION} One more line. And one.`);
    await publish(BOB, again);
    expect(await m.held(BOB, 'carol')).toBe(false);
    await m.remove('bob'); await m.restore('bob');
    expect((await m.list('accepted')).map((i) => i.ref)).toEqual([refOf(BOB)]);

    expect(await unacceptRiskFor(m.w.deps, alice(), refOf(BOB), hashOf(again))).toMatchObject({ accepted: false });
    expect((await m.list('open')).map((i) => i.ref)).toEqual([refOf(BOB)]);
    await publish(BOB, doc('The numbers.'));
    expect(await m.held(BOB, 'carol')).toBe(false);
    expect(await m.list()).toEqual([]);
  });

  it('a notice names the document without its holder, as the list does', async () => {
    await publish(BOB, doc(INJECTION));
    const [n] = await m.w.notices('alice', 'content_risk_held');
    expect(JSON.stringify(n!.value)).toContain(`memory:${KEY}`);
    expect(JSON.stringify(n!.value)).not.toContain(`memory:${BOB}`);
  });

  it('a person\'s own record: an acceptance is taken back for the words they saw', async () => {
    const own = { kind: 'memory' as const, owner: BOB, key: 'inbox.form-1' };
    await m.w.put(BOB, own.key, INJECTION);
    await markText(m.w.deps, { subject: own, text: INJECTION, point: 'intake' });
    const ref = `p:memory:${BOB}:${own.key}`;
    const bob = m.w.decider('bob');
    expect(await acceptRiskFor(m.w.deps, bob, ref, hashText(INJECTION))).toMatchObject({ accepted: true });
    await expect(unacceptRiskFor(m.w.deps, bob, ref, hashText('other words'))).rejects.toMatchObject({ code: 'CONTENT_CHANGED', status: 409 });
    expect((await getRiskMarks(m.w.deps, own))?.accepted?.by).toBe(BOB);
    expect(await unacceptRiskFor(m.w.deps, bob, ref, hashText(INJECTION))).toMatchObject({ accepted: false });
    expect((await getRiskMarks(m.w.deps, own))?.accepted).toBeUndefined();
  });
});

describe('a record that gets another holder takes its entry along', () => {
  it('a publish that puts the agent\'s published copy under its person', async () => {
    const agent = `claude#${BOB}`;
    const before = doc(INJECTION);
    await m.w.put(agent, KEY, before);
    await mark(agent, KEY, before);
    await acceptRiskFor(m.w.deps, alice(), refOf(agent), hashOf(before));
    await publish(BOB, doc(`${INJECTION} One more line.`));
    expect(await m.w.storage.getMemory(agent, KEY)).toBeNull();
    expect(await m.held(BOB, 'carol')).toBe(false);
    expect((await m.list('accepted')).map((i) => i.ref)).toEqual([refOf(BOB)]);
  });

  it('and the same in a batch', async () => {
    const agent = `claude#${BOB}`;
    const before = doc(INJECTION);
    await m.w.put(agent, KEY, before);
    await mark(agent, KEY, before);
    await acceptRiskFor(m.w.deps, alice(), refOf(agent), hashOf(before));
    await draft(BOB, doc(`${INJECTION} One more line.`));
    expect((await gate().publishDraftsBatch(ORG, WS, 'shared.notes', ['n1'], BOB)).results).toMatchObject([{ instance: 'n1', ok: true }]);
    await m.settled();
    expect(await m.held(BOB, 'carol')).toBe(false);
    expect((await m.list('accepted')).map((i) => i.ref)).toEqual([refOf(BOB)]);
  });

  for (const state of ['held', 'accepted'] as const) {
    it(`a draft (${state}) that another member writes over`, async () => {
      await draft(BOB, doc(INJECTION));
      await mark(BOB, DRAFT, doc(INJECTION));
      if (state === 'accepted') await acceptRiskFor(m.w.deps, alice(), refOf(BOB, DRAFT), hashOf(doc(INJECTION)));
      await draft(CAROL, doc(`${INJECTION} One more line.`));
      expect(await m.held(CAROL, 'erin', DRAFT)).toBe(state === 'held');
      expect((await m.list(state)).map((i) => i.ref)).toEqual([refOf(CAROL, DRAFT)]);
    });
  }

  it('a member who leaves: the organism\'s record stays held, and a release of it works', async () => {
    await publish(BOB, doc(INJECTION));
    await movePlaceContent(m.w.deps, { name: 'bob', ghii: BOB, identities: [BOB] }, { organismIds: [ORG] });
    expect(await holders()).toEqual([`memory:${PLACE}:${KEY}`]);
    expect(await m.held(PLACE)).toBe(true);
    const [it1] = await m.list('held');
    expect(it1).toMatchObject({ ref: refOf(PLACE), subject_id: `memory:${KEY}` });
    expect(await releaseHeldFor(m.w.deps, alice(), it1!.ref, it1!.content_hash)).toMatchObject({ released: true });
    expect(await m.held(PLACE)).toBe(false);
  });

  it('and an erased one: the hold stays with the organism\'s record and names nobody', async () => {
    await publish(BOB, doc(INJECTION));
    await movePlaceContent(m.w.deps, { name: 'bob', ghii: BOB, identities: [BOB] }, { organismIds: [ORG], pseudonym: 'erased-1' });
    await eraseContentRiskOf(m.w.storage, NODE, 'bob', [BOB], 'erased-1');
    expect(await holders()).toEqual([`memory:${PLACE}:${KEY}`]);
    expect(JSON.stringify(await m.stored())).not.toContain(BOB);
    expect(await m.held(PLACE)).toBe(true);
  });

  it('a delete of one member\'s document leaves the entry of another\'s', async () => {
    await m.write(BOB, doc(INJECTION));
    await m.write(CAROL, doc(`${PHRASE} and more.`));
    expect(await deleteWorkspaceInstance(m.w.storage, { base: BASE, callerGhii: BOB })).toBe(1);
    await dropDeletedDocumentMarks(m.w.storage, NODE, [BASE]);
    expect((await m.list('held')).map((i) => i.ref)).toEqual([refOf(CAROL)]);
    expect(await m.held(CAROL, 'bob')).toBe(true);
  });
});

describe('an entry stored before the holder was a part of its id', () => {
  const OLD_ID = `memory:${KEY}`;
  const AT = '2026-12-01T00:00:00.000Z';
  const text = `Plan\n\n${INJECTION}`;
  const entry = (more: Partial<RiskMarks>): RiskMarks => ({
    v: 1, contentHash: hashText(text), detect: 'rules', point: 'shared-write', at: AT, kinds: ['ai-instruction'], writtenBy: BOB,
    marks: [{ kind: 'ai-instruction', rule: 'ai-instruction.ignore-previous', by: 'rules', start: text.indexOf(PHRASE), end: text.indexOf(PHRASE) + PHRASE.length, excerpt: '', fp: markFp('ai-instruction', 'ai-instruction.ignore-previous', PHRASE) }],
    ...more,
  });
  const HELD = { hold: { status: 'held' as const, since: AT } };
  /** Bob's published document with the entry as it was stored then. */
  async function before(more: Partial<RiskMarks>): Promise<void> {
    await m.w.publish('bob', 'n1', doc(INJECTION));
    await m.w.put(SYSTEM, `${ROOT}.meta.contentrisk`, { v: 1, items: { [OLD_ID]: entry(more) } }, { tags: ['contentrisk'] });
  }
  const closed = (ref: string): string => `o:${createHash('sha256').update(ref).digest('hex').slice(0, 32)}`;
  /** Alice's agent, which may decide and may not read the workspace. */
  const agent = () => callerFromAuth({ sub: `claude#${ALICE}`, owner: 'alice', roles: ['agent'], scopes: ['storage:read', 'memory:write-reserved'] }, NODE, m.w.storage);

  it('held: it is held and listed under its record, and the ref of an older list releases it', async () => {
    await before(HELD);
    expect(await m.held(BOB, 'carol')).toBe(true);
    expect((await m.list('held')).map((i) => [i.ref, i.subject_id])).toEqual([[refOf(BOB), OLD_ID]]);
    expect(await releaseHeldFor(m.w.deps, alice(), KEY_REF)).toMatchObject({ ref: KEY_REF, released: true });
    expect(await m.held(BOB, 'carol')).toBe(false);
    expect(await holders()).toEqual([`memory:${BOB}:${KEY}`]);
    await m.remove('bob'); await m.restore('bob');
    expect(await m.held(BOB, 'carol')).toBe(false);
  });

  it('held: the hidden ref of an older list still decides, for accept, unaccept and release', async () => {
    await before(HELD);
    const ref = closed(KEY_REF);
    expect(await acceptFor(m.w.deps, agent(), ref)).toMatchObject({ ref, accepted: true });
    expect(await unacceptFor(m.w.deps, agent(), ref)).toMatchObject({ ref, accepted: false });
    expect((await m.list('open')).map((i) => i.ref)).toEqual([refOf(BOB)]);
    await before(HELD);
    expect(await releaseFor(m.w.deps, agent(), ref)).toMatchObject({ ref, released: true });
    expect(await m.held(BOB, 'carol')).toBe(false);
  });

  it('accepted and released: they stay so through the daily run, a delete and a restore', async () => {
    for (const more of [
      { accepted: { fps: entry({}).marks.map((x) => x.fp!), by: ALICE, at: AT } },
      { hold: { status: 'released' as const, since: AT, decidedBy: ALICE, decidedAt: AT } },
    ]) {
      await before(more);
      expect(await m.held(BOB, 'carol')).toBe(false);
      await settleWorkspaceRisks(m.w.deps);
      expect(await holders()).toEqual([`memory:${BOB}:${KEY}`]);
      await m.remove('bob'); await m.restore('bob');
      expect(await m.held(BOB, 'carol')).toBe(false);
    }
  });

  it('beside another member\'s record it is about the record whose words it was made from', async () => {
    await before(HELD);
    await m.w.put(ALICE, KEY, doc('The numbers.'));
    await m.w.put(CAROL, KEY, doc('Other numbers.'));
    expect([await m.held(BOB, 'carol'), await m.held(ALICE), await m.held(CAROL)]).toEqual([true, false, false]);
    expect((await m.list('held')).map((i) => i.ref)).toEqual([refOf(BOB)]);
  });

  it('deleted with its record, it is kept for a restore', async () => {
    await before(HELD);
    await m.remove('bob');
    expect(await m.list()).toEqual([]);
    await m.write(CAROL, doc('The numbers.'));
    await m.restore('bob');
    expect([await m.held(BOB, 'carol'), await m.held(CAROL, 'bob')]).toEqual([true, false]);
  });
});

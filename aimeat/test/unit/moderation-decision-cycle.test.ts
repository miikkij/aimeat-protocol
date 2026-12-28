/**
 * @file test/unit/moderation-decision-cycle.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A decision about one piece of content over time: a later decision can be appealed as the first
 *   one could, a deletion after a hide reaches the owner, a deletion that was made is on record whatever a
 *   second moderator does at the same moment, `show` withdraws every decision on the target, and an accepted
 *   appeal says when another decision still hides the content. The use kept: one appeal per decision, one
 *   notice per decision, and a report nobody decided stays undecided. On real storage, both providers.
 * @usage cd aimeat && pnpm exec vitest run test/unit/moderation-decision-cycle.test.ts   (DATABASE_URL adds PostgreSQL)
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 85: A-3, A-5, A-10, H-5, H-9).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { hideApp } from '../../src/services/content-review/app-acts.js';
import { liftDecision, recordDecision } from '../../src/services/moderation/decision.js';
import { withoutFlagHiddenMemory } from '../../src/services/moderation/flags.js';
import { appealFlag, reviewAppeal, reviewFlag } from '../../src/services/moderation/review.js';
import type { FlagRecord } from '../../src/storage/interface.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';
import { NODE, REASON, at, moderationKit, tick, type ModerationKit } from './moderation-test-kit.js';

requirePostgresWhenAsked('moderation-decision-cycle');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const OK = { ok: true };
const ONCE = { ok: false, status: 409, code: 'ALREADY_APPEALED' };

describe.each(names)('%s', (which) => {
  let k: ModerationKit, note = '';
  beforeEach(async () => {
    k = await moderationKit(storageOf(which));
    note = await k.remember(at(k.alice), `note.${k.tag}`, { visibility: 'public' });
  });
  const act = async (who: ModerationKit['alice'], what: string, reason = REASON) => {
    await tick();
    const out = await k.decide(who, 'memory', note, what, reason);
    if (!out.ok) throw new Error(`${out.code}: ${out.message}`);
    return out;
  };
  const appeal = async (flagId: string) => { await tick(); return appealFlag(k.deps, k.alice, flagId, 'it is about the garden'); };
  const answer = async (appealed: Awaited<ReturnType<typeof appeal>>, decision: 'upheld' | 'overturned') => {
    if (!appealed.ok) throw new Error(`${appealed.code}: ${appealed.message}`);
    await tick();
    const out = await reviewAppeal(k.deps, k.dave, appealed.appeal.id, { decision });
    if (!out.ok) throw new Error(`${out.code}: ${out.message}`);
    return out;
  };
  const shown = async () => (await withoutFlagHiddenMemory(k.deps, [(await k.s.getMemory(at(k.alice), `note.${k.tag}`))!])).length === 1;
  const flagsOn = (type = 'memory', id = note) => k.s.getFlagsByTarget(type, id);
  const eventsOf = async (action: string) =>
    (await k.s.listAccountEvents({ ownerGhii: at(k.alice), limit: 50 } as never)).filter(e => e.kind === 'operator_acted' && (e.data as { action?: string }).action === action);

  describe('an appeal is about one decision', () => {
    it('a new decision after an accepted appeal can be appealed', async () => {
      const flag = (await act(k.carol, 'hide')).flag_id!;
      await answer(await appeal(flag), 'overturned');
      await act(k.carol, 'hide', 'It is back, with the same text.');
      const second = await appeal(flag);
      expect(second).toMatchObject({ ok: true, appeal: { status: 'pending' } });
      expect(await appeal(flag)).toMatchObject(ONCE);
      await answer(second, 'overturned');
      expect(await shown()).toBe(true);
    });

    it('a deletion after a refused appeal can be appealed', async () => {
      const flag = (await act(k.carol, 'hide')).flag_id!;
      await answer(await appeal(flag), 'upheld');
      await act(k.carol, 'delete', 'It is worse than it looked.');
      expect(await appeal(flag)).toMatchObject(OK);
    });

    it('use kept: one decision takes one appeal, waiting, refused or accepted', async () => {
      const flag = (await act(k.carol, 'hide')).flag_id!;
      const first = await appeal(flag);
      expect(await appeal(flag)).toMatchObject(ONCE);
      await answer(first, 'upheld');
      expect(await appeal(flag)).toMatchObject(ONCE);
      // The same hide once more is no new decision: the owner is told nothing and appeals nothing.
      await act(k.carol, 'hide');
      expect(await appeal(flag)).toMatchObject(ONCE);
    });

    it('use kept: an accepted appeal is not appealed again', async () => {
      const flag = (await act(k.carol, 'hide')).flag_id!;
      await answer(await appeal(flag), 'overturned');
      expect(await appeal(flag)).toMatchObject(ONCE);
    });
  });

  describe('what the owner is told', () => {
    const decisions = async () => (await k.told(k.alice)).filter(n => n.type === 'flag_actioned').map(n => `${n.title} ${n.body}`);

    it('a deletion after a hide is told with its own reason', async () => {
      await act(k.carol, 'hide', 'Reason one.');
      await act(k.dave, 'delete', 'Reason two.');
      const told = await decisions();
      expect(told).toHaveLength(2);
      expect(told.filter(t => /deleted/i.test(t) && t.includes('Reason two.'))).toHaveLength(1);
    });

    it('switching off what was only hidden is told, and the same act again is not', async () => {
      await k.extension(`tool-${k.tag}`, k.alice.owner);
      const target = { type: 'extension' as const, id: `tool-${k.tag}` };
      const decided = (reason: string, effect: 'noted' | 'stopped') => recordDecision(k.deps, k.erin, target, { reason, effect, owner: k.alice.owner });
      await decided('Reason one.', 'noted');
      await decided('Reason two.', 'stopped');
      await decided('Reason two.', 'stopped');
      const told = await decisions();
      expect(told).toHaveLength(2);
      expect(told.filter(t => /switched off/i.test(t) && t.includes('Reason two.'))).toHaveLength(1);
    });

    it('use kept: a second hide is silent, and a deletion without a hide is told once', async () => {
      await act(k.carol, 'hide');
      await act(k.dave, 'hide', 'Another reason.');
      expect(await decisions()).toHaveLength(1);
      note = await k.remember(at(k.alice), `other.${k.tag}`, { visibility: 'public' });
      await act(k.carol, 'delete');
      expect((await decisions()).filter(t => /deleted/i.test(t))).toHaveLength(1);
    });
  });

  it('a deletion that was made is recorded and told, when another moderator decides at the same moment', async () => {
    const real = k.s.updateFlag.bind(k.s);
    let first = true;
    k.s.updateFlag = async (id, change, expected) => {
      if (!first || change.status !== 'actioned') return real(id, change, expected);
      first = false;
      // The other moderator's hide is stored between this deletion and its decision.
      await real(id, { status: 'actioned', reviewedBy: k.dave.sub, reviewedAt: new Date().toISOString(), reviewNote: 'Reason one.', reviewedAs: 'node' }, 'active');
      return real(id, change, expected);
    };
    try {
      expect(await k.decide(k.carol, 'memory', note, 'delete', 'Reason two.')).toMatchObject({ ok: true, act: 'delete', flag_id: expect.any(String) as unknown });
    } finally { delete (k.s as Partial<typeof k.s>).updateFlag; }
    expect(await k.s.getMemory(at(k.alice), `note.${k.tag}`)).toBeNull();
    expect(await eventsOf('delete')).toHaveLength(1);
    expect((await flagsOn()).map(f => [f.status, f.reviewNote])).toEqual([['actioned', 'Reason two.']]);
    expect((await k.told(k.alice)).filter(n => n.body.includes('Reason two.'))).toHaveLength(1);
  });

  it('use kept: a deletion writes one line in the owner\'s history', async () => {
    await act(k.carol, 'delete');
    expect(await eventsOf('delete')).toHaveLength(1);
  });

  describe('show, while decisions do not bind', () => {
    it('withdraws a decision made on a person\'s report', async () => {
      const flag = await k.report(k.bob, 'memory', note);
      await reviewFlag(k.deps, k.carol, flag.id, 'actioned');
      expect(await shown()).toBe(false);
      expect(await act(k.dave, 'show')).toMatchObject({ act: 'show', flag_id: null });
      expect(await shown()).toBe(true);
      expect(await k.s.getFlag(flag.id)).toMatchObject({ status: 'dismissed' });
    });

    it('does the same for an app', async () => {
      const filename = `game-${k.tag}.html`;
      const now = new Date().toISOString();
      await k.s.createApp({
        ownerGaii: at(k.alice), ownerName: k.alice.owner, filename, data: Buffer.from('<p>x</p>'), mimeType: 'text/html', size: 8, versionNumber: 1,
        manifest: { name: 'Game' }, createdAt: now, updatedAt: now,
      } as never);
      const id = `${k.alice.owner}/${filename}`;
      const flag = await k.report(k.bob, 'app', id);
      await reviewFlag(k.deps, k.carol, flag.id, 'actioned');
      expect(await k.decide(k.carol, 'app', id, 'show')).toMatchObject(OK);
      expect(await k.s.getFlag(flag.id)).toMatchObject({ status: 'dismissed' });
      // The app's own operator endpoint decides nobody's report by the way.
      const again = await k.report(k.dave, 'app', id);
      await reviewFlag(k.deps, k.carol, again.id, 'actioned');
      expect(await hideApp(k.deps, k.erin, { owner: k.alice.owner, filename, by: k.erin.owner, hidden: false })).toMatchObject(OK);
      expect(await k.s.getFlag(again.id)).toMatchObject({ status: 'actioned' });
    });

    it('decides no waiting report, and names the ones that still hide the content', async () => {
      k = await moderationKit(storageOf(which), { autoHideThreshold: 1 });
      note = await k.remember(at(k.alice), `note.${k.tag}`, { visibility: 'public' });
      const decided = await k.report(k.bob, 'memory', note), waiting = await k.report(k.dave, 'memory', note);
      await reviewFlag(k.deps, k.carol, decided.id, 'actioned');
      expect(await act(k.carol, 'show')).toMatchObject({ act: 'show', still_held_by: [waiting.id] });
      expect(await k.s.getFlag(waiting.id)).toMatchObject({ status: 'active' });
      expect(await shown()).toBe(false);
    });

    it('use kept: one waiting report hides nothing, and the answer names none', async () => {
      const waiting = await k.report(k.bob, 'memory', note);
      await act(k.carol, 'hide');
      expect(await act(k.carol, 'show')).not.toHaveProperty('still_held_by');
      expect(await shown()).toBe(true);
      expect(await k.s.getFlag(waiting.id)).toMatchObject({ status: 'active' });
    });

    it('use kept: an act that puts content back by the way leaves a person\'s report decided', async () => {
      const flag = await k.report(k.bob, 'memory', note);
      await reviewFlag(k.deps, k.carol, flag.id, 'actioned');
      expect(await liftDecision(k.deps, k.erin, { type: 'memory', id: note })).toBeNull();
      expect(await k.s.getFlag(flag.id)).toMatchObject({ status: 'actioned' });
    });
  });

  describe('an accepted appeal, while another decision holds', () => {
    const outcome = async () => (await k.told(k.alice)).filter(n => n.type === 'appeal_decided').map(n => n.body);

    it('names the other decision to the moderator and to the owner, and leaves it', async () => {
      const report = await k.report(k.bob, 'memory', note);
      await reviewFlag(k.deps, k.carol, report.id, 'actioned');
      const own = (await act(k.carol, 'hide')).flag_id!;
      const other: FlagRecord = (await flagsOn()).find(f => f.flaggedBy === `system@${NODE}`)!;
      expect([report.id, other.id]).toContain(own);
      const out = await answer(await appeal(report.id), 'overturned');
      expect(out.appeal).toMatchObject({ status: 'overturned', stillHeldBy: [other.id] });
      expect(await k.s.getFlag(other.id)).toMatchObject({ status: 'actioned' });
      expect(await shown()).toBe(false);
      expect(await outcome()).toEqual([expect.stringMatching(/another decision/i)]);
      expect((await outcome())[0]).toContain(other.id);
    });

    it('use kept: with one decision the content shows again, and the notice says so', async () => {
      const out = await answer(await appeal((await act(k.carol, 'hide')).flag_id!), 'overturned');
      expect(out.appeal).not.toHaveProperty('stillHeldBy');
      expect(await shown()).toBe(true);
      expect(await outcome()).toEqual([expect.stringMatching(/was withdrawn/)]);
    });
  });
});

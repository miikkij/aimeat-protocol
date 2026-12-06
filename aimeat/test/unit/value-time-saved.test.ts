/**
 * @file test/unit/value-time-saved.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The time the value report counts as saved (services/value/time-saved.ts): the defaults
 *   record is read leniently and a bad entry is named; with neither a goal baseline nor a default the
 *   minutes are null and the report says so; a deleted result counts no time; a result delivered to a
 *   goal with a baseline is counted by the baseline and taken out of its kind's count; a result made
 *   outside the span is not counted; the node's sum is shown only with five people behind it, and its
 *   split only when no part has fewer.
 * @usage pnpm exec vitest run test/unit/value-time-saved.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-06 — A kind's row names how many record families it covers (families), and a kind
 *     without a default one of them (example).
 *   v1.0.0 — 2026-12-05 — Initial (wish-hy-tyraportti-kerran-kuussa-s-stetty-aika-ja-raportti-omista).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { GoalRecord } from '../../src/services/goals/goals-types.js';
import { GOAL_PREFIX, GOAL_TAG } from '../../src/services/goals/goals-types.js';
import {
  parseKindDefaults, ownTimeSaved, readNodeTimeSaved, familyCounts, formatMinutes, KIND_DEFAULTS_KEY, type FamilyCount,
} from '../../src/services/value/time-saved.js';

const NODE = 'aimeat-local-001-dev';
const ghii = (name: string): string => `${name}@${NODE}`;
const agentOf = (name: string): string => `claude#${name}@${NODE}`;
const SPAN = { from: '2026-11-01', to: '2026-11-30' };
const KIND = 'drafts.offers.*';

const goal = (id: string, baseline: GoalRecord['baseline'], results: Array<{ by: string; ref: string }>): GoalRecord => ({
  type: GOAL_TAG, id, title: `Goal ${id}`, status: 'active', works: [], baseline,
  material: results.map((r, i) => ({ id: `m${i}`, kind: 'result', ref: r.ref, title: 'result', by: r.by, at: '2026-11-10T08:00:00.000Z' })),
} as unknown as GoalRecord);

const counts = (made: number, rejected = 0, kind = KIND): Map<string, FamilyCount> => new Map([[kind, { made, rejected }]]);

describe('reading the defaults record', () => {
  it('takes an entry with its source and date, a bare number as the AI\'s proposal, and names a bad entry', () => {
    const d = parseKindDefaults({
      kinds: {
        [KIND]: { minutes: 20, set_by: 'owner', set_at: '2026-11-02', note: ' by hand ' },
        'notes.daily.*': 5,
        'bad.minus.*': { minutes: -1 },
        'bad.text.*': { minutes: 'ten' },
        'odd.source.*': { minutes: 3, set_by: 'someone' },
      },
    }, '2026-11-20T10:00:00.000Z');
    expect(d.set).toBe(true);
    expect(d.kinds).toEqual([
      { kind: KIND, minutes: 20, setBy: 'owner', setAt: '2026-11-02', note: 'by hand' },
      { kind: 'notes.daily.*', minutes: 5, setBy: 'ai', setAt: '2026-11-20' },
      { kind: 'odd.source.*', minutes: 3, setBy: 'ai', setAt: '2026-11-20' },
    ]);
    expect(d.problems.map(p => p.split(':')[0])).toEqual(['bad.minus.*', 'bad.text.*', 'odd.source.*']);
  });

  it('a missing record is not set, and a record without the map says what it needs', () => {
    expect(parseKindDefaults(null, null)).toMatchObject({ set: false, kinds: [], problems: [] });
    const d = parseKindDefaults({ [KIND]: 20 }, null);
    expect(d.set).toBe(false);
    expect(d.problems[0]).toContain('kinds');
  });
});

describe('minutes as a person reads them', () => {
  it('minutes, whole hours, and hours with minutes', () => {
    expect([formatMinutes(45), formatMinutes(180), formatMinutes(105), formatMinutes(0)]).toEqual(['45 min', '3 h', '1 h 45 min', '0 min']);
  });
});

describe('daily sums as counts per kind', () => {
  it('made is produced and refined; rejected is its own count; other signals are left out', () => {
    const c = familyCounts([
      { family: KIND, signal: 'produced', count: 3, bytes: 0, owners: 1 },
      { family: KIND, signal: 'refined', count: 1, bytes: 0, owners: 1 },
      { family: KIND, signal: 'rejected', count: 2, bytes: 0, owners: 1 },
      { family: KIND, signal: 'corrected', count: 9, bytes: 0, owners: 1 },
    ]);
    expect(c.get(KIND)).toEqual({ made: 4, rejected: 2 });
  });
});

describe('one person\'s time', () => {
  let storage: Storage;
  beforeAll(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }); });

  const setDefaults = (owner: string, kinds: Record<string, unknown>, at = '2026-11-05T08:00:00.000Z') => storage.setMemory({
    key: KIND_DEFAULTS_KEY, ownerGaii: ghii(owner), value: { kinds }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
  });
  const made = (owner: string, key: string, producedAt: string) => storage.upsertValueKeys([{
    ownerGaii: agentOf(owner), key, producer: agentOf(owner), producerLevel: null, producedAt,
    revisions: 0, corrections: 0, correctionBytes: 0, lastCorrectedAt: null, readsByOthers: 0, lastReadAt: null, lastBytes: 10,
  }]);

  it('with no baseline and no default the minutes are null, the report says why, and the kind waits for a number', async () => {
    const t = await ownTimeSaved(storage, ghii('alice'), [], counts(3), SPAN);
    expect(t).toMatchObject({ minutes: null, basis: 'none', from_goal_baselines: 0, from_kind_defaults: 0, kinds: [], goals: [] });
    expect(t.says).toMatch(/not counted/);
    expect(t.defaults).toMatchObject({ key: KIND_DEFAULTS_KEY, set: false, by_ai: 0, by_owner: 0 });
    // families and example: how many record families the kind covers and one of them (the page names it).
    expect(t.without_default).toEqual([{ kind: KIND, standing: 3, families: 1, example: KIND }]);
  });

  it('a default counts the standing results; a deleted one counts no time; the source and date are given', async () => {
    await setDefaults('alice', { [KIND]: { minutes: 20, set_by: 'ai', set_at: '2026-11-04' } });
    const t = await ownTimeSaved(storage, ghii('alice'), [], counts(3, 1), SPAN);
    expect(t).toMatchObject({ minutes: 40, basis: 'kinds-only', from_kind_defaults: 40, from_goal_baselines: 0, without_default: [] });
    expect(t.kinds).toEqual([{ kind: KIND, families: 1, minutes_each: 20, set_by: 'ai', set_at: '2026-11-04', made: 3, rejected: 1, under_goal: 0, counted: 2, minutes: 40 }]);
    expect(t.defaults).toMatchObject({ set: true, by_ai: 1, by_owner: 0, last_set_at: '2026-11-04', updated_at: '2026-11-05T08:00:00.000Z' });
    expect(t.says).toMatch(/1 proposed by the AI, 0 set by the person, latest 2026-11-04/);
  });

  it('more deletions than results in the span never count negative time', async () => {
    const t = await ownTimeSaved(storage, ghii('alice'), [], counts(1, 3), SPAN);
    expect(t.minutes).toBe(0);
    expect(t.kinds[0]).toMatchObject({ counted: 0, minutes: 0 });
  });

  it('a goal\'s result is counted by the baseline and taken out of its kind; one made outside the span is not counted', async () => {
    await made('alice', 'drafts.offers.dune', '2026-11-10T08:00:00.000Z');
    await made('alice', 'drafts.offers.old', '2026-10-10T08:00:00.000Z');
    const g = goal('g1', { minutes: 45, per: 'result', setAt: '2026-11-01T00:00:00.000Z' }, [
      { by: agentOf('alice'), ref: 'drafts.offers.dune' },
      { by: agentOf('alice'), ref: 'drafts.offers.old' },
      { by: agentOf('alice'), ref: 'drafts.offers.deleted' },
    ]);
    const t = await ownTimeSaved(storage, ghii('alice'), [g], counts(3), SPAN);
    expect(t).toMatchObject({ basis: 'goals-and-kinds', from_goal_baselines: 45, from_kind_defaults: 40, minutes: 85 });
    expect(t.goals).toEqual([{ goal_id: 'g1', title: 'Goal g1', per: 'result', minutes_each: 45, counted: 1, minutes: 45 }]);
    expect(t.kinds[0]).toMatchObject({ made: 3, under_goal: 1, counted: 2 });
  });

  it('a baseline per week counts the weeks that had a result, and with no default it says goals only', async () => {
    await made('bob', 'reports.weekly.a', '2026-11-03T08:00:00.000Z');
    await made('bob', 'reports.weekly.b', '2026-11-04T08:00:00.000Z');
    await made('bob', 'reports.weekly.c', '2026-11-17T08:00:00.000Z');
    const g = goal('g2', { minutes: 120, per: 'week', setAt: '2026-11-01T00:00:00.000Z' }, ['a', 'b', 'c'].map(x => ({ by: agentOf('bob'), ref: `reports.weekly.${x}` })));
    const t = await ownTimeSaved(storage, ghii('bob'), [g], counts(3, 0, 'reports.weekly.*'), SPAN);
    expect(t).toMatchObject({ basis: 'goals-only', minutes: 240, from_goal_baselines: 240, from_kind_defaults: 0, without_default: [] });
    expect(t.says).toMatch(/goals only/);
  });
});

describe('the node\'s time', () => {
  const day = '2026-11-12';
  const seed = async (owners: string[], withGoal: string[] = []): Promise<Storage> => {
    const storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
    const at = `${day}T08:00:00.000Z`;
    for (const o of owners) {
      await storage.upsertValueDaily([{ day, ownerGhii: ghii(o), orgId: '', wsId: '', producer: agentOf(o), family: KIND, signal: 'produced', count: 2, bytes: 10 }]);
      await storage.setMemory({
        key: KIND_DEFAULTS_KEY, ownerGaii: ghii(o), value: { kinds: { [KIND]: { minutes: 10, set_by: 'ai', set_at: day } } },
        visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
      });
    }
    for (const o of withGoal) {
      await storage.upsertValueKeys([{
        ownerGaii: agentOf(o), key: 'plans.month.one', producer: agentOf(o), producerLevel: null, producedAt: at,
        revisions: 0, corrections: 0, correctionBytes: 0, lastCorrectedAt: null, readsByOthers: 0, lastReadAt: null, lastBytes: 10,
      }]);
      await storage.setMemory({
        key: `${GOAL_PREFIX}goal-${o}`, ownerGaii: ghii(o),
        value: goal(`goal-${o}`, { minutes: 60, per: 'result', setAt: at }, [{ by: agentOf(o), ref: 'plans.month.one' }]),
        visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
      });
    }
    return storage;
  };

  it('four people: the sum is hidden and nothing about it is given', async () => {
    const storage = await seed(['alice', 'bob', 'carol', 'dave']);
    const { time, byFamily } = await readNodeTimeSaved(storage, SPAN, 5);
    expect(time).toMatchObject({
      minutes: null, from_goal_baselines: null, from_kind_defaults: null, kind_defaults_set_by: { ai: null, owner: null },
      owners: null, hidden: true, split_hidden: false, min_owners: 5,
    });
    expect(byFamily.get(KIND)).toEqual({ saved_minutes: null, saved_from: null });
  });

  it('five people: the sum, its split and the kind\'s minutes are given', async () => {
    const storage = await seed(['alice', 'bob', 'carol', 'dave', 'erin']);
    const { time, byFamily } = await readNodeTimeSaved(storage, SPAN, 5);
    expect(time).toMatchObject({
      minutes: 100, from_goal_baselines: 0, from_kind_defaults: 100, kind_defaults_set_by: { ai: 100, owner: 0 },
      owners: 5, hidden: false, split_hidden: false,
    });
    expect(byFamily.get(KIND)).toEqual({ saved_minutes: 100, saved_from: { goal_baselines: 0, kind_defaults: 100 } });
  });

  it('five people and one of them with a goal: the sum is given, the split is not', async () => {
    const storage = await seed(['alice', 'bob', 'carol', 'dave', 'erin'], ['alice']);
    const { time, byFamily } = await readNodeTimeSaved(storage, SPAN, 5);
    expect(time).toMatchObject({ minutes: 160, from_goal_baselines: null, from_kind_defaults: null, owners: 5, hidden: false, split_hidden: true });
    expect(time.kind_defaults_set_by).toEqual({ ai: null, owner: null });
    // The goal's minutes belong to another kind, which one person is behind.
    expect(byFamily.get('plans.month.*')).toEqual({ saved_minutes: null, saved_from: null });
    expect(byFamily.get(KIND)?.saved_minutes).toBe(100);
  });

  it('a record in an agent\'s namespace is not the person\'s defaults', async () => {
    const storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
    const at = `${day}T08:00:00.000Z`;
    for (const o of ['alice', 'bob', 'carol', 'dave', 'erin']) {
      await storage.upsertValueDaily([{ day, ownerGhii: ghii(o), orgId: '', wsId: '', producer: agentOf(o), family: KIND, signal: 'produced', count: 2, bytes: 10 }]);
      await storage.setMemory({
        key: KIND_DEFAULTS_KEY, ownerGaii: agentOf(o), value: { kinds: { [KIND]: 10 } },
        visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
      });
    }
    const { time } = await readNodeTimeSaved(storage, SPAN, 5);
    expect(time).toMatchObject({ minutes: null, owners: 0, hidden: false });
    expect(time.says).toMatch(/No time is counted/);
  });
});

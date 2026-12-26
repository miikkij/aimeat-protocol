/**
 * @file test/unit/workspace-publish-same-moment.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two publishes of one workspace record at the same moment, single and in a batch
 *   (services/workspace/operations/gate.ts, publish-store.ts). A publish read the record, decided, and wrote the published
 *   copy with no condition, so what it had decided on could be gone: a named version was answered ok
 *   twice, an append-only record was replaced, two people's first publishes removed each other's copy, and
 *   a draft saved meanwhile went with the one that was published.
 *
 *   Beside each race stands the ordinary use: the answers of publishes one after another, a publish that
 *   names no version, and the other records of a batch.
 *
 *   Runs SQLite always and PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-publish-same-moment.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 65, coherence C1).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { now, NODE, people, twoProviders, type People, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { MemoryRecord, OrganismRecord, Storage } from '../../src/storage/interface.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { createOrganismGate } from '../../src/services/workspace/operations/gate.js';
import { writeWorkspaceRecord } from '../../src/services/workspace/write.js';

requirePostgresWhenAsked('workspace-publish-same-moment');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE, contentRiskMode: 'off', contentClassMode: 'off', classificationMode: 'off', workspaceMaxVersions: 0 } as AimeatConfig;
const WS = 'ws-notes';
const text = (words: string) => ({ id: 'n1', text: words });

/**
 * The storage of one request: `after` runs once, when its first read of the record or the space has
 * answered. `guarded`: later, when the single publish is past the write guard and lists the old versions.
 */
function request(real: Storage, after: () => Promise<unknown>, guarded = false): Storage {
  let fired = false;
  return new Proxy(real, {
    get(target, prop) {
      const v = Reflect.get(target, prop, target) as unknown;
      if (typeof v !== 'function') return v;
      const fn = v as (...a: unknown[]) => unknown;
      if (prop !== (guarded ? 'listMemoryKeysByPrefix' : 'listAllMemory')) return fn.bind(target);
      return async (...args: unknown[]) => {
        const out = await fn.apply(target, args);
        const here = guarded ? String(args[0]).endsWith('.version.') : (args[0] as { excludeVersionRows?: boolean })?.excludeVersionRows;
        if (!fired && here) { fired = true; await after(); }
        return out;
      };
    },
  }) as Storage;
}

/** Both requests have read before either goes on. */
function together(real: Storage): [Storage, Storage] {
  let arrived = 0;
  let open!: () => void;
  const both = new Promise<void>(r => { open = r; });
  const wait = () => { if (++arrived === 2) open(); return both; };
  return [request(real, wait), request(real, wait)];
}

describe.each(names)('two publishes at the same moment: %s', which => {
  let s: TestStorage;
  let p: People;
  let org: string;
  const keyOf = (space: string, id = 'n1') => `organism.${org}.w.${WS}.${space}.${id}`;
  const put = (ownerGaii: string, key: string, value: unknown) => s.setMemory({
    key, ownerGaii, value, visibility: 'members' as MemoryRecord['visibility'], tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now(),
  });
  /** A draft as every write path stores it: one holder per key, the version counted on. */
  const draft = (who: string, space: string, words: string, id = 'n1') =>
    writeWorkspaceRecord({ storage: s, config }, { key: `${keyOf(space, id)}.draft`, value: text(words), owner: who });
  const copies = async (key: string) => (await s.listAllMemory({ prefix: key, limit: 50 })).items.filter(r => r.key === key);
  const published = async (space: string, id = 'n1') => (await copies(`${keyOf(space, id)}.latest`)).map(r => (r.value as { text: string }).text);
  const drafts = async (space: string, id = 'n1') => (await copies(`${keyOf(space, id)}.draft`)).map(r => (r.value as { text: string }).text);
  const history = async (space: string, id = 'n1') => (await s.listAllMemory({ prefix: `${keyOf(space, id)}.version.`, limit: 50 })).items
    .map(r => `${r.key.split('.').pop()}:${(r.value as { text: string }).text}`).sort();
  const publish = (storage: Storage, who: string, space: string, expected?: number | null) =>
    createOrganismGate(config, storage).publishDraft(org, WS, space, 'n1', who, expected);
  const batch = (storage: Storage, who: string, space: string, values: Record<string, string>, more: { expected?: Record<string, number>; createOnly?: boolean } = {}) =>
    createOrganismGate(config, storage).publishDraftsBatch(org, WS, space, Object.keys(values), who, more.expected,
      Object.fromEntries(Object.entries(values).map(([id, words]) => [id, { value: text(words) }])), { createOnly: more.createOnly }).then(o => o.results);
  const batchDrafts = (storage: Storage, who: string, space: string, ids: string[], expected?: Record<string, number>) =>
    createOrganismGate(config, storage).publishDraftsBatch(org, WS, space, ids, who, expected).then(o => o.results);

  beforeEach(async () => {
    setThisNodeId(NODE);
    s = storageOf(which);
    p = await people(s);
    org = randomUUID();
    await s.createOrganism({
      id: org, name: 'Choir', description: 'x', type: 'project', interests: [], creatorGhii: p.alice, createdBy: p.alice, owners: [p.alice], admins: [],
      members: [p.alice, p.bob], agentGaiis: [], boardId: `b-${org}`, joinPolicy: 'open', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${org}`, createdAt: now(), updatedAt: now(),
    } as OrganismRecord);
    for (const [name, role] of [[p.alice, 'creator'], [p.bob, 'member']] as const) {
      await s.createMembership({ id: `m-${randomUUID()}`, organismId: org, ghii: name, role, status: 'active', joinedAt: now() });
    }
    await put(p.aliceGhii, `organism.${org}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Notes', createdAt: now(), createdBy: p.alice }] });
    await put(p.aliceGhii, `organism.${org}.w.${WS}.meta.manifest`, { manifestVersion: '1', name: 'Notes', kind: 'project', objectTypes: [
      { name: 'notes', namespace: 'notes' }, { name: 'plans', namespace: 'plans', requires_expected_version: true },
      { name: 'log', namespace: 'log', create_only: true }, { name: 'queue', namespace: 'queue', versioned: false },
    ] });
  });

  describe('one record', () => {
    it('both named version 1: one is published, the other gets the version conflict and its draft is kept', async () => {
      await draft(p.aliceGhii, 'plans', 'first');
      expect(await publish(s, p.aliceGhii, 'plans')).toEqual({ ok: true, version: 1 });
      await draft(p.aliceGhii, 'plans', 'by alice');
      const alice = request(s, async () => {
        await draft(p.bobGhii, 'plans', 'by bob');
        expect(await publish(s, p.bobGhii, 'plans', 1)).toEqual({ ok: true, version: 2 });
      });
      expect(await publish(alice, p.aliceGhii, 'plans', 1)).toMatchObject({
        ok: false, code: 'INVALID', violations: [{ schema_rule: 'write_guard_version_mismatch', params: { current_version: 2 } }],
      });
      expect(await published('plans')).toEqual(['by bob']);
      expect(await history('plans')).toEqual(['1:first', '2:by bob']);
      expect(await drafts('plans')).toEqual(['by alice']);
      // She reads version 2 and publishes over it, as after any other version conflict.
      expect(await publish(s, p.aliceGhii, 'plans', 2)).toEqual({ ok: true, version: 3 });
      expect(await published('plans')).toEqual(['by alice']);
    });

    it('two first publishes of an append-only record by one account: the first text stays', async () => {
      await draft(p.star, 'log', 'one');
      const second = request(s, async () => {
        await draft(p.star, 'log', 'two');
        expect(await publish(s, p.star, 'log')).toEqual({ ok: true, version: 1 });
      });
      expect(await publish(second, p.star, 'log')).toMatchObject({ ok: false, code: 'INVALID', violations: [{ schema_rule: 'write_guard_conflict' }] });
      expect(await published('log')).toEqual(['two']);
      expect(await history('log')).toEqual(['1:two']);
      expect(await drafts('log')).toEqual(['one']);
    });

    it('the same after the write guard has read the record: the named version, and the append-only space', async () => {
      await draft(p.aliceGhii, 'plans', 'first');
      await publish(s, p.aliceGhii, 'plans');
      await draft(p.aliceGhii, 'plans', 'by alice');
      const alice = request(s, async () => {
        await draft(p.bobGhii, 'plans', 'by bob');
        expect(await publish(s, p.bobGhii, 'plans', 1)).toEqual({ ok: true, version: 2 });
      }, true);
      expect(await publish(alice, p.aliceGhii, 'plans', 1)).toMatchObject({ ok: false, code: 'INVALID', violations: [{ schema_rule: 'write_guard_version_mismatch' }] });
      expect([await published('plans'), await history('plans'), await drafts('plans')]).toEqual([['by bob'], ['1:first', '2:by bob'], ['by alice']]);

      await draft(p.star, 'log', 'one');
      const second = request(s, async () => {
        await draft(p.star, 'log', 'two');
        expect(await publish(s, p.star, 'log')).toEqual({ ok: true, version: 1 });
      }, true);
      expect(await publish(second, p.star, 'log')).toMatchObject({ ok: false, code: 'INVALID', violations: [{ schema_rule: 'write_guard_conflict' }] });
      expect([await published('log'), await history('log'), await drafts('log')]).toEqual([['two'], ['1:two'], ['one']]);
    });

    it('two people publish the same new id: the first copy stays, the second is refused and its draft is kept', async () => {
      await draft(p.aliceGhii, 'notes', 'by alice');
      const alice = request(s, async () => {
        await draft(p.bobGhii, 'notes', 'by bob');
        expect(await publish(s, p.bobGhii, 'notes')).toEqual({ ok: true, version: 1 });
      });
      expect(await publish(alice, p.aliceGhii, 'notes')).toMatchObject({ ok: false, code: 'INVALID', violations: [{ schema_rule: 'write_guard_conflict' }] });
      expect((await copies(`${keyOf('notes')}.latest`)).map(r => [r.ownerGaii, (r.value as { text: string }).text])).toEqual([[p.bobGhii, 'by bob']]);
      expect(await history('notes')).toEqual(['1:by bob']);
      expect(await drafts('notes')).toEqual(['by alice']);
    });

    it('two people publish one new draft at once: one published copy is left, at every moment after the first', async () => {
      await draft(p.star, 'notes', 'the plan');
      const [a, b] = together(s);
      const out = await Promise.all([publish(a, p.aliceGhii, 'notes'), publish(b, p.bobGhii, 'notes')]);
      expect(out.map(o => o.ok)).toEqual([true, true]);
      expect(await published('notes')).toEqual(['the plan']);
      expect(await history('notes')).toEqual(['1:the plan']);
      expect(await drafts('notes')).toEqual([]);
    });

    it('a draft saved while the publish runs stays, and the words that were read are published', async () => {
      await draft(p.aliceGhii, 'notes', 'read');
      const alice = request(s, () => draft(p.aliceGhii, 'notes', 'saved meanwhile'));
      expect(await publish(alice, p.aliceGhii, 'notes')).toEqual({ ok: true, version: 1 });
      expect(await published('notes')).toEqual(['read']);
      expect(await drafts('notes')).toEqual(['saved meanwhile']);
      // The same when the published words are unchanged and nothing is written.
      await draft(p.aliceGhii, 'notes', 'read');
      const again = request(s, () => draft(p.aliceGhii, 'notes', 'newer still'));
      expect(await publish(again, p.aliceGhii, 'notes')).toEqual({ ok: true, version: 1, skipped: true });
      expect(await drafts('notes')).toEqual(['newer still']);
    });

    it.each(['notes', 'queue'])('no version named over a published record (%s): both are published, one after the other', async (space) => {
      await draft(p.aliceGhii, space, 'first');
      await publish(s, p.aliceGhii, space);
      await draft(p.aliceGhii, space, 'by alice');
      const alice = request(s, async () => {
        await draft(p.bobGhii, space, 'by bob');
        expect(await publish(s, p.bobGhii, space)).toMatchObject({ ok: true });
      });
      expect(await publish(alice, p.aliceGhii, space)).toMatchObject({ ok: true });
      expect(await published(space)).toEqual(['by alice']);
      expect(await history(space)).toEqual(space === 'queue' ? [] : ['1:first', '2:by bob', '3:by alice']);
      expect(await drafts(space)).toEqual([]);
      expect((await copies(`${keyOf(space)}.latest`))[0]!.version).toBe(3);
    });

    it('two sessions of one account publish the same new id with no version: both are published', async () => {
      await draft(p.star, 'notes', 'one');
      const second = request(s, async () => {
        await draft(p.star, 'notes', 'two');
        expect(await publish(s, p.star, 'notes')).toEqual({ ok: true, version: 1 });
      });
      expect(await publish(second, p.star, 'notes')).toEqual({ ok: true, version: 2 });
      expect(await published('notes')).toEqual(['one']);
      expect(await history('notes')).toEqual(['1:two', '2:one']);
    });

    it('six publishes over one record at once all land, each as its own version', async () => {
      await draft(p.aliceGhii, 'notes', 'start');
      await publish(s, p.aliceGhii, 'notes');
      const out = await Promise.all(Array.from({ length: 6 }, (_, i) => batch(s, i % 2 ? p.aliceGhii : p.bobGhii, 'notes', { n1: `t${i}` })));
      expect(out.flat().map(r => r.ok)).toEqual(Array(6).fill(true));
      expect(out.flat().map(r => r.version).sort()).toEqual([2, 3, 4, 5, 6, 7]);
      expect(await history('notes')).toHaveLength(7);
      expect(await published('notes')).toHaveLength(1);
    });

    it('a record deleted with its draft while the publish runs is not made again', async () => {
      await draft(p.aliceGhii, 'notes', 'first');
      await publish(s, p.aliceGhii, 'notes');
      await draft(p.aliceGhii, 'notes', 'next');
      const alice = request(s, async () => {
        for (const role of ['draft', 'latest', 'version.1']) await s.deleteMemory(p.aliceGhii, `${keyOf('notes')}.${role}`);
      });
      expect(await publish(alice, p.aliceGhii, 'notes')).toEqual({ ok: false, code: 'NO_DRAFT' });
      expect(await published('notes')).toEqual([]);
    });
  });

  describe('a batch', () => {
    it('both named version 1: only that record is refused, the others are stored', async () => {
      await batch(s, p.aliceGhii, 'notes', { n1: 'first' });
      const alice = request(s, async () => {
        expect(await batch(s, p.bobGhii, 'notes', { n1: 'by bob' }, { expected: { n1: 1 } })).toEqual([{ instance: 'n1', ok: true, version: 2 }]);
      });
      expect(await batch(alice, p.aliceGhii, 'notes', { n0: 'zero', n1: 'by alice', n2: 'two' }, { expected: { n1: 1 } })).toMatchObject([
        { instance: 'n0', ok: true, version: 1 }, { instance: 'n1', ok: false, code: 'VERSION_CONFLICT', violations: [{ schema_rule: 'expected_version' }] }, { instance: 'n2', ok: true, version: 1 },
      ]);
      expect(await published('notes')).toEqual(['by bob']);
      expect(await history('notes')).toEqual(['1:first', '2:by bob']);
      expect([await published('notes', 'n0'), await published('notes', 'n2')]).toEqual([['zero'], ['two']]);
    });

    it('a space that demands the version: the second gets its refusal', async () => {
      await batch(s, p.aliceGhii, 'plans', { n1: 'first' });
      const alice = request(s, () => batch(s, p.bobGhii, 'plans', { n1: 'by bob' }, { expected: { n1: 1 } }));
      expect(await batch(alice, p.aliceGhii, 'plans', { n1: 'by alice' }, { expected: { n1: 1 } })).toMatchObject([
        { ok: false, code: 'INVALID', violations: [{ schema_rule: 'write_guard_version_mismatch' }] },
      ]);
      expect(await published('plans')).toEqual(['by bob']);
    });

    it('createOnly, and an append-only space: the first text stays', async () => {
      const only = request(s, () => batch(s, p.star, 'notes', { n1: 'one' }));
      expect(await batch(only, p.star, 'notes', { n1: 'two' }, { createOnly: true })).toMatchObject([{ ok: false, code: 'EXISTS' }]);
      expect(await published('notes')).toEqual(['one']);
      const log = request(s, () => batch(s, p.star, 'log', { n1: 'one' }));
      expect(await batch(log, p.star, 'log', { n1: 'two' })).toMatchObject([{ ok: false, code: 'INVALID', violations: [{ schema_rule: 'write_guard_conflict' }] }]);
      expect(await published('log')).toEqual(['one']);
    });

    it('two people publish the same new id at once: one is refused, and one copy is left', async () => {
      const [a, b] = together(s);
      const out = (await Promise.all([batch(a, p.aliceGhii, 'notes', { n1: 'by alice' }), batch(b, p.bobGhii, 'notes', { n1: 'by bob' })])).flat();
      expect(out.map(r => r.ok).sort()).toEqual([false, true]);
      expect(out.find(r => !r.ok)).toMatchObject({ code: 'VERSION_CONFLICT', violations: [{ schema_rule: 'write_guard_conflict' }] });
      expect(await published('notes')).toEqual([out[0]!.ok ? 'by alice' : 'by bob']);
      expect(await history('notes')).toHaveLength(1);
    });

    it('drafts: the refused one keeps its draft, and one saved meanwhile is not consumed', async () => {
      await draft(p.aliceGhii, 'notes', 'by alice');
      await draft(p.aliceGhii, 'notes', 'read', 'n2');
      const alice = request(s, async () => {
        await draft(p.bobGhii, 'notes', 'by bob');
        expect(await batchDrafts(s, p.bobGhii, 'notes', ['n1'])).toEqual([{ instance: 'n1', ok: true, version: 1 }]);
        await draft(p.aliceGhii, 'notes', 'saved meanwhile', 'n2');
      });
      expect(await batchDrafts(alice, p.aliceGhii, 'notes', ['n1', 'n2'])).toMatchObject([
        { instance: 'n1', ok: false, code: 'VERSION_CONFLICT' }, { instance: 'n2', ok: true, version: 1 },
      ]);
      expect([await published('notes'), await drafts('notes')]).toEqual([['by bob'], ['by alice']]);
      expect([await published('notes', 'n2'), await drafts('notes', 'n2')]).toEqual([['read'], ['saved meanwhile']]);
    });

    it('no version named over a published record: both are published', async () => {
      await batch(s, p.aliceGhii, 'notes', { n1: 'first' });
      const alice = request(s, () => batch(s, p.bobGhii, 'notes', { n1: 'by bob' }));
      expect(await batch(alice, p.aliceGhii, 'notes', { n1: 'by alice' })).toEqual([{ instance: 'n1', ok: true, version: 3 }]);
      expect(await history('notes')).toEqual(['1:first', '2:by bob', '3:by alice']);
    });
  });

  it('holdMemoryAtVersions answers the rows that are at the version named, and none that changed, went or is in the bin', async () => {
    const at = (id: string) => `${keyOf('notes', id)}.latest`;
    for (const id of ['same', 'changed', 'binned', 'gone']) await put(p.aliceGhii, at(id), text(id));
    await put(p.bobGhii, at('same'), text('another holder'));
    await put(p.bobGhii, at('same'), text('and again'));
    await put(p.aliceGhii, at('changed'), text('newer'));
    await s.bulkBinMemory([{ ownerGaii: p.aliceGhii, key: at('binned') }]);
    await s.bulkDeleteMemory([{ ownerGaii: p.aliceGhii, key: at('gone') }]);
    const refs = [...['same', 'changed', 'binned', 'gone', 'never'].map(id => ({ ownerGaii: p.aliceGhii, key: at(id), version: 1 })), { ownerGaii: p.bobGhii, key: at('same'), version: 1 }];
    expect(await s.transaction(() => s.holdMemoryAtVersions(refs))).toEqual([{ ownerGaii: p.aliceGhii, key: at('same') }]);
    // More rows than one statement takes.
    const many = Array.from({ length: 1200 }, (_, i) => ({ ownerGaii: p.aliceGhii, key: at(`none-${i}`), version: 1 }));
    expect(await s.transaction(() => s.holdMemoryAtVersions([...many, refs[0]!]))).toHaveLength(1);
    expect(await s.transaction(() => s.holdMemoryAtVersions([]))).toEqual([]);
  });

  describe('publishes one after another, as before', () => {
    it('a copy under an agent moves to its account, and every draft copy is consumed', async () => {
      await put(p.star, `${keyOf('notes')}.latest`, text('agent\'s own'));
      // Two copies of the draft, as they are when each is written under its writer.
      await put(p.star, `${keyOf('notes')}.draft`, text('older'));
      await put(p.star, `${keyOf('notes')}.draft`, text('newer'));
      await put(p.aliceGhii, `${keyOf('notes')}.draft`, text('hers'));
      expect(await publish(s, p.bobGhii, 'notes')).toEqual({ ok: true, version: 1 });
      expect((await copies(`${keyOf('notes')}.latest`)).map(r => [r.ownerGaii, r.version, (r.value as { text: string }).text])).toEqual([[p.aliceGhii, 2, 'newer']]);
      expect(await drafts('notes')).toEqual([]);
      // What the publish took away can be restored, as every single publish left it.
      expect(await s.restoreMemory(p.star, `${keyOf('notes')}.draft`)).toBe(true);
      expect((await s.getMemory(p.star, `${keyOf('notes')}.draft`))?.value).toEqual(text('newer'));
    });

    it('a second publish with no draft answers NO_DRAFT, and a deleted record goes on from its version', async () => {
      await draft(p.aliceGhii, 'notes', 'one');
      await publish(s, p.aliceGhii, 'notes');
      expect(await publish(s, p.aliceGhii, 'notes')).toEqual({ ok: false, code: 'NO_DRAFT' });
      await s.deleteMemory(p.aliceGhii, `${keyOf('notes')}.latest`);
      await draft(p.aliceGhii, 'notes', 'two');
      expect(await publish(s, p.aliceGhii, 'notes')).toEqual({ ok: true, version: 2 });
      expect((await copies(`${keyOf('notes')}.latest`))[0]!.version).toBe(2);
    });
  });
});

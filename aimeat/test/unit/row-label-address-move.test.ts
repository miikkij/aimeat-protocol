/**
 * @file test/unit/row-label-address-move.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workspace row's label address (services/classification/internal/row-address.ts) and the start
 *   step that carries the labels stored under the space's display name to it
 *   (services/classification/row-address-move.ts), on both storage providers.
 *
 *   What it proves of the step: every row that a read found a label for before finds the same label
 *   after it (a plain name, two rows that shared one key, two spaces where one's name is the other's
 *   namespace); a label set with the namespace stays; a label lost to a rename returns when one row
 *   fits, and becomes one incident when several do; of two labels for one row the stricter counts; an
 *   exception follows its row; the old keys stay until the second pass, which takes over a change made
 *   under one meanwhile and never undoes a newer change at the address (a suggestion alone moves as a
 *   suggestion); a first pass that stops halfway runs again to the same result, also when two spaces
 *   have each other's name, and the second pass never runs before it; and nothing runs twice.
 *
 *   Runs SQLite always and Postgres when DATABASE_URL is set (AIMEAT_CONFORMANCE_REQUIRE_POSTGRES=true
 *   makes a missing DATABASE_URL a failure).
 * @usage cd aimeat && pnpm exec vitest run test/unit/row-label-address-move.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { ContentLabelRow, OrganismRecord, Storage, WorkspaceRowRecord } from '../../src/storage/interface.js';
import { isRowSpaceTarget, parseRowKey, rowSpaceOf, rowSpaceTarget, rowTarget } from '../../src/services/classification/internal/row-address.js';
import {
  BEFORE_PREFIX, moveRowLabelsOnce, settleRowLabelsOnce, ROW_ADDRESS_INCIDENT_TYPE, ROW_ADDRESS_STEP_KEY,
} from '../../src/services/classification/row-address-move.js';
import { claimOnceOnlyStep, ONCE_ONLY_LEASE_MS } from '../../src/services/once-only-step.js';
import { activeExceptionsFor, addException } from '../../src/services/classification/exceptions.js';
import { SECURITY_INCIDENT_PREFIX, securityOwner } from '../../src/services/security-incident.js';

const SQLITE_PATH = `./test/.row-label-move-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const REQUIRE_POSTGRES = process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES === 'true';

/** Times in order: the rows exist, then the labels are set, then a later change. */
const T_ROW = '2026-10-01T00:00:00.000Z';
const T_SET = '2026-10-02T00:00:00.000Z';
const T_LATER = '2026-10-03T00:00:00.000Z';
/** After the first pass, which runs now: a change made between the two passes, and one after that. */
const T_BETWEEN = '2098-01-01T00:00:00.000Z';
const T_LAST = '2099-01-01T00:00:00.000Z';

describe('the label address of a row', () => {
  it('is read back as it was built, whatever the namespace and the row id hold', () => {
    for (const namespace of ['log', 'ops.log', 'a/b', '100%', '%2F', 'a%/b', '/']) {
      for (const rowId of ['r1', 'b/r1', '/x', '%2F']) {
        const t = rowTarget('o1', 'ws1', namespace, rowId);
        expect(parseRowKey(t.key)).toEqual({ ws: 'ws1', namespace, rowId });
        expect(rowSpaceOf(t)).toEqual(rowSpaceTarget('o1', 'ws1', namespace));
        expect(isRowSpaceTarget(t)).toBe(false);
      }
      const space = rowSpaceTarget('o1', 'ws1', namespace);
      expect(parseRowKey(space.key)).toEqual({ ws: 'ws1', namespace, rowId: null });
      expect(isRowSpaceTarget(space)).toBe(true);
    }
  });

  it('keeps two rows apart that shared one key before, and an ordinary key as it was', () => {
    expect(rowTarget('o1', 'ws1', 'a', 'b/r1').key).not.toBe(rowTarget('o1', 'ws1', 'a/b', 'r1').key);
    expect(rowTarget('o1', 'ws1', 'ops.log', 'r1').key).toBe('ws1/ops.log/r1');
  });

  it('refuses a key it did not build', () => {
    for (const key of ['', 'ws1', '/a/r1', 'ws1/', 'ws1//r1', 'ws1/a/', 'ws1/50%/r1']) expect(parseRowKey(key)).toBeNull();
  });
});

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];
const madeOrgs: string[] = [];

beforeAll(async () => {
  if (REQUIRE_POSTGRES && !PG_URL) throw new Error('Postgres conformance requires DATABASE_URL.');
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
  else console.warn('[conformance] DATABASE_URL not set — the Postgres half is skipped, sqlite still runs');
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) {
    for (const id of madeOrgs) {
      await storage.deleteContentLabelsByScope(`organism:${id}`).catch(() => 0);
      await storage.deleteWorkspaceRowsOf(id).catch(() => undefined);
      await storage.deleteOrganism(id).catch(() => false);
    }
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  }
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

/** One node of its own (the step runs once per node) with one organism and its workspace `ws1`. */
async function world(storage: Storage, spaces: Array<[name: string, namespace: string]>) {
  const nodeId = `rowmove-${randomUUID().slice(0, 8)}`;
  const org = randomUUID();
  const alice = `alice@${nodeId}`;
  madeOrgs.push(org);
  await storage.createOrganism({
    id: org, name: 'Org', description: '', type: 'project', interests: [], creatorGhii: alice, createdBy: alice, owners: [alice],
    admins: [], members: [], agentGaiis: [], boardId: '', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 3, appealsEnabled: false },
    memoryNamespace: `organism.${org}`, createdAt: T_ROW, updatedAt: T_ROW,
  } as OrganismRecord);
  await storage.createMembership({ id: randomUUID(), organismId: org, ghii: 'alice', role: 'creator', status: 'active', joinedAt: T_ROW } as never);
  const put = (key: string, value: unknown) => storage.setMemory({ key, ownerGaii: alice, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: T_ROW, updatedAt: T_ROW });
  await put(`organism.${org}.meta.workspaces`, { workspaces: [{ id: 'ws1', name: 'One', createdAt: T_ROW, createdBy: 'alice' }] });
  await put(`organism.${org}.w.ws1.meta.manifest`, { manifestVersion: '1', name: 'One', kind: 'project', objectTypes: spaces.map(([name, namespace]) => ({ name, namespace, backing: 'rows' })) });

  const config = { nodeId, classificationMode: 'all' as const };
  const scope = `organism:${org}`;
  const label = (key: string, id: string, updatedAt = T_SET): ContentLabelRow => ({
    id: randomUUID(), kind: 'row', scope, key, ownerGaii: null, label: id, source: 'human', locked: true, suggestion: null, justification: null,
    humanSaid: null, history: [{ at: updatedAt, by: alice, source: 'human', action: 'set', from: 'sisainen', to: id }], setBy: alice, updatedAt,
  });
  return {
    org, alice, config, scope, label,
    row: (namespace: string, rowId: string, createdAt = T_ROW) => storage.appendWorkspaceRows([{
      id: randomUUID(), organismId: org, wsId: 'ws1', namespace, rowId, k1: '', k2: '', k3: '', occurredAt: createdAt, createdAt, updatedAt: createdAt,
      createdBy: alice, updatedBy: alice, body: { m: rowId }, bytes: 10,
    } as WorkspaceRowRecord]),
    set: (key: string, id: string, at?: string) => storage.putContentLabel(label(key, id, at)),
    get: (key: string) => storage.getContentLabel({ kind: 'row', scope, key }),
    kept: async () => (await storage.listMemory(`system@${nodeId}`, { prefix: BEFORE_PREFIX })).length,
    at: async (key: string) => (await storage.getContentLabel({ kind: 'row', scope, key }))?.label,
    keys: async () => (await storage.listContentLabels({ scope, kind: 'row', limit: 500 })).map(r => r.key).sort(),
    incidents: async () => (await storage.listMemory(securityOwner(nodeId), { prefix: SECURITY_INCIDENT_PREFIX }))
      .map(r => r.value as { type: string; params?: { count: string } }).filter(i => i.type === ROW_ADDRESS_INCIDENT_TYPE),
  };
}

/** The same storage, whose `nth` call of `method` fails. */
function failingOnce(storage: Storage, method: 'putContentLabel' | 'setMemoryIfVersion', nth: number): Storage {
  let calls = 0;
  return new Proxy(storage, {
    get(t, p) {
      const v = Reflect.get(t, p, t) as unknown;
      if (typeof v !== 'function') return v;
      return (...a: unknown[]) => {
        if (p === method && ++calls === nth) throw new Error('connection lost');
        return (v as (...x: unknown[]) => unknown).apply(t, a);
      };
    },
  });
}

const STRICT = 'erittain-luottamuksellinen';
const MID = 'luottamuksellinen';
const OPEN = 'julkinen';

describe('the start step that moves the stored labels', () => {
  const each = (run: (storage: Storage) => Promise<void>) => async () => {
    for (const p of provs) {
      try { await run(p.storage); } catch (err) { throw new Error(`[${p.name}] ${(err as Error).message}`, { cause: err }); }
    }
  };

  it('carries a label to its row, keeps the old key until the second pass, and runs once', each(async storage => {
    const w = await world(storage, [['log', 'ops.log'], ['same', 'same']]);
    await w.row('ops.log', 'r1');
    await w.row('ops.log', 'r2');
    await w.set('ws1/log/r1', STRICT);
    await w.set('ws1/ops.log/r2', MID);      // set with the namespace: accepted before, never read
    await w.set('ws1/same/x', MID);          // name and namespace are one word: the address already
    await w.set('ws1/log/gone', MID);        // its row is in the bin, and may come back
    expect(await moveRowLabelsOnce(storage, w.config)).toMatchObject({ ran: true, moved: 2, unclear: 0 });
    expect(await w.at('ws1/ops.log/r1')).toBe(STRICT);
    expect(await w.at('ws1/ops.log/r2')).toBe(MID);
    expect(await w.at('ws1/ops.log/gone')).toBe(MID);
    expect(await w.at('ws1/log/r1')).toBe(STRICT);
    expect(await moveRowLabelsOnce(storage, w.config)).toEqual({ ran: false });
    expect(await w.incidents()).toEqual([]);

    // The previous version, still serving, changes one label under the old key; this one changes another at its address.
    await w.set('ws1/log/r1', MID, T_BETWEEN);
    await w.set('ws1/ops.log/gone', OPEN, T_LAST);
    expect(await settleRowLabelsOnce(storage, w.config)).toEqual({ ran: true, removed: 2 });
    expect(await w.at('ws1/ops.log/r1')).toBe(MID);
    expect(await w.at('ws1/ops.log/gone')).toBe(OPEN);
    expect(await w.keys()).toEqual(['ws1/ops.log/gone', 'ws1/ops.log/r1', 'ws1/ops.log/r2', 'ws1/same/x']);
    expect(await settleRowLabelsOnce(storage, w.config)).toEqual({ ran: false });
  }));

  it('leaves both rows labelled that shared one key', each(async storage => {
    const w = await world(storage, [['a', 'a'], ['a/b', 'a/b']]);
    await w.row('a', 'b/r1');
    await w.row('a/b', 'r1');
    await w.row('a/b', 'r2');
    await w.set('ws1/a/b/r1', STRICT);
    await w.set('ws1/a/b/r2', MID);          // only a/b holds a row r2
    await moveRowLabelsOnce(storage, w.config);
    await settleRowLabelsOnce(storage, w.config);
    expect(await w.at(rowTarget(w.org, 'ws1', 'a', 'b/r1').key)).toBe(STRICT);
    expect(await w.at(rowTarget(w.org, 'ws1', 'a/b', 'r1').key)).toBe(STRICT);
    expect(await w.at(rowTarget(w.org, 'ws1', 'a/b', 'r2').key)).toBe(MID);
    expect(await w.keys()).toEqual(['ws1/a%2Fb/r1', 'ws1/a%2Fb/r2', 'ws1/a/b/r1']);
  }));

  it('does not mix two spaces up when the name of one is the namespace of the other', each(async storage => {
    const w = await world(storage, [['first', 'second'], ['second', 'third']]);
    for (const ns of ['second', 'third']) for (const id of ['r1', 'r2']) await w.row(ns, id);
    await w.set('ws1/first/r1', STRICT);
    await w.set('ws1/second/r1', OPEN);
    await w.set('ws1/second/r2', MID);
    await moveRowLabelsOnce(storage, w.config);
    await settleRowLabelsOnce(storage, w.config);
    expect(await w.at('ws1/second/r1')).toBe(STRICT);   // the row of `first`
    expect(await w.at('ws1/third/r1')).toBe(OPEN);      // the row of `second`
    expect(await w.at('ws1/third/r2')).toBe(MID);
    expect(await w.keys()).toEqual(['ws1/second/r1', 'ws1/third/r1', 'ws1/third/r2']);
  }));

  it('brings back a label lost to a rename when one row fits, and opens one incident when several do', each(async storage => {
    const w = await world(storage, [['log', 'ops.log'], ['other', 'ops.other']]);
    await w.row('ops.log', 'only');
    await w.row('ops.log', 'both');
    await w.row('ops.other', 'both');
    await w.row('ops.log', 'younger', T_LATER);
    await w.set('ws1/Former / name/only', STRICT);
    await w.set('ws1/Former / name/both', STRICT);
    await w.set('ws1/Former / name/younger', STRICT);   // the row was made after the label: another row
    expect(await moveRowLabelsOnce(storage, w.config)).toMatchObject({ ran: true, moved: 1, unclear: 1 });
    await settleRowLabelsOnce(storage, w.config);
    expect(await w.at('ws1/ops.log/only')).toBe(STRICT);
    expect(await w.keys()).toEqual(['ws1/Former / name/both', 'ws1/Former / name/younger', 'ws1/ops.log/only']);
    expect((await w.incidents()).map(i => i.params?.count)).toEqual(['1']);
  }));

  it('of two labels for one row the stricter counts, also after the second pass', each(async storage => {
    const w = await world(storage, [['log', 'ops.log']]);
    await w.row('ops.log', 'r1');
    await w.row('ops.log', 'r2');
    await w.set('ws1/log/r1', STRICT);
    await w.set('ws1/ops.log/r1', MID, T_LATER);
    await w.set('ws1/log/r2', MID, T_LATER);
    await w.set('ws1/ops.log/r2', STRICT);
    await moveRowLabelsOnce(storage, w.config);
    expect([await w.at('ws1/ops.log/r1'), await w.at('ws1/ops.log/r2')]).toEqual([STRICT, STRICT]);
    await settleRowLabelsOnce(storage, w.config);
    expect([await w.at('ws1/ops.log/r1'), await w.at('ws1/ops.log/r2')]).toEqual([STRICT, STRICT]);
  }));

  it('a suggestion stored under the old key moves as a suggestion and leaves a newer label alone', each(async storage => {
    const w = await world(storage, [['log', 'ops.log']]);
    await w.row('ops.log', 'r1');
    await w.set('ws1/log/r1', OPEN);
    await moveRowLabelsOnce(storage, w.config);
    await w.set('ws1/ops.log/r1', STRICT, T_BETWEEN);
    const old = (await w.get('ws1/log/r1'))!;
    const suggestion = { label: MID, by: 'claude#alice', at: T_LAST, source: 'ai' as const, why: 'HUMAN_LABEL' };
    expect(await storage.putContentLabel({ ...old, updatedAt: T_LAST, suggestion }, { unchangedSince: old })).toBe(true);
    await settleRowLabelsOnce(storage, w.config);
    const now = await w.get('ws1/ops.log/r1');
    expect([now?.label, now?.suggestion?.label]).toEqual([STRICT, MID]);
    expect(await w.keys()).toEqual(['ws1/ops.log/r1']);
  }));

  it('the second pass waits for a first pass that stopped, and the first runs when its claim has lapsed', each(async storage => {
    const w = await world(storage, [['log', 'ops.log']]);
    await w.row('ops.log', 'r1');
    await w.set('ws1/log/r1', STRICT);
    await w.set('ws1/ops.log/r1', OPEN, T_LATER);
    // A process claims the step and ends.
    expect(await claimOnceOnlyStep(storage, `system@${w.config.nodeId}`, ROW_ADDRESS_STEP_KEY)).not.toBeNull();
    expect(await moveRowLabelsOnce(storage, w.config)).toEqual({ ran: false });
    expect(await settleRowLabelsOnce(storage, w.config)).toEqual({ ran: false });
    expect(await w.at('ws1/log/r1')).toBe(STRICT);
    const now = Date.now;
    Date.now = () => now() + ONCE_ONLY_LEASE_MS + 1000;
    try { expect((await moveRowLabelsOnce(storage, w.config)).ran).toBe(true); } finally { Date.now = now; }
    expect((await settleRowLabelsOnce(storage, w.config)).ran).toBe(true);
    expect(await w.at('ws1/ops.log/r1')).toBe(STRICT);
  }));

  it('a first pass that fails at any write and runs again gives what one whole pass gives', each(async storage => {
    // a and b have each other's name; c, d and e are a chain, where one name is the next one's namespace.
    const spaces: Array<[string, string]> = [['b', 'a'], ['a', 'b'], ['c', 'd'], ['d', 'e']];
    for (const nth of [1, 2, 3, 4]) {
      const w = await world(storage, spaces);
      for (const ns of ['a', 'b', 'd', 'e']) await w.row(ns, 'r1');
      await w.set('ws1/a/r1', OPEN);      // the row of namespace b
      await w.set('ws1/b/r1', STRICT);    // the row of namespace a
      await w.set('ws1/c/r1', OPEN);      // d
      await w.set('ws1/d/r1', STRICT);    // e
      await expect(moveRowLabelsOnce(failingOnce(storage, 'putContentLabel', nth), w.config)).rejects.toThrow('connection lost');
      expect(await w.kept()).toBe(1);
      expect((await moveRowLabelsOnce(storage, w.config)).ran).toBe(true);
      await settleRowLabelsOnce(storage, w.config);
      expect({ nth, a: await w.at('ws1/a/r1'), b: await w.at('ws1/b/r1'), d: await w.at('ws1/d/r1'), e: await w.at('ws1/e/r1') })
        .toEqual({ nth, a: STRICT, b: OPEN, d: OPEN, e: STRICT });
      expect(await w.keys()).toEqual(['ws1/a/r1', 'ws1/b/r1', 'ws1/d/r1', 'ws1/e/r1']);
      expect(await w.kept()).toBe(0);
    }
  }));

  it('exceptions that moved do not move again when the pass fails after them', each(async storage => {
    const w = await world(storage, [['first', 'second'], ['second', 'third']]);
    for (const ns of ['second', 'third']) await w.row(ns, 'r1');
    await w.set('ws1/first/r1', STRICT);
    const deps = { storage, config: w.config, now: () => T_SET };
    await addException(deps, {
      by: w.alice, byKind: 'human', scope: w.scope, target: { kind: 'row', key: 'ws1/first/r1' }, label: STRICT, action: 'leave', reason: 'Approved.', auto: false,
    });
    // The writes on a version are the exceptions' month and then the record of the finished pass.
    await expect(moveRowLabelsOnce(failingOnce(storage, 'setMemoryIfVersion', 2), w.config)).rejects.toThrow('connection lost');
    expect((await moveRowLabelsOnce(storage, w.config)).ran).toBe(true);
    const at = async (namespace: string) => (await activeExceptionsFor(deps, w.scope, [rowTarget(w.org, 'ws1', namespace, 'r1')])).size;
    expect([await at('second'), await at('third')]).toEqual([1, 0]);
  }));

  it("an exception made for a row follows the row, and one for a memory record stays", each(async storage => {
    const w = await world(storage, [['log', 'ops.log']]);
    await w.row('ops.log', 'r1');
    const deps = { storage, config: w.config, now: () => T_SET };
    const make = (target: { kind: 'row' | 'memory'; key: string }) => addException(deps, {
      by: w.alice, byKind: 'human', scope: w.scope, target, label: STRICT, action: 'leave', reason: 'Approved.', auto: false,
    });
    await make({ kind: 'row', key: 'ws1/log/r1' });
    await make({ kind: 'memory', key: `organism.${w.org}.w.ws1.notes.log/r1` });
    await moveRowLabelsOnce(storage, w.config);
    const now = rowTarget(w.org, 'ws1', 'ops.log', 'r1');
    expect((await activeExceptionsFor(deps, w.scope, [now])).size).toBe(1);
    expect((await activeExceptionsFor(deps, w.scope, [{ kind: 'memory', key: `organism.${w.org}.w.ws1.notes.log/r1` }])).size).toBe(1);
  }));
});

/**
 * @file test/unit/compliance-integrity-apps.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Security review portion 52 (F-2a071410e1): apps of one owner whose filenames give one
 *   slug keep their own compliance documents when an older shared document is divided, when two are
 *   written at one moment, when one app moves to another owner, and when the owner is erased.
 * @usage pnpm vitest run test/unit/compliance-integrity-apps.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 52, after the change proof).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { Storage } from '../../src/storage/interface.js';
import { TRANSFER_STEPS, type MoveCtx } from '../../src/services/app/transfer/internal/steps.js';
import { handAppsOnBeforeErasure } from '../../src/services/app/transfer/erasure-apps.js';
import { docKey, listDocs, readDoc, writeDoc } from '../../src/services/compliance-record/docs.js';
import { readDocOp, writeDocOp } from '../../src/services/compliance/docs-ops.js';
import { DAY_AGO, NODE, addApp, node, person, type TestNode } from './compliance-integrity-fixture.js';

const FIRST = 'a.b.html';
const SECOND = 'a-b.html';
const THIRD = 'a_b.html';
let n: TestNode;

const of = (app: string, ownerName = 'alice') => ({ kind: 'app' as const, ownerName, app });
const breach = (id: string) => ({ items: [{ id, title: id, discoveredAt: DAY_AGO, status: 'open' as const }] });
const store = (app: string, id: string, owner = 'alice', storage: Storage = n.storage) => writeDoc(storage, NODE, 'breaches', of(app, owner), breach(id), `${owner}@${NODE}`);
const ids = async (app: string, owner = 'alice') => (await readDoc(n.storage, NODE, 'breaches', of(app, owner))).items.map(i => i.id);
/** A document stored before the filename was kept with it: every app with the slug reads it. */
const older = () => n.storage.setMemory({
  key: docKey('breaches', of(FIRST))!, ownerGaii: `system@${NODE}`, value: breach('older'), visibility: 'private', tags: ['compliance', 'breaches'],
  ttlHours: null, version: 5, createdAt: DAY_AGO, updatedAt: DAY_AGO,
} as never);

async function move(filename: string, from: string, to: string): Promise<unknown> {
  await n.storage.deleteApp(`${from}@${NODE}`, filename);
  await addApp(n.storage, to, filename);
  return TRANSFER_STEPS.find(s => s.name === 'compliance documents')!.run({
    storage: n.storage, config: n.config, nodeId: NODE, filename, from: { ownerName: from, ownerGhii: `${from}@${NODE}` }, to: { ownerName: to, ownerGhii: `${to}@${NODE}` },
    fromRef: `${from}/${filename}`, toRef: `${to}/${filename}`, by: `${to}@${NODE}`, stableId: 'app_x', choices: {}, remaining: [],
  } as unknown as MoveCtx);
}

beforeEach(async () => { n = await node(); for (const f of [FIRST, SECOND]) await addApp(n.storage, 'alice', f); });

describe('a document stored before the filename was kept', () => {
  it('is still read by each of three apps after one of them writes', async () => {
    await addApp(n.storage, 'alice', THIRD);
    await older();
    expect([await ids(FIRST), await ids(SECOND), await ids(THIRD)]).toEqual([['older'], ['older'], ['older']]);
    await store(FIRST, 'new');
    expect([await ids(FIRST), await ids(SECOND), await ids(THIRD)]).toEqual([['new'], ['older'], ['older']]);
    await store(SECOND, 'second');
    expect([await ids(FIRST), await ids(SECOND), await ids(THIRD)]).toEqual([['new'], ['second'], ['older']]);
  });

  it.each([FIRST, SECOND])('takes the first write of %s on the version it read', async (app) => {
    await older();
    const at = { scope: 'app', app };
    const read = await readDocOp(n.deps, person('alice'), 'breaches', at);
    expect(await writeDocOp(n.deps, person('alice'), 'breaches', at, { ...breach('new'), record_version: read.record_version })).toMatchObject({ stored: true });
    expect([await ids(app), await ids(app === FIRST ? SECOND : FIRST)]).toEqual([['new'], ['older']]);
  });

  it.each([[FIRST, SECOND], [SECOND, FIRST]])('written by %s while %s divides it: each reads back what it stored', async (inner, outer) => {
    await older();
    // The inner write runs while the outer one looks up which apps share the slug.
    let done = false;
    const storage = new Proxy(n.storage, { get(t, p) {
      const v = Reflect.get(t, p, t) as unknown;
      if (p !== 'listApps') return typeof v === 'function' ? (v as (...x: unknown[]) => unknown).bind(t) : v;
      return async (o: never) => {
        if (!done) { done = true; await store(inner, 'of-inner'); }
        return t.listApps(o);
      };
    } }) as Storage;
    expect((await store(outer, 'of-outer', 'alice', storage)).items.map(i => i.id)).toEqual(['of-outer']);
    expect([await ids(inner), await ids(outer)]).toEqual([['of-inner'], ['of-outer']]);
  });

  it('goes along with the app that moves and stays with the one that does not', async () => {
    await older();
    expect(await move(FIRST, 'alice', 'bob')).toBe(1);
    expect([await ids(FIRST, 'bob'), await ids(SECOND)]).toEqual([['older'], ['older']]);
  });
});

describe('an app that moves to another owner', () => {
  beforeEach(async () => { await store(FIRST, 'of-first'); await store(SECOND, 'of-second'); });

  it.each([[FIRST, 'of-first', SECOND, 'of-second'], [SECOND, 'of-second', FIRST, 'of-first']])('%s brings its own documents, marked for review, and the app that stays keeps its own', async (moved, its, stays, theirs) => {
    expect(await move(moved, 'alice', 'bob')).toBe(1);
    const got = await readDocOp(n.deps, person('bob'), 'breaches', { scope: 'app', app: moved });
    expect((got.items as Array<{ id: string }>).map(i => i.id)).toEqual([its]);
    expect(await ids(stays)).toEqual([theirs]);
    expect(await listDocs(n.storage, NODE, 'breaches')).toHaveLength(2);
    expect((await n.storage.getMemory(`system@${NODE}`, docKey('breaches', of(moved, 'bob'))!))!.value).toMatchObject({ ownerChanged: { from: 'alice' } });
  });

  it('leaves the documents of the new owner\'s app with the same slug, and gets a key of its own', async () => {
    await addApp(n.storage, 'bob', SECOND);
    await store(SECOND, 'of-bob', 'bob');
    await move(FIRST, 'alice', 'bob');
    expect([await ids(SECOND, 'bob'), await ids(FIRST, 'bob'), await ids(SECOND)]).toEqual([['of-bob'], ['of-first'], ['of-second']]);
    expect(await listDocs(n.storage, NODE, 'breaches')).toHaveLength(3);
  });
});

describe('the records a law asks to keep, of apps whose owner is erased', () => {
  it('are each app\'s own', async () => {
    await store(FIRST, 'of-first');
    await store(SECOND, 'of-second');
    await handAppsOnBeforeErasure({ storage: n.storage, config: { ...n.config, appLegalRecords: 'keep' } as never }, {
      name: 'alice', ghii: `alice@${NODE}`, pseudonym: 'erased-1', by: `alice@${NODE}`, choices: { [FIRST]: 'delete', [SECOND]: 'delete' },
    });
    const held: string[] = [];
    for (const r of await n.storage.listMemoryKeysByPrefix('legalhold.')) {
      const v = (await n.storage.getMemory(r.ownerGaii, r.key))!.value as { app: string; source: { key: string }; value: { items?: Array<{ id: string }> } };
      for (const i of v.value.items ?? []) held.push(`${v.app} ${i.id}`);
      // Where the record was says whose it was too.
      expect(v.source.key).not.toContain('alice');
      expect(v.source.key).toContain('.app.erased-1.');
    }
    expect(held.sort()).toEqual(['erased-1/a-b.html of-second', 'erased-1/a.b.html of-first']);
  });
});

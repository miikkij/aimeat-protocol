/**
 * @file test/unit/app-errors-foreign-values.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app's error record is in its owner's own memory, so the owner can write it in a shape
 *   the node never writes. One such record stops nothing of the others: the daily run still takes every
 *   account's old errors out, the operator's list answers, and the app's next report is counted. A record
 *   the node wrote reads back unchanged.
 *
 *   FAIL FIRST, 2026-12-30: red on the code before the fix (security review portion 98, V2-7).
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-errors-foreign-values.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { appErrorsKey, cleanReport, readAppErrors, recordAppError } from '../../src/services/app/error-reports.js';
import { reviewAppErrors, sweepOldAppErrors } from '../../src/services/app/error-review.js';
import { nodeAppErrorsOverview, ownerAppErrorsOverview } from '../../src/services/app/error-overview.js';
import { cpuNow } from '../helpers/cpu-time.js';

const NODE = 'test-node';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const config = { nodeId: NODE, baseUrl: 'https://node.example' } as AimeatConfig;
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

let raw: SqliteStorage;
let s: Storage;
const put = (ownerGaii: string, app: string, value: unknown) => s.setMemory({
  key: appErrorsKey(app), ownerGaii, value, visibility: 'owner', tags: [], ttlHours: null, version: 1, createdAt: daysAgo(40), updatedAt: daysAgo(1),
} as unknown as MemoryRecord);
const stored = async (ownerGaii: string, app: string) => (await s.getMemory(ownerGaii, appErrorsKey(app)))?.value;
const item = (message: string, last: string, more: object = {}) => ({
  kind: 'error', message, source: 'https://shop.example/app.js', line: 1, col: 2, stack: 'at f', sig: `sig-${message}`,
  count: 2, first_seen: last, last_seen: last, versions: { 1: 2 }, ...more,
});
const record = (app: string, items: unknown, more: object = {}) => ({ v: 1, app, total: 2, items, notified_at: null, ...more });

/** Shapes the node never writes. */
const SHAPES: Array<[string, unknown]> = [
  ['an item that is null', record('b.html', [null])],
  ['items that are a number and a text', record('b.html', [5, 'x', []])],
  ['a last_seen that is an object', record('b.html', [item('x', { a: 1 } as never)])],
  ['a last_seen that has no text form', record('b.html', [item('x', { toString: null, valueOf: null } as never)])],
  ['a count that has no number form', record('b.html', [item('x', daysAgo(50), { count: { valueOf: null, toString: null } })])],
  ['a count, versions and browsers of a wrong type', record('b.html', [item('x', daysAgo(1), { count: { a: 1 }, versions: 5, browsers: 'Chrome', who: 7, failed_loads: 9, offline: 'yes' })])],
  ['a fresh count that has no number form', record('b.html', [item('x', daysAgo(1), { count: { valueOf: null, toString: null } })])],
  ['a total of a wrong type', record('b.html', [item('x', daysAgo(1))], { total: { a: 1 }, notified_at: { a: 1 }, reviewed_at: 5 })],
  ['a list for the record', [1, 2]],
];

beforeEach(async () => {
  raw = new SqliteStorage(':memory:');
  s = raw as unknown as Storage;
  for (const name of ['alice', 'bob']) {
    await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: daysAgo(90) } as never);
    await s.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0, ownerName: name, createdAt: daysAgo(90), updatedAt: daysAgo(90), totpEnabled: false } as never);
  }
});
afterEach(() => { raw.close(); });

describe.each(SHAPES)('beside a record with %s', (_name, value) => {
  beforeEach(async () => {
    await put(BOB, 'b.html', value);
    await put(ALICE, 'a.html', record('a.html', [item('old', daysAgo(45)), item('new', daysAgo(1))], { total: 4 }));
  });

  it('the daily run takes the other account\'s old error out', async () => {
    expect((await sweepOldAppErrors(s)).apps).toBeGreaterThanOrEqual(1);
    expect(await stored(ALICE, 'a.html')).toEqual(record('a.html', [expect.objectContaining({ message: 'new' })]));
  });

  it('the operator\'s list and the owner\'s own read answer', async () => {
    expect((await nodeAppErrorsOverview(s, config)).apps.map((a) => a.app)).toContain('a.html');
    const own = await readAppErrors(s, BOB, 'b.html');
    expect(typeof own.total).toBe('number');
    expect((await ownerAppErrorsOverview(s, config, BOB)).apps.length).toBeLessThanOrEqual(1);
    await reviewAppErrors(s, config, { owner: 'bob', app: 'b.html' });
  });

  it('the app\'s next report is counted', async () => {
    const report = cleanReport({ k: 'error', m: 'Broken button', s: 'https://shop.example/app.js', l: 3 })!;
    expect((await recordAppError({ storage: s, config }, { ownerGhii: BOB, filename: 'b.html', version: 2, report, context: { browser: 'Chrome 131', who: 'signed_in', failed: [], offline: true } })).isNew).toBe(true);
    await recordAppError({ storage: s, config }, { ownerGhii: BOB, filename: 'b.html', version: 2, report });
    const found = (await readAppErrors(s, BOB, 'b.html')).items.find((i) => i.message === 'Broken button');
    expect(found).toMatchObject({ count: 2, versions: { 2: 2 }, browsers: { 'Chrome 131': 1 }, offline: 1 });
  });
});

describe('use kept', () => {
  it('a record the node wrote reads back unchanged, in every script', async () => {
    const full = item('我能吞下玻璃而不傷身體 أنا قادر 👩‍👩‍👧‍👦 𠜎', daysAgo(2), {
      sig: 'abc', count: 7, versions: { 1: 3, 2: 4 }, browsers: { 'Chrome 131 · Windows · desktop': 6, 'bot: googlebot': 1 }, who: { signed_in: 7 },
      failed_loads: [{ url: 'https://node.example/lib/x.js', status: 404 }, { url: 'https://node.example/lib/y.js', status: null }], offline: 1, line: null, col: null, later_field: { a: [1] },
    });
    const v = record('a.html', [full], { total: 9, notified_at: daysAgo(2), reviewed_at: daysAgo(3) });
    await put(ALICE, 'a.html', v);
    expect(await readAppErrors(s, ALICE, 'a.html')).toEqual(v);
  });

  it('a record from before browsers, who and total were counted keeps its errors', async () => {
    const old = item('Old shape', daysAgo(3));
    await put(ALICE, 'a.html', { v: 1, app: 'a.html', items: [old] });
    expect((await readAppErrors(s, ALICE, 'a.html')).items).toEqual([old]);
    expect((await ownerAppErrorsOverview(s, config, ALICE)).apps[0]).toMatchObject({ total: 2, distinct: 1 });
  });

  it('an error whose time cannot be read stays: that is no proof of its age', async () => {
    await put(ALICE, 'a.html', record('a.html', [item('undated', 'some day'), item('old', daysAgo(45))], { total: 4 }));
    await sweepOldAppErrors(s);
    expect((await readAppErrors(s, ALICE, 'a.html')).items.map((i) => i.message)).toEqual(['undated']);
  });

  it('a record of 10 000 old errors is tidied in well under a second', async () => {
    await put(ALICE, 'a.html', record('a.html', Array.from({ length: 10_000 }, (_, n) => ({ message: `${n}`, sig: `${n}`, last_seen: daysAgo(45) })), { total: 0 }));
    const start = cpuNow();
    await sweepOldAppErrors(s);
    expect(cpuNow() - start).toBeLessThan(700);
    expect((await readAppErrors(s, ALICE, 'a.html')).items).toEqual([]);
  });
});

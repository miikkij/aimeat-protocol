/**
 * @file test/unit/living-pulse-every-account.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The scheduled pulse of living documents reaches every account (services/living/pulse.ts
 *   scanAllDue, services/living/internal/living-config.ts):
 *   - a config whose fields hold another type than the pulse reads is read without them, and the
 *     documents of the accounts after it are pulsed;
 *   - an account with more due documents than one run takes does not keep another account's waiting.
 *   Use kept: the schedule, cadence and activity triggers, both guards, pause and retirement, a cadence in
 *   minutes, and an account with more documents than one run takes gets the rest on the next run.
 *
 *   Real SQLite store. The documents have no sections, so no model is asked.
 * @usage cd aimeat && AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/living-pulse-every-account.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AimeatConfig } from '../../src/config.js';
import type { MemoryRecord } from '../../src/storage/interface.js';
import { scanAllDue } from '../../src/services/living/pulse.js';

const NODE = 'test-node';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const config = { classificationMode: 'off', nodeId: NODE, memoryMaxKeysPerAgent: 5000, memoryMaxValueSizeKb: 1024, memoryQuotaMb: 100 } as AimeatConfig;
const keyOf = (org: string, doc = 'd1') => `organism.${org}.w.ws1.living.${doc}.latest`;
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
/** What a text never is: an object that cannot be made into one. */
const NO_TEXT = { toString: 1, valueOf: 1 };

type Doc = Record<string, unknown>;
const doc = (charter: unknown = { scope: 'x' }, status: unknown = {}, over: Doc = {}): Doc =>
  ({ type: 'living-config', title: 'Doc', charter, template: [], status, ...over });

let storage: SqliteStorage;
beforeEach(async () => {
  storage = new SqliteStorage(':memory:');
  for (const name of ['alice', 'bob']) await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: hoursAgo(0) } as never);
});
afterEach(() => { storage.close(); });

const put = (ownerGaii: string, key: string, value: unknown, updatedAt = hoursAgo(0)) => storage.setMemory({
  key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: updatedAt, updatedAt,
} as MemoryRecord);
const statusOf = async (owner: string, key: string) => ((await storage.getMemory(owner, key))!.value as { status?: { last_pulse?: string; pulses?: number } }).status;
const pulsed = async (owner: string, key: string) => !!(await statusOf(owner, key))?.pulses;

describe('a config that does not fit', () => {
  it.each<[string, Doc]>([
    ['a trigger that is null', doc({ triggers: [null] })],
    ['triggers that are numbers and lists', doc({ triggers: [5, [], 'schedule'] })],
    ['a guard that is null', doc({ guards: [null] })],
    ['a cadence that is no text', doc({ cadence: NO_TEXT })],
    ['cadence minutes that are no number', doc({ cadence_minutes: NO_TEXT })],
    ['an activity count that is no number', doc({ triggers: [{ kind: 'activity', changed_gte: NO_TEXT, since_last_pulse_h_gte: NO_TEXT }] })],
    ['a last pulse that is no time', doc({}, { last_pulse: NO_TEXT })],
    ['a charter and a status that are texts', doc('x', 'y')],
    ['a title, a template and counters that are objects', doc({ stop: [null, 5] }, { pulses: NO_TEXT, version: NO_TEXT, cost: NO_TEXT }, { title: NO_TEXT, template: [null, { slot: NO_TEXT }] })],
  ])('%s does not stop the documents of the next account', async (_name, bad) => {
    await put(BOB, keyOf('org1'), bad);
    await put(ALICE, keyOf('org9'), doc());
    await scanAllDue(storage, config);
    expect(await pulsed(ALICE, keyOf('org9'))).toBe(true);
  });

  it('keeps the value as it was stored beside the status the pulse writes', async () => {
    const stored = doc({ scope: '我能吞下玻璃而不傷身體', triggers: [null, { kind: 'schedule' }], extra: { of: 'a later version' } });
    await put(ALICE, keyOf('org9'), stored);
    await scanAllDue(storage, config);
    const now = (await storage.getMemory(ALICE, keyOf('org9')))!.value as Doc;
    expect({ ...now, status: {} }).toEqual(stored);
    expect(await pulsed(ALICE, keyOf('org9'))).toBe(true);
  });

  it('still counts the guard beside one that is null', async () => {
    await put(ALICE, keyOf('org9'), doc({ cadence: 'hourly', guards: [null, { cadence_floor_h: 5 }] }, { last_pulse: hoursAgo(2) }));
    await scanAllDue(storage, config);
    expect(await pulsed(ALICE, keyOf('org9'))).toBe(false);
  });
});

describe('the places of one run', () => {
  it('go round the accounts, however many due documents one account has', async () => {
    for (let i = 0; i < 40; i++) await put(BOB, keyOf('org1', `d${i}`), doc({ cadence_minutes: 0.0001 }));
    await put(ALICE, keyOf('org9'), doc());
    await scanAllDue(storage, config);
    expect(await pulsed(ALICE, keyOf('org9'))).toBe(true);
  });

  it('give an account its other documents on the next run', async () => {
    for (let i = 0; i < 30; i++) await put(BOB, keyOf('org1', `d${i}`), doc({ cadence_minutes: 0.0001 }));
    const count = async () => (await Promise.all(Array.from({ length: 30 }, (_, i) => pulsed(BOB, keyOf('org1', `d${i}`))))).filter(Boolean).length;
    await scanAllDue(storage, config);
    expect(await count()).toBe(25);
    await scanAllDue(storage, config);
    expect(await count()).toBe(30);
  });
});

describe('when a document is due', () => {
  const run = async (d: Doc) => {
    await put(ALICE, keyOf('org9'), d);
    await scanAllDue(storage, config);
    return pulsed(ALICE, keyOf('org9'));
  };
  it.each<[string, Doc, boolean]>([
    ['never pulsed', doc(), true],
    ['daily, two hours after the last pulse', doc({}, { last_pulse: hoursAgo(2) }), false],
    ['hourly, two hours after', doc({ cadence: 'hourly' }, { last_pulse: hoursAgo(2) }), true],
    ['every 90 minutes, two hours after', doc({ cadence_minutes: 90 }, { last_pulse: hoursAgo(2) }), true],
    ['every 90 minutes written as text, one hour after', doc({ cadence_minutes: '90' }, { last_pulse: hoursAgo(1) }), false],
    ['a schedule trigger, two days after', doc({ triggers: [{ kind: 'schedule' }] }, { last_pulse: hoursAgo(48) }), true],
    ['paused', doc({}, { paused: true }), false],
    ['retired', doc({}, { health: 'retired' }), false],
    ['no activity in the workspace for the guard', doc({ guards: [{ no_workspace_activity_for_h: 1 }] }), false],
  ])('%s: %s', async (_name, d, due) => { expect(await run(d)).toBe(due); });

  it.each([[2, false], [3, true]])('an activity trigger of 3 changes with %i changed records: %s', async (changed, due) => {
    for (let i = 0; i < changed; i++) await put(BOB, `organism.org9.w.ws1.notes.n${i}.latest`, { t: i });
    expect(await run(doc({ triggers: [{ kind: 'activity', changed_gte: 3 }] }, { last_pulse: hoursAgo(2) }))).toBe(due);
  });
});

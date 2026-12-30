/**
 * @file test/unit/value-measures-readable-rows.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An organism's measure counts the rows its reader may read (services/reports/measures.ts,
 *   internal/measured-rows.ts, security review portion 98). The storage aggregate counts every row of a
 *   space, so a largest value, and a count under a condition, told a reader what a labelled row holds. The
 *   measure now leaves such a row out and says that rows were left out, without a number of them.
 *
 *   Real SQLite store, policy, labels and content reader; only the register's answer is set by the test.
 * @usage cd aimeat && AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/value-measures-readable-rows.test.ts
 * @version-history
 *   2026-12-30 — Initial (security review portion 98).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AimeatConfig } from '../../src/config.js';
import type { ContentLabelRow, MemoryRecord, OrganismRecord } from '../../src/storage/interface.js';
import type { WorkspaceRowRecord } from '../../src/storage/types/workspace-rows.js';
import { MEASURE_PREFIX, readMeasures, type MeasureResult } from '../../src/services/reports/measures.js';
import { runReportSubscriptions, LEFT_OUT_WORDS, SUBSCRIPTION_PREFIX } from '../../src/services/reports/subscriptions.js';
import { readerFor, readerForAgent } from '../../src/services/classification/reader.js';
import { rowTarget } from '../../src/services/classification/row-address.js';
import { NODE_POLICY_KEY } from '../../src/services/classification/policy.js';
import { DEFAULT_LABELS } from '../../src/services/classification/defaults.js';
import { resetClassificationAudit } from '../../src/services/classification/audit.js';
import { setRegulatedSource, type RegulatedFact } from '../../src/services/classification/regulated-gate.js';
import { NOTIF_PREFIX } from '../../src/services/notify.js';
import { HIDDEN_LABEL } from './classification-fixtures.js';

const N = 'test-node';
const ORG = 'o1';
const WS = 'staff';
const AT = '2026-12-01T00:00:00.000Z';
const config = { nodeId: N, classificationMode: 'all' } as AimeatConfig;
const window = { from: '2026-12-01', to: '2026-12-31' };
const id = (name: string) => `${name}@${N}`;
let storage: SqliteStorage;
const deps = () => ({ storage, config });
const person = (name: string) => readerFor(deps(), { sub: name, owner: name, roles: ['owner'] });
const agent = (name: string) => readerForAgent(deps(), `bot#${id(name)}`, ['organism:read']);

const put = (ownerGaii: string, key: string, value: unknown) => storage.setMemory({ key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT } as MemoryRecord);
const measure = (who: string, name: string, value: Record<string, unknown>) => put(id(who), `${MEASURE_PREFIX}${ORG}.${name}`, { name, wsId: WS, space: 'pay', ...value });
const row = (rowId: string, day: string, body: Record<string, unknown>, k1 = ''): WorkspaceRowRecord => ({
  id: `i-${rowId}`, organismId: ORG, wsId: WS, namespace: 'pay', rowId, k1, k2: '', k3: '', occurredAt: `${day}T10:00:00.000Z`, createdAt: AT, updatedAt: AT, createdBy: id('alice'), body, bytes: 40,
});
const label = (rowId: string, name: string) => storage.putContentLabel({
  ...rowTarget(ORG, WS, 'pay', rowId), ownerGaii: null, label: name, source: 'human', setBy: id('alice'), justification: null, humanSaid: null, locked: false, suggestion: null, updatedAt: AT, history: [],
} as unknown as ContentLabelRow);
const of = (list: MeasureResult[], name: string) => list.find(m => m.id === name)!;

beforeEach(async () => {
  storage = new SqliteStorage(':memory:');
  resetClassificationAudit();
  for (const name of ['alice', 'bob', 'carol']) await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: AT });
  await storage.createOrganism({
    id: ORG, name: 'Choir', description: 'x', type: 'project', interests: [], creatorGhii: 'alice', createdBy: 'alice', owners: ['alice', 'bob'], admins: [],
    members: ['alice', 'bob', 'carol'], agentGaiis: [], boardId: 'b', joinPolicy: 'open', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${ORG}`, createdAt: AT, updatedAt: AT,
  } as OrganismRecord);
  for (const [ghii, role] of [['alice', 'creator'], ['bob', 'admin'], ['carol', 'member']] as const) {
    await storage.createMembership({ id: `m-${ghii}`, organismId: ORG, ghii, role, status: 'active', joinedAt: AT });
  }
  await put(id('alice'), `organism.${ORG}.w.${WS}.meta.manifest`, { name: 'Staff', objectTypes: [{ name: 'pay', namespace: 'pay', backing: 'rows', indexOn: ['team'] }] });
  // The node hides its highest label from AI, and has a label that only alice may read.
  await put(`system@${N}`, NODE_POLICY_KEY, {
    policy: { labels: [
      ...DEFAULT_LABELS.map(l => ({ ...l, ...(l.id === HIDDEN_LABEL ? { aiVisibility: 'hidden' } : {}) })),
      { id: 'johto', rank: 40, name: { en: 'Management only' }, audience: { people: ['alice'] } },
    ] }, history: [], proposal: null,
  });
  await storage.appendWorkspaceRows([
    row('r1', '2026-12-01', { who: 'Dave', team: 'a', pay: 3000 }, '10'),
    row('r2', '2026-12-06', { who: 'Erin', team: 'a', pay: 3400.5 }, '20'),
    row('r3', '2026-12-07', { who: 'Carol', team: 'b', pay: 3200 }, 'x'),
    row('r4', '2026-12-20', { who: 'Mallory', team: 'b', pay: 9000, note: 'typed' }, '-4.5'),
  ]);
});
afterEach(() => { setRegulatedSource(null); storage.close(); resetClassificationAudit(); vi.restoreAllMocks(); });

describe('a row the reader may not read is not in the number', () => {
  it('a colleague outside the label\'s audience does not learn the row\'s value, and is told rows were left out', async () => {
    await label('r4', 'johto');
    await measure('bob', 'top', { op: 'max', field: 'pay' });
    await measure('bob', 'who', { op: 'count', where: [{ field: 'who', value: 'Mallory' }] });
    const seen = await readMeasures(deps(), id('bob'), ORG, window, [person('bob')]);
    expect(of(seen, 'top')).toMatchObject({ value: 3400.5, rows: 3, left_out: true });
    expect(of(seen, 'who')).toMatchObject({ value: 0, rows: 0, left_out: true });
    // The person the label admits counts all of it.
    await measure('alice', 'top', { op: 'max', field: 'pay' });
    const all = await readMeasures(deps(), id('alice'), ORG, window, [person('alice')]);
    expect(of(all, 'top')).toMatchObject({ value: 9000, rows: 4 });
    expect(of(all, 'top').left_out).toBeUndefined();
  });

  it('left_out says the same whether or not the condition matches the row, and in every window', async () => {
    await label('r4', 'johto');
    await measure('bob', 'dave', { op: 'count', where: [{ field: 'who', value: 'Dave' }] });
    await measure('bob', 'mallory', { op: 'count', where: [{ field: 'who', value: 'Mallory' }] });
    for (const w of [window, { from: '2026-12-01', to: '2026-12-02' }]) {
      const seen = await readMeasures(deps(), id('bob'), ORG, w, [person('bob')]);
      expect(seen.map(m => m.left_out)).toEqual([true, true]);
    }
  });

  it('an agent does not get a number of a row hidden from AI, and its owner does', async () => {
    await label('r4', HIDDEN_LABEL);
    await measure('alice', 'top', { op: 'max', field: 'pay', per: 'month' });
    expect(of(await readMeasures(deps(), id('alice'), ORG, window, [agent('alice')]), 'top'))
      .toMatchObject({ value: 3400.5, rows: 3, left_out: true, series: [{ period: '2026-12', value: 3400.5, rows: 3 }] });
    expect(of(await readMeasures(deps(), id('alice'), ORG, window, [person('alice')]), 'top')).toMatchObject({ value: 9000, rows: 4 });
  });

  it('a label whose row is deleted leaves nothing out', async () => {
    await label('r4', 'johto');
    await storage.deleteWorkspaceRow(ORG, WS, 'pay', 'r4');
    await measure('bob', 'n', { op: 'count' });
    const seen = of(await readMeasures(deps(), id('bob'), ORG, window, [person('bob')]), 'n');
    expect(seen).toMatchObject({ value: 3, rows: 3 });
    expect(seen.left_out).toBeUndefined();
  });
});

describe('a space in a regulated data domain', () => {
  const regulated = (mode: RegulatedFact['mode']) => setRegulatedSource(async (_d, targets) => targets.map(t => (t?.scope === `organism:${ORG}`
    ? { domains: ['health'], mode, registers: ['r1'], container: `workspace\u0000organism:${ORG}\u0000${WS}` } : null)));

  it('protect: a count on a name does not confirm the name to an agent; the numbers stay', async () => {
    regulated('protect');
    await storage.appendWorkspaceRows([row('r5', '2026-12-21', { name: 'Mallory Example', pay: 1 })]);
    await measure('alice', 'who', { op: 'count', where: [{ field: 'name', value: 'Mallory Example' }] });
    await measure('alice', 'sum', { op: 'sum', field: 'pay' });
    const seen = await readMeasures(deps(), id('alice'), ORG, window, [agent('alice')]);
    expect(of(seen, 'who')).toMatchObject({ value: 0, rows: 0 });
    expect(of(seen, 'sum')).toMatchObject({ value: 18601.5, rows: 5 });
    expect(of(await readMeasures(deps(), id('alice'), ORG, window, [person('alice')]), 'who')).toMatchObject({ value: 1 });
  });

  it('block: an agent gets no number out of it, and the person does', async () => {
    regulated('block');
    await measure('alice', 'sum', { op: 'sum', field: 'pay' });
    expect(of(await readMeasures(deps(), id('alice'), ORG, window, [agent('alice')]), 'sum')).toMatchObject({ value: null, rows: 0, left_out: true });
    expect(of(await readMeasures(deps(), id('alice'), ORG, window, [person('alice')]), 'sum')).toMatchObject({ value: 18600.5, rows: 4 });
  });
});

describe('a report sent to others', () => {
  const now = new Date('2026-12-28T08:00:00.000Z');
  const send = (recipients: string) => put(id('alice'), `${SUBSCRIPTION_PREFIX}week`, { name: 'Pay', scope: 'workspace', orgId: ORG, wsId: WS, recipients, cadence: 'monthly', monthDay: 28, contents: ['measures'] });
  const notice = async (who: string) => (await storage.listMemory(id(who), { prefix: NOTIF_PREFIX })).map(r => (r.value as { body: string }).body);

  it('has one number for everybody, of the rows each of them may read, and says so in their language', async () => {
    await storage.createGHII({ ghii: id('bob'), username: 'bob', ownerName: 'bob', nodeId: N, displayName: 'bob', locale: 'fi', verificationLevel: 0, totpEnabled: false, createdAt: AT, updatedAt: AT });
    await label('r4', 'johto');
    await measure('alice', 'top', { op: 'max', field: 'pay' });
    await send('owners');
    expect(await runReportSubscriptions(storage, config, now)).toBe(1);
    const [toAlice] = await notice('alice');
    const [toBob] = await notice('bob');
    expect(toAlice).toContain('top: 3400.5');
    expect(toAlice).toContain(LEFT_OUT_WORDS.en);
    expect(toBob).toContain('top: 3400.5');
    expect(toBob).toContain(LEFT_OUT_WORDS.fi);
    expect(`${toAlice}${toBob}`).not.toContain('9000');
  });

  it('kept: a report to oneself counts all its writer may read, with the words it had', async () => {
    await label('r4', 'johto');
    await measure('alice', 'top', { op: 'max', field: 'pay' });
    await send('me');
    await runReportSubscriptions(storage, config, now);
    const [mine] = await notice('alice');
    expect(mine).toContain('top: 9000');
    expect(mine).not.toContain(LEFT_OUT_WORDS.en);
  });
});

describe('use kept', () => {
  const OPS = [
    ['count', { op: 'count' }], ['sum', { op: 'sum', field: 'pay' }], ['avg', { op: 'avg', field: 'pay' }], ['min', { op: 'min', field: 'pay' }],
    ['max', { op: 'max', field: 'pay' }], ['median', { op: 'median', field: 'pay' }], ['column', { op: 'sum', field: 'k1' }],
    ['cond', { op: 'count', where: [{ field: 'team', value: 'b' }] }], ['none', { op: 'avg', field: 'missing' }],
  ] as const;

  it('a space with no labelled row is counted by the storage aggregate, with no row read', async () => {
    for (const [name, m] of OPS) await measure('bob', name, m);
    const list = vi.spyOn(storage, 'listWorkspaceRows');
    const aggregate = vi.spyOn(storage, 'aggregateWorkspaceRows');
    const seen = await readMeasures(deps(), id('bob'), ORG, window, [person('bob')]);
    expect(list).not.toHaveBeenCalled();
    expect(aggregate).toHaveBeenCalledTimes(OPS.length);
    expect(of(seen, 'sum')).toMatchObject({ value: 18600.5, rows: 4 });
    expect(seen.every(m => m.left_out === undefined && m.problem === undefined)).toBe(true);
  });

  it.each(['day', 'week', 'month'])('the count over readable rows gives what the storage aggregate gives over the same rows, per %s', async (per) => {
    for (const [name, m] of OPS) await measure('bob', name, { ...m, per });
    // A row of another person's audience beside the four, so the rows are counted one by one.
    await storage.appendWorkspaceRows([row('secret', '2026-12-08', { pay: 1, team: 'b' }, '7')]);
    await label('secret', 'johto');
    const strip = (list: MeasureResult[]) => list.map(({ left_out: _l, ...rest }) => rest);
    const counted = await readMeasures(deps(), id('bob'), ORG, window, [person('bob')]);
    expect(counted.every(m => m.left_out)).toBe(true);
    await storage.deleteWorkspaceRow(ORG, WS, 'pay', 'secret');
    const aggregated = await readMeasures(deps(), id('bob'), ORG, window, [person('bob')]);
    expect(aggregated.every(m => m.left_out === undefined)).toBe(true);
    expect(strip(counted)).toEqual(strip(aggregated));
    expect(counted).toHaveLength(OPS.length);
  });
});

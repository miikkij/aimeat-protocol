/**
 * @file test/unit/matters-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Shared matters and an account erasure: what the erasure leaves behind when it meets a
 *   matter whose other person was erased before, a draft, an approval, a sent draft or a new
 *   invitation. On SQLite and, when DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/matters-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial: the change-prover's five findings, and what the repair must keep.
 */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, settledOrWaiting, NODE, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { startMatter, addPoints, propose, agree, sendWork } from '../../src/services/matters/internal/actions.js';
import { listMatters, readMatter } from '../../src/services/matters/view.js';

requirePostgresWhenAsked('matters-erasure');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const configOf = (): AimeatConfig => ({ ...loadConfig().config, nodeId: NODE });
const inPerson = (s: TestStorage, name: string) => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, NODE, s);
const recordKey = (a: unknown[]) => String((a[0] as { key?: string })?.key ?? '');
const WORK = { text: 'The report', rests_on: 'I read it' };
const HERS = 'ALICE-PRIVATE-WORDS';

beforeAll(async () => { const k = await generateKeyPair(); await initNodeKeys(k.publicKey, k.privateKey); });

describe.each(names)('shared matters and erasure: %s', which => {
  beforeEach(() => setThisNodeId(NODE));

  // The control beside it: the same matters, where only bob's earlier erasure differs.
  it.each([['is still there', false], ['was erased before', true]])('an account is erased whole when the other person of a matter it started %s', async (_what, bobGone) => {
    const s = storageOf(which);
    const deps = { storage: s, config: configOf() };
    const p = await people(s);
    const other = await people(s);
    await startMatter(deps, inPerson(s, p.alice), { with: p.bob, title: 'Week', goal: 'Pick one' });
    // Matters a third person started, with alice's words in each. The ids are random, and so is their order.
    for (let i = 0; i < 5; i++) {
      const m = await startMatter(deps, inPerson(s, other.bob), { with: p.alice, title: 'Trip', goal: 'Plan it' });
      await addPoints(deps, inPerson(s, p.alice), m.id, { text: HERS });
    }
    const withHerWords = async () => (await s.listMemory(`svc:${other.bobGhii}`, { prefix: 'matters.record.' }))
      .filter(r => JSON.stringify(r.value).includes(HERS)).length;
    expect(await withHerWords()).toBe(5);
    if (bobGone) expect((await eraseOwner(s, NODE, p.bob, deps.config)).nameReservedFor ?? []).toEqual([]);
    const first = await eraseOwner(s, NODE, p.alice, deps.config);
    const afterFirst = await withHerWords();
    // The retry an operator makes for a reserved name.
    const retry = first.nameReservedFor?.length ? await eraseOwner(s, NODE, p.alice, deps.config) : first;
    expect({ failed: first.nameReservedFor ?? [], afterFirst, retryFailed: retry.nameReservedFor ?? [], afterRetry: await withHerWords() })
      .toEqual({ failed: [], afterFirst: 0, retryFailed: [], afterRetry: 0 });
  }, 60_000);

  it('a draft another person holds does not name an erased account', async () => {
    const s = storageOf(which);
    const deps = { storage: s, config: configOf() };
    const p = await people(s);
    const m = await startMatter(deps, inPerson(s, p.bob), { with: p.alice, title: 'Report', goal: 'Take it over', work: WORK });
    expect(m.state).toBe('draft');
    await eraseOwner(s, NODE, p.alice, deps.config);
    const left = await s.getMemory(`svc:${p.bobGhii}`, `matters.record.${m.id}`);
    expect(JSON.stringify(left?.value ?? null)).not.toContain(p.alice);
  }, 60_000);

  it('an approval beside an erasure writes no copy into the erased account', async () => {
    const s = storageOf(which);
    const deps = { storage: s, config: configOf() };
    const p = await people(s);
    const m = await startMatter(deps, inPerson(s, p.bob), { with: p.alice, title: 'Week', goal: 'Pick one' });
    await propose(deps, inPerson(s, p.alice), m.id, { summary: 'Week 30', agree: true });
    // bob's approval has made the agreement; alice's erasure finishes before her copy is written.
    const held = holdFirst(s, 'createMemoryIfAbsent', 'before', a => recordKey(a) === `matter.${m.id}` && (a[0] as { ownerGaii: string }).ownerGaii === p.aliceGhii);
    const approving = agree(deps, inPerson(s, p.bob), m.id, { rev: 1 });
    await held.began;
    await eraseOwner(s, NODE, p.alice, deps.config);
    held.release();
    await approving;
    held.restore();
    expect(await s.getOwner(p.alice)).toBeNull();
    expect((await s.listMemory(p.aliceGhii)).map(r => r.key)).toEqual([]);
  }, 60_000);

  it('a send beside the erasure of its sender does not write the draft again', async () => {
    const s = storageOf(which);
    const deps = { storage: s, config: configOf() };
    const p = await people(s);
    const m = await startMatter(deps, inPerson(s, p.alice), { with: p.bob, title: 'My private title', goal: 'My private goal', work: WORK });
    const held = holdFirst(s, 'setMemoryIfVersion', 'after', a => recordKey(a) === `matters.record.${m.id}`);
    const sending = sendWork(deps, inPerson(s, p.alice), m.id, {}).catch((e: Error) => e.message);
    await held.began;
    await eraseOwner(s, NODE, p.alice, deps.config);
    held.release();
    await sending;
    held.restore();
    expect(await s.getOwner(p.alice)).toBeNull();
    expect((await s.listMemory(`svc:${p.aliceGhii}`)).map(r => r.key)).toEqual([]);
  }, 60_000);

  it('a matter started with a person while their erasure runs does not keep their name', async () => {
    const s = storageOf(which);
    const deps = { storage: s, config: configOf() };
    const p = await people(s);
    const held = holdFirst(s, 'deleteOwner', 'before', a => a[0] === p.alice); // the erasure is one transaction, still open here
    const erasing = eraseOwner(s, NODE, p.alice, deps.config);
    await held.began;
    const starting = startMatter(deps, inPerson(s, p.bob), { with: p.alice, title: 'Week', goal: 'Pick one' }).catch((e: Error) => e.message);
    await settledOrWaiting(starting);
    held.release();
    await Promise.all([erasing, starting]);
    held.restore();
    expect(await s.getOwner(p.alice)).toBeNull();
    expect(JSON.stringify((await s.listMemory(`svc:${p.bobGhii}`)).map(r => r.value))).not.toContain(p.alice);
  }, 60_000);

  it('a draft stays with its sender when the person it names is erased, and shows that person nothing before', async () => {
    const s = storageOf(which);
    const deps = { storage: s, config: configOf() };
    const p = await people(s);
    const bob = inPerson(s, p.bob);
    const m = await startMatter(deps, bob, { with: p.alice, title: 'Report', goal: 'Take it over', work: WORK });
    // What alice's data export would carry from her service namespace, and what her list shows.
    expect(await s.listMemory(`svc:${p.aliceGhii}`)).toEqual([]);
    expect((await listMatters(deps, inPerson(s, p.alice))).matters).toEqual([]);
    await eraseOwner(s, NODE, p.alice, deps.config);
    const left = await readMatter(deps, bob, m.id);
    expect(left).toMatchObject({ state: 'draft', title: 'Report', proposal: { work: { text: WORK.text } } });
    await expect(sendWork(deps, bob, m.id, {})).rejects.toMatchObject({ code: 'NO_SUCH_PERSON' });
    expect((await s.listMemoryKeysByPrefix('matters.unsent.')).filter(r => r.key.includes(p.alice))).toEqual([]);
  }, 60_000);

  it('a sent draft leaves no reference behind, and the person it reached can be erased', async () => {
    const s = storageOf(which);
    const deps = { storage: s, config: configOf() };
    const p = await people(s);
    const m = await startMatter(deps, inPerson(s, p.bob), { with: p.alice, title: 'Report', goal: 'Take it over', work: WORK });
    await sendWork(deps, inPerson(s, p.bob), m.id, {});
    expect((await readMatter(deps, inPerson(s, p.alice), m.id)).state).toBe('open');
    expect((await s.listMemoryKeysByPrefix('matters.unsent.')).filter(r => r.key.includes(p.alice))).toEqual([]);
    await eraseOwner(s, NODE, p.alice, deps.config);
    expect((await readMatter(deps, inPerson(s, p.bob), m.id)).state).toBe('ended');
  }, 60_000);

  it('a send beside the erasure of its receiver keeps no name of theirs', async () => {
    const s = storageOf(which);
    const deps = { storage: s, config: configOf() };
    const p = await people(s);
    const m = await startMatter(deps, inPerson(s, p.bob), { with: p.alice, title: 'Report', goal: 'Take it over', work: WORK });
    const held = holdFirst(s, 'setMemoryIfVersion', 'before', a => recordKey(a) === `matters.record.${m.id}`);
    const sending = sendWork(deps, inPerson(s, p.bob), m.id, {}).catch((e: Error) => e.message);
    await held.began;
    await eraseOwner(s, NODE, p.alice, deps.config);
    held.release();
    await sending;
    held.restore();
    expect(JSON.stringify((await s.listMemory(`svc:${p.bobGhii}`)).map(r => r.value))).not.toContain(p.alice);
    expect(await s.listMemory(`svc:${p.aliceGhii}`)).toEqual([]);
  }, 60_000);

  it('a failed step in the transaction is done by the run after the commit', async () => {
    const s = storageOf(which);
    const deps = { storage: s, config: configOf() };
    const p = await people(s);
    const m = await startMatter(deps, inPerson(s, p.bob), { with: p.alice, title: 'Trip', goal: 'Plan it' });
    await addPoints(deps, inPerson(s, p.alice), m.id, { text: HERS });
    const real = s.setMemoryIfVersion.bind(s);
    let failed = false;
    s.setMemoryIfVersion = async (...a: Parameters<typeof real>) => {
      if (!failed && a[0].key === `matters.record.${m.id}`) { failed = true; throw new Error('the database refused it once'); }
      return real(...a);
    };
    try { await eraseOwner(s, NODE, p.alice, deps.config); } finally { s.setMemoryIfVersion = real; }
    expect(failed).toBe(true);
    const left = JSON.stringify((await s.listMemory(`svc:${p.bobGhii}`)).map(r => r.value));
    expect(left).not.toContain(HERS);
    expect(left).not.toContain(p.alice);
    expect(await s.listMemory(`svc:${p.aliceGhii}`)).toEqual([]);
  }, 60_000);
});

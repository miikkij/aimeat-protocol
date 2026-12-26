/**
 * @file test/unit/matters-unanswered-bound.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How many matters one person can put into another person's list (services/matters/
 *   actions.ts startMatter and sendWork, store.ts unansweredWith), on SQLite: one starter holds at most
 *   UNANSWERED_WITH_ONE matters with one person that the person has not joined (still invited, or said
 *   no), so the other person's list and home page read a bounded number; a draft, a matter the person
 *   joined, another starter and another person stay as they were.
 * @usage cd aimeat && pnpm exec vitest run test/unit/matters-unanswered-bound.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 69: F-e95baaa12b).
 */
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { twoProviders, people, NODE, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { startMatter, joinMatter, leaveMatter, sendWork } from '../../src/services/matters/internal/actions.js';
import { listMatters } from '../../src/services/matters/view.js';
import { answering, UNANSWERED_WITH_ONE, STARTS_PER_DAY } from '../../src/services/matters/types.js';

const { storageOf } = twoProviders(['sqlite']);
const configOf = (): AimeatConfig => ({ ...loadConfig().config, nodeId: NODE });
const inPerson = (s: TestStorage, name: string) => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, NODE, s);
const WORK = { text: 'The report', rests_on: 'I read it' };

beforeAll(async () => { const k = await generateKeyPair(); await initNodeKeys(k.publicKey, k.privateKey); setThisNodeId(NODE); });
afterEach(() => { vi.restoreAllMocks(); });

/** The start limit of a day is passed by moving the clock a day on, as a starter who keeps at it for days would. */
let clock = Date.now();
const nextDay = () => { clock += 25 * 3_600_000; vi.spyOn(Date, 'now').mockImplementation(() => clock); };

async function startMany(s: TestStorage, from: string, to: string, n: number) {
  const deps = { storage: s, config: configOf() };
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    if (i % STARTS_PER_DAY === 0) nextDay();
    ids.push((await startMatter(deps, inPerson(s, from), { with: to, title: `Ask ${i}`, goal: 'Answer me' })).id);
  }
  return ids;
}

describe('matters one person has not joined', () => {
  it('one starter holds at most UNANSWERED_WITH_ONE with one person; a no keeps its place, the other person reads a bounded list', async () => {
    const s = storageOf('sqlite');
    const deps = { storage: s, config: configOf() };
    const p = await people(s);
    const ids = await startMany(s, p.bob, p.alice, UNANSWERED_WITH_ONE);
    // Saying no to one does not free a place for the starter: a no is an answer, not room for another.
    await leaveMatter(deps, inPerson(s, p.alice), ids[0]!, { reason: 'No' });
    nextDay();
    const more = await answering(() => startMatter(deps, inPerson(s, p.bob), { with: p.alice, title: 'One more', goal: 'Answer me' }));
    expect(more).toMatchObject({ ok: false, status: 429, code: 'TOO_MANY_UNANSWERED' });
    // A draft reaches nobody, and is made; sending it is refused the same way.
    const draft = await startMatter(deps, inPerson(s, p.bob), { with: p.alice, title: 'Report', goal: 'Take it', work: WORK });
    expect(draft.state).toBe('draft');
    expect(await answering(() => sendWork(deps, inPerson(s, p.bob), draft.id, {}))).toMatchObject({ ok: false, status: 429, code: 'TOO_MANY_UNANSWERED' });
    // What alice is in: the matters bob started and she did not refuse, and nothing more.
    const list = await listMatters(deps, inPerson(s, p.alice), { include_closed: true });
    expect(list.matters.length).toBe(UNANSWERED_WITH_ONE - 1);
  }, 240_000);
});

describe('the uses that stay', () => {
  it('a matter the person joins frees a place; another starter and another person are not held by it', async () => {
    const s = storageOf('sqlite');
    const deps = { storage: s, config: configOf() };
    const p = await people(s);
    const q = await people(s);
    const ids = await startMany(s, p.bob, p.alice, UNANSWERED_WITH_ONE);
    await joinMatter(deps, inPerson(s, p.alice), ids[1]!);
    nextDay();
    const after = await startMatter(deps, inPerson(s, p.bob), { with: p.alice, title: 'After she joined', goal: 'Go on' });
    expect(after.state).toBe('open');
    // Another starter asks alice, and bob asks another person.
    expect((await startMatter(deps, inPerson(s, q.bob), { with: p.alice, title: 'From carol', goal: 'Hello' })).state).toBe('open');
    expect((await startMatter(deps, inPerson(s, p.bob), { with: q.alice, title: 'To dave', goal: 'Hello' })).state).toBe('open');
    // alice is in all 102 (bob's 101 and the other starter's one); her page shows 100 and names the rest.
    const aliceSees = await listMatters(deps, inPerson(s, p.alice));
    expect(aliceSees.matters.map((m: { id: string }) => m.id)).toContain(after.id);
    expect(aliceSees.matters.length + (aliceSees.more ?? 0)).toBe(UNANSWERED_WITH_ONE + 2);
  }, 240_000);
});

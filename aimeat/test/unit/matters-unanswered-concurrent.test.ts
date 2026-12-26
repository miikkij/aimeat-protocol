/**
 * @file test/unit/matters-unanswered-concurrent.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The bound of unanswered matters one starter holds with one person (services/matters/
 *   store.ts withinUnansweredBound) when the starts or the sends arrive at the same moment, on SQLite.
 *   The count and the write are one step per starter and person, so starts sent together and drafts
 *   sent together stop at the bound; the same draft sent twice at once answers the sent work both
 *   times; two different starters at the same moment both get through.
 *   The bound is lowered to 3 here so the test is short.
 * @usage cd aimeat && pnpm exec vitest run test/unit/matters-unanswered-concurrent.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — Renamed from prover-matters-unanswered-concurrent.test.ts; the send path and
 *     two starters at once (security review portion 69, fix FC69).
 *   v1.0.0 — 2026-12-26 — Initial (change-prover).
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';

vi.mock('../../src/services/matters/types.js', async (orig) => ({
  ...(await orig<typeof import('../../src/services/matters/types.js')>()),
  UNANSWERED_WITH_ONE: 3,
}));

import { twoProviders, people, NODE, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { startMatter, sendWork } from '../../src/services/matters/internal/actions.js';
import { listMatters } from '../../src/services/matters/view.js';
import { answering, UNANSWERED_WITH_ONE } from '../../src/services/matters/types.js';

const { storageOf } = twoProviders(['sqlite']);
const configOf = (): AimeatConfig => ({ ...loadConfig().config, nodeId: NODE });
const inPerson = (s: TestStorage, name: string) => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, NODE, s);
const WORK = { text: 'The report', rests_on: 'I read it' };

beforeAll(async () => { const k = await generateKeyPair(); await initNodeKeys(k.publicKey, k.privateKey); setThisNodeId(NODE); });

describe('unanswered matters started at the same moment', () => {
  it('starts sent together do not pass UNANSWERED_WITH_ONE', async () => {
    expect(UNANSWERED_WITH_ONE).toBe(3);
    const s = storageOf('sqlite');
    const deps = { storage: s, config: configOf() };
    const p = await people(s);
    for (let i = 0; i < UNANSWERED_WITH_ONE - 1; i++) {
      await startMatter(deps, inPerson(s, p.bob), { with: p.alice, title: `Ask ${i}`, goal: 'Answer me' });
    }
    const together = await Promise.all(Array.from({ length: 5 }, (_, i) =>
      answering(() => startMatter(deps, inPerson(s, p.bob), { with: p.alice, title: `Together ${i}`, goal: 'Answer me' }))));
    const made = together.filter(r => r.ok).length;
    const aliceSees = await listMatters(deps, inPerson(s, p.alice), { include_closed: true });
    // One place was free, so one of the five is made and four answer TOO_MANY_UNANSWERED.
    expect({ made, aliceHolds: aliceSees.matters.length }).toEqual({ made: 1, aliceHolds: UNANSWERED_WITH_ONE });
    expect(together.filter(r => !r.ok).map(r => (r.ok ? '' : r.code))).toEqual(Array(4).fill('TOO_MANY_UNANSWERED'));
  }, 120_000);

  it('drafts sent together do not pass UNANSWERED_WITH_ONE', async () => {
    const s = storageOf('sqlite');
    const deps = { storage: s, config: configOf() };
    const p = await people(s);
    for (let i = 0; i < UNANSWERED_WITH_ONE - 1; i++) {
      await startMatter(deps, inPerson(s, p.bob), { with: p.alice, title: `Ask ${i}`, goal: 'Answer me' });
    }
    const drafts = [];
    for (let i = 0; i < 4; i++) drafts.push(await startMatter(deps, inPerson(s, p.bob), { with: p.alice, title: `Report ${i}`, goal: 'Take it', work: WORK }));
    const together = await Promise.all(drafts.map(d => answering(() => sendWork(deps, inPerson(s, p.bob), d.id, {}))));
    const aliceSees = await listMatters(deps, inPerson(s, p.alice), { include_closed: true });
    expect({ sent: together.filter(r => r.ok).length, aliceHolds: aliceSees.matters.length }).toEqual({ sent: 1, aliceHolds: UNANSWERED_WITH_ONE });
    // The three not sent stay bob's drafts, for him to send when alice answers.
    const bobSees = await listMatters(deps, inPerson(s, p.bob), { include_closed: true });
    expect(bobSees.matters.filter(m => m.state === 'draft')).toHaveLength(3);
  }, 120_000);

  it('the same draft sent twice at once into the last place answers the sent work both times', async () => {
    const s = storageOf('sqlite');
    const deps = { storage: s, config: configOf() };
    const p = await people(s);
    for (let i = 0; i < UNANSWERED_WITH_ONE - 1; i++) {
      await startMatter(deps, inPerson(s, p.bob), { with: p.alice, title: `Ask ${i}`, goal: 'Answer me' });
    }
    const draft = await startMatter(deps, inPerson(s, p.bob), { with: p.alice, title: 'Report', goal: 'Take it', work: WORK });
    const twice = await Promise.all([0, 1].map(() => answering(() => sendWork(deps, inPerson(s, p.bob), draft.id, {}))));
    expect(twice.map(r => (r.ok ? r.data.state : r.code))).toEqual(['open', 'open']);
    const aliceSees = await listMatters(deps, inPerson(s, p.alice), { include_closed: true });
    expect(aliceSees.matters.map(m => m.id)).toContain(draft.id);
    expect(aliceSees.matters).toHaveLength(UNANSWERED_WITH_ONE);
  }, 120_000);

  it('two different starters at the same moment both get through', async () => {
    const s = storageOf('sqlite');
    const deps = { storage: s, config: configOf() };
    const p = await people(s);
    const q = await people(s);
    for (const starter of [p.bob, q.bob]) {
      for (let i = 0; i < UNANSWERED_WITH_ONE - 1; i++) {
        await startMatter(deps, inPerson(s, starter), { with: p.alice, title: `Ask ${i}`, goal: 'Answer me' });
      }
    }
    const together = await Promise.all([p.bob, q.bob].map(starter =>
      answering(() => startMatter(deps, inPerson(s, starter), { with: p.alice, title: 'Last one', goal: 'Answer me' }))));
    expect(together.map(r => r.ok)).toEqual([true, true]);
    const aliceSees = await listMatters(deps, inPerson(s, p.alice), { include_closed: true });
    expect(aliceSees.matters).toHaveLength(2 * UNANSWERED_WITH_ONE);
  }, 120_000);
});

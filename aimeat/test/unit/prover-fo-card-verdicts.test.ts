/**
 * @file test/unit/prover-fo-card-verdicts.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a person decided on a customer card must stand while the card speaks of the same people
 *   (security review portion 44): a verdict on a sanctions hit past the stored maximum, after an accent in
 *   the name, and from before the hits carried a person; the senior approval when owners change places or a
 *   risk goes away; and a hold set while the purge runs.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fo-card-verdicts.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  approveCustomer, decideHit, extendHold, openCustomer, readCustomer, recordIdentity, rescreenAll, updateCustomer, updateSettings,
} from '../../src/services/kyc/cards.js';
import { appendVersion, keys, purgeCustomer } from '../../src/services/kyc/store.js';
import { screen } from '../../src/services/kyc/screening/internal/index.js';
import { kycFixture, NODE, storeList, type KycFixture } from '../helpers/kyc-fixture.js';

let f: KycFixture;
beforeEach(async () => {
  f = await kycFixture();
  await storeList(f, 'un', [{ id: 'other', names: ['Zeno Quastel'] }]);
});

const seen = { level: 'substantial', method: 'document', verifiedAt: new Date().toISOString(), faceToFace: true };
const base = { country: 'FI', pep: 'no', purpose: 'x', sourceOfFunds: 'salary' };
const open = (input: Record<string, unknown>) => openCustomer(f.deps, f.alice, f.org, { kind: 'person', ...base, ...input });
const card = async (id: string) => (await readCustomer(f.deps, f.alice, f.org, id)).card;
const day = (offset: number): string => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

describe('a verdict that a person gave', () => {
  it('is kept on a card with more hits than a version stores', async () => {
    await storeList(f, 'eu-fsf', Array.from({ length: 230 }, (_, i) => ({ id: `n${i}`, names: ['Erin Common'] })));
    const v = await open({ name: 'Erin Common' });
    const h = v.screening.hits[0];
    const w = await decideHit(f.deps, f.alice, f.org, v.id, h, 'false-positive', 'Another nationality.');
    expect(w.screening.hits.find(x => x.id === h.id)).toMatchObject({ verdict: 'false-positive', note: 'Another nationality.' });
  });

  it('is kept when an accent is written into the name', async () => {
    await storeList(f, 'eu-fsf', [{ id: 'olga', names: ['Olga Belenko'] }]);
    const v = await open({ name: 'Olga Belenko' });
    await recordIdentity(f.deps, f.alice, f.org, v.id, seen);
    const d = await decideHit(f.deps, f.alice, f.org, v.id, v.screening.hits[0], 'false-positive', 'Another person, seen the passport.');
    expect(d.status).toBe('active');
    const w = await updateCustomer(f.deps, f.bob, f.org, v.id, { name: 'Ólga Belenko' });
    expect(w.identity?.method).toBe('document');
    expect([w.status, w.screening.status]).toEqual(['active', 'clear']);
  });

  it('is kept at the first daily run when it was given before the hits carried a person', async () => {
    await storeList(f, 'eu-fsf', [{ id: 'ahmad', names: ['Ahmed Rahman', 'Ahmad Sulaiman Rahman'] }]);
    const v = await open({ name: 'Ahmad Rahman', birthDate: '1990-05-05' });
    await recordIdentity(f.deps, f.alice, f.org, v.id, seen);
    // The hit as the whole-name comparison before 2026-12-23 stored it, decided by alice, with no `person`.
    const entry = { source: 'eu-fsf', id: 'ahmad', kind: 'person', names: ['Ahmed Rahman', 'Ahmad Sulaiman Rahman'], birthDates: [], countries: [], programme: 'TEST' } as const;
    const old = screen({ kind: 'person', name: 'Ahmad Rahman', birthDate: '1990-05-05', country: 'FI' }, [{ source: 'eu-fsf', version: 'before', entries: [{ ...entry, names: [...entry.names], birthDates: [], countries: [] }] }]);
    expect(old).toHaveLength(1);
    await appendVersion(f.storage, NODE, f.org, v.id, (p, n) => ({
      ...p!, n, change: 'hit-decided', status: 'active', risk: { ...p!.risk!, blocking: [] },
      screening: { ...p!.screening, status: 'clear', hits: [{ ...old[0], subject: 'customer', verdict: 'false-positive', decidedBy: `alice@${NODE}`, decidedAt: new Date().toISOString(), note: 'Seen the passport.' }] },
    }));
    await rescreenAll(f.deps, [f.org]);
    const c = await card(v.id);
    expect([c.status, c.screening.status]).toEqual(['active', 'clear']);
  });
});

describe('a senior approval', () => {
  const approved = async () => {
    await storeList(f, 'eu-fsf', [{ id: 'x', names: ['Xerxes Quastel'] }]);
    await updateSettings(f.deps, f.alice, f.org, { highRiskCountries: ['IR', 'KP'] });
    const owners = [{ name: 'Carol Owner', country: 'IR' }, { name: 'Dave Owner', country: 'KP' }];
    const v = await open({ kind: 'entity', name: 'Quiet Harbour Oy', beneficialOwners: owners });
    await recordIdentity(f.deps, f.alice, f.org, v.id, { ...seen, method: 'register' });
    expect((await approveCustomer(f.deps, f.alice, f.org, v.id, 'Seen.')).status).toBe('active');
    return { id: v.id, owners };
  };

  it('stays when the same owners stand in another order', async () => {
    const { id, owners } = await approved();
    const w = await updateCustomer(f.deps, f.bob, f.org, id, { beneficialOwners: [owners[1], owners[0]] });
    expect(w.status).toBe('active');
  });

  it('stays when an owner of a high-risk country leaves', async () => {
    const { id, owners } = await approved();
    const w = await updateCustomer(f.deps, f.bob, f.org, id, { beneficialOwners: [owners[0]] });
    expect(w.status).toBe('active');
  });
});

describe('the purge', () => {
  it('keeps a card whose hold the officer set after the purge read it', async () => {
    const v = await open({ name: 'Carol Customer' });
    await appendVersion(f.storage, NODE, f.org, v.id, (p, n) => ({ ...p!, n, change: 'ended', status: 'ended', endedAt: day(-2200), retainUntil: day(-370) }));
    const create = f.storage.createMemoryIfAbsent.bind(f.storage);
    let held = false;
    f.storage.createMemoryIfAbsent = (async (rec: Parameters<typeof create>[0]) => {
      if (!held && rec.key === keys.receipt(f.org, v.id)) { held = true; await extendHold(f.deps, f.alice, f.org, v.id, day(300), 'The authority asked.'); }
      return create(rec);
    }) as typeof f.storage.createMemoryIfAbsent;
    await purgeCustomer(f.storage, NODE, f.org, v.id, 'test');
    expect(held).toBe(true);
    expect((await card(v.id)).holdBasis).toBe('The authority asked.');
  });
});

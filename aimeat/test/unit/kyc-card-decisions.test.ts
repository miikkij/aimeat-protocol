/**
 * @file test/unit/kyc-card-decisions.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A decision on a customer card holds for what it was decided on (security review portion 44):
 *   - the verdict on a sanctions hit belongs to the person, not to a place in the owners' list
 *     (F-fdaef7f706), and a confirmed hit does not vanish when the card is renamed;
 *   - another person on the card needs the identity and the senior approval again, and so does a new
 *     ground of risk (F-99ad3f27ba); the versions before keep what they held;
 *   - the daily rescreening writes on the version it read (F-7268fc177c), and one card that cannot be
 *     read stops no other and is counted (F-dd539c5c20);
 *   - more hits than a version stores is said on the card, not an error (lead, cards.ts:361).
 *   And what must stay: a decision holds through a rescreen, a move in the list and a change of contact.
 * @usage cd aimeat && pnpm exec vitest run test/unit/kyc-card-decisions.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 44).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  approveCustomer, decideHit, listCustomers, openCustomer, readCustomer, recordIdentity, rescreenAll, reviewCustomer, screenCustomer, updateCustomer,
} from '../../src/services/kyc/cards.js';
import { keys } from '../../src/services/kyc/store.js';
import { systemGhiiFor } from '../../src/services/compliance-record/register.js';
import { kycFixture, NODE, storeList, type KycFixture } from '../helpers/kyc-fixture.js';

let f: KycFixture;
beforeEach(async () => {
  f = await kycFixture();
  await storeList(f, 'eu-fsf', [
    { id: 'ivan', names: ['Ivan Aleksandrovich Petrov'], birthDates: ['1971-03-02'] },
    { id: 'olga', names: ['Olga Belenko'] },
  ]);
  await storeList(f, 'un', [{ id: 'other', names: ['Zeno Quastel'] }]);
});

const seen = { level: 'substantial', method: 'document', verifiedAt: new Date().toISOString(), faceToFace: true };
const base = { country: 'FI', pep: 'no', purpose: 'x', sourceOfFunds: 'salary' };
const open = (input: Record<string, unknown>) => openCustomer(f.deps, f.alice, f.org, { kind: 'person', ...base, ...input });
const card = async (id: string) => (await readCustomer(f.deps, f.alice, f.org, id)).card;
const hitOf = (v: { screening: { hits: Array<{ source: string; id: string; subject: string }> } }, id: string) => v.screening.hits.find(h => h.id === id)!;

describe('the verdict belongs to the person', () => {
  it('another owner put in the same place is asked about, and is not covered by the earlier verdict', async () => {
    const v = await open({ kind: 'entity', name: 'Quiet Harbour Oy', beneficialOwners: [{ name: 'Olga Belenko', birthDate: '1990-01-01' }] });
    const h = hitOf(v, 'olga');
    const d = await decideHit(f.deps, f.alice, f.org, v.id, h, 'false-positive', 'Our Olga was born in 1990, the listed one in 1955.');
    expect(d.screening.status).toBe('clear');
    const w = await updateCustomer(f.deps, f.alice, f.org, v.id, { beneficialOwners: [{ name: 'Olga Belenko', birthDate: '1955-01-01' }] });
    expect(w.screening.hits.map(x => x.verdict)).toEqual(['open']);
    expect(w.screening.status).toBe('possible');
  });

  it('use kept: the same person keeps the verdict through a rescreen, another place in the list, and a new contact', async () => {
    const v = await open({ kind: 'entity', name: 'Quiet Harbour Oy', beneficialOwners: [{ name: 'Olga Belenko', birthDate: '1990-01-01' }] });
    await decideHit(f.deps, f.alice, f.org, v.id, hitOf(v, 'olga'), 'false-positive', 'Another birth date.');
    expect((await screenCustomer(f.deps, f.alice, f.org, v.id)).screening.status).toBe('clear');
    const w = await updateCustomer(f.deps, f.alice, f.org, v.id, {
      contact: 'office@example.com', beneficialOwners: [{ name: 'Carol Owner' }, { name: 'Olga Belenko', birthDate: '1990-01-01' }],
    });
    expect(w.screening.hits.map(x => [x.subject, x.verdict, x.note])).toEqual([['owner:1', 'false-positive', 'Another birth date.']]);
    expect(w.screening.status).toBe('clear');
  });

  it('a confirmed hit does not vanish when the card is renamed: a person is asked again', async () => {
    const v = await open({ name: 'Ivan Petrov' });
    await decideHit(f.deps, f.alice, f.org, v.id, hitOf(v, 'ivan'), 'confirmed', 'The passport shows the listed person.');
    const w = await updateCustomer(f.deps, f.alice, f.org, v.id, { name: 'Bob Example' });
    expect(w.screening.hits.map(h => [h.id, h.verdict])).toEqual([['ivan', 'open']]);
    expect(w.screening.hits[0].note).toMatch(/The passport shows/);
    expect(w.screening.status).toBe('possible');
    const d = await decideHit(f.deps, f.alice, f.org, v.id, hitOf(w, 'ivan'), 'false-positive', 'The card was opened with a wrong name.');
    expect(d.screening.status).toBe('clear');
    expect((await screenCustomer(f.deps, f.alice, f.org, v.id)).screening.status).toBe('clear');
  });

  it('a decision made on a hit that is about somebody else now is refused', async () => {
    const v = await open({ kind: 'entity', name: 'Quiet Harbour Oy', beneficialOwners: [{ name: 'Olga Belenko', birthDate: '1990-01-01' }] });
    const shown = hitOf(v, 'olga');
    await updateCustomer(f.deps, f.bob, f.org, v.id, { beneficialOwners: [{ name: 'Olga Belenko', birthDate: '1955-01-01' }] });
    await expect(decideHit(f.deps, f.alice, f.org, v.id, shown, 'false-positive', 'Another birth date.')).rejects.toMatchObject({ status: 409, code: 'CUSTOMER_CHANGED' });
    expect((await card(v.id)).screening.status).toBe('possible');
  });
});

describe('another person on the card', () => {
  const approved = async () => {
    const v = await open({ name: 'Carol Customer', birthDate: '1980-01-01', pep: 'yes' });
    await recordIdentity(f.deps, f.alice, f.org, v.id, seen);
    const a = await approveCustomer(f.deps, f.alice, f.org, v.id, 'Known for years.');
    expect(a.status).toBe('active');
    return a;
  };

  it.each([
    ['name', { name: 'Dave Different' }],
    ['birth date', { birthDate: '1991-09-09' }],
    ['kind', { kind: 'entity' }],
  ])('a changed %s takes the identity and the approval away, and the version before keeps both', async (_what, patch) => {
    const a = await approved();
    const w = await updateCustomer(f.deps, f.bob, f.org, a.id, patch);
    expect(w.identity).toBeNull();
    expect(w.risk?.approvedBy).toBeUndefined();
    expect(w.status).toBe('blocked');
    const stored = await f.storage.getMemory(systemGhiiFor(NODE), keys.version(f.org, a.id, a.n));
    expect(stored?.value).toMatchObject({ identity: { method: 'document' }, risk: { approvedBy: `alice@${NODE}` } });
  });

  it('a new ground of risk at the same level asks for the approval again; the identity stays', async () => {
    const a = await approved();
    const w = await updateCustomer(f.deps, f.bob, f.org, a.id, { cashIntensive: true });
    expect(w.risk?.level).toBe(a.risk?.level);
    expect(w.identity?.method).toBe('document');
    expect(w.risk?.approvedBy).toBeUndefined();
    expect(w.status).toBe('blocked');
  });

  it('a new beneficial owner asks for the approval again', async () => {
    const v = await open({ kind: 'entity', name: 'Quiet Harbour Oy', pep: 'yes', beneficialOwners: [{ name: 'Carol Owner' }] });
    await recordIdentity(f.deps, f.alice, f.org, v.id, { ...seen, method: 'register' });
    const a = await approveCustomer(f.deps, f.alice, f.org, v.id, 'Seen.');
    expect(a.risk?.approvedBy).toBe(`alice@${NODE}`);
    const w = await updateCustomer(f.deps, f.bob, f.org, a.id, { beneficialOwners: [{ name: 'Carol Owner' }, { name: 'Dave Owner' }] });
    expect(w.risk?.approvedBy).toBeUndefined();
  });

  it('use kept: a contact, an alias, an accent in the name and a review change neither', async () => {
    const a = await approved();
    await updateCustomer(f.deps, f.bob, f.org, a.id, { contact: 'carol@example.com', aliases: ['C. Customer'] });
    await updateCustomer(f.deps, f.bob, f.org, a.id, { name: 'Cárol Customer' });
    const r = await reviewCustomer(f.deps, f.bob, f.org, a.id, 'Yearly.');
    expect(r).toMatchObject({ status: 'active', identity: { method: 'document' }, risk: { approvedBy: `alice@${NODE}` } });
  });
});

describe('the daily rescreening', () => {
  it('one card that cannot be read stops no other, and is counted as failed', async () => {
    const bad = await open({ name: 'Aaron First' });
    const good = await open({ name: 'Zoe Quietly' });
    const owner = systemGhiiFor(NODE);
    const rec = await f.storage.getMemory(owner, keys.version(f.org, bad.id, 1));
    await f.storage.setMemory({ ...rec!, value: { broken: true } });
    await storeList(f, 'eu-fsf', [{ id: 'zoe', names: ['Zoe Quietly'] }]);
    const run = await rescreenAll(f.deps, [f.org]);
    expect(run.failed.map(x => x.id)).toEqual([bad.id]);
    expect(run.flagged.map(x => x.id)).toEqual([good.id]);
    expect((await card(good.id)).screening.status).toBe('possible');
  });

  it('a card somebody changes at the same moment keeps their change, and is screened on it', async () => {
    const v = await open({ name: 'Bob Example' });
    // Both names are on the new list, so the run has a version to write for the name it read.
    await storeList(f, 'eu-fsf', [{ id: 'dave', names: ['Dave Different'] }, { id: 'bob', names: ['Bob Example'] }]);
    // The run reads the card; before it writes, bob renames the customer.
    const create = f.storage.createMemoryIfAbsent.bind(f.storage);
    let once = true;
    f.storage.createMemoryIfAbsent = (async (rec: Parameters<typeof create>[0]) => {
      if (once && rec.key === keys.version(f.org, v.id, 2)) { once = false; await updateCustomer(f.deps, f.bob, f.org, v.id, { name: 'Dave Different' }); }
      return create(rec);
    }) as typeof f.storage.createMemoryIfAbsent;
    await rescreenAll(f.deps, [f.org]);
    const c = await card(v.id);
    expect(c.name).toBe('Dave Different');
    expect(c.screening.hits.map(h => h.id)).toEqual(['dave']);
  });

  it('a card whose answer and lists are the same gets no new version', async () => {
    const v = await open({ name: 'Bob Example' });
    const run = await rescreenAll(f.deps, [f.org]);
    expect(run).toMatchObject({ screened: 1, flagged: [], failed: [] });
    expect((await card(v.id)).n).toBe(1);
  });

  it('more hits than a card stores: the card says so and waits for a person', async () => {
    await storeList(f, 'eu-fsf', Array.from({ length: 230 }, (_, i) => ({ id: `n${i}`, names: ['Erin Common'] })));
    const v = await open({ name: 'Erin Common' });
    expect(v.screening.hits).toHaveLength(200);
    expect(v.screening.moreHits).toBe(30);
    expect(v.screening.status).toBe('possible');
  });
});

describe('a review that is due', () => {
  it('stays due when a new hit blocks the card', async () => {
    const v = await open({ name: 'Zoe Quietly' });
    await recordIdentity(f.deps, f.alice, f.org, v.id, seen);
    const day = '2026-10-01';
    const owner = systemGhiiFor(NODE);
    for (const key of [keys.version(f.org, v.id, 2), keys.head(f.org, v.id)]) {
      const rec = await f.storage.getMemory(owner, key);
      await f.storage.setMemory({ ...rec!, value: { ...(rec!.value as object), nextReviewAt: day } });
    }
    await storeList(f, 'eu-fsf', [{ id: 'zoe', names: ['Zoe Quietly'] }]);
    await rescreenAll(f.deps, [f.org]);
    const [head] = await listCustomers(f.deps, f.alice, f.org, { due: true });
    expect(head).toMatchObject({ status: 'blocked', sanctions: 'possible', nextReviewAt: day });
  });
});

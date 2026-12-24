/**
 * @file test/unit/kyc-card-screening.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a customer card says after a screening, on real storage with stored lists (security
 *   review portion 44). Each case is a way in which a listed person became "clear":
 *   - a name part missing, added or in another order, and a birth year typed one off (F-7629658bdc, F-1599a2d2e4);
 *   - a name in another script than the lists (F-b9a5756897).
 *   And what must stay: an ordinary customer is clear and becomes active.
 * @usage cd aimeat && pnpm exec vitest run test/unit/kyc-card-screening.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 44).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { recordIdentity, updateCustomer, openCustomer } from '../../src/services/kyc/cards.js';
import { kycFixture, storeList, type KycFixture } from '../helpers/kyc-fixture.js';

let f: KycFixture;
beforeEach(async () => {
  f = await kycFixture();
  await storeList(f, 'eu-fsf', [
    { id: 'ivan', names: ['Ivan Aleksandrovich Petrov'], birthDates: ['1971'] },
    { id: 'olga', names: ['Olga Belenko'], birthDates: ['1980-05-05'] },
  ]);
  await storeList(f, 'un', [{ id: 'other', names: ['Zeno Quastel'] }]);
});

const open = (input: Record<string, unknown>) => openCustomer(f.deps, f.alice, f.org, { kind: 'person', country: 'FI', pep: 'no', purpose: 'x', sourceOfFunds: 'salary', ...input });
const seen = { level: 'substantial', method: 'document', verifiedAt: new Date().toISOString(), faceToFace: true };

describe('a listed person is found on the card', () => {
  it.each([
    ['the patronymic left out', 'Ivan Petrov'],
    ['a given name added', 'Ivan Aleksandrovich Adam Petrov'],
    ['the parts in another order', 'Petrov Ivan Aleksandrovich'],
    ['surname first and the patronymic left out', 'Petrov, Ivan'],
    ['another transliteration and the patronymic left out', 'Iwan Petroff'],
    ['an initial for the patronymic', 'Ivan A. Petrov'],
    ['an invisible character inside the name', 'Iv\u200ban Petrov'],
  ])('%s', async (_why, name) => {
    const v = await open({ name });
    expect(v.screening.hits.map(h => h.id)).toEqual(['ivan']);
    expect(v.screening.status).toBe('possible');
    expect(v.risk?.blocking).toContain('sanctions-possible');
  });

  it('a birth year that differs lowers the score, says so, and keeps the hit', async () => {
    const same = await open({ name: 'Ivan Aleksandrovich Petrov', birthDate: '1971-01-01' });
    const v = await open({ name: 'Ivan Aleksandrovich Petrov', birthDate: '1972-01-01' });
    expect(v.screening.status).toBe('possible');
    expect(v.screening.hits[0].reasons).toContain('birth year differs');
    expect(v.screening.hits[0].score).toBeLessThan(same.screening.hits[0].score);
  });
});

describe('a name in another script', () => {
  it('is not clear: the card says it could not be compared and what to do, and a Latin alias settles it', async () => {
    const v = await open({ name: 'Пётр Кузнецов' });
    expect(v.screening.status).toBe('not-screened');
    expect(v.screening.gaps).toEqual([expect.objectContaining({ kind: 'name-not-comparable', subject: 'customer', name: 'Пётр Кузнецов' })]);
    expect(v.screening.gaps?.[0].text).toMatch(/Latin letters/);
    expect(v.risk?.blocking).toContain('sanctions-not-screened');
    const w = await updateCustomer(f.deps, f.alice, f.org, v.id, { aliases: ['Pjotr Kuznetsov'] });
    expect(w.screening).toMatchObject({ status: 'clear', hits: [] });
    expect(w.screening.gaps ?? []).toEqual([]);
  });

  it('a beneficial owner in another script is named too, and a listed person found by the alias is a hit', async () => {
    const v = await open({ kind: 'entity', name: 'Quiet Harbour Oy', beneficialOwners: [{ name: 'Carol Owner' }, { name: 'محمد' }] });
    expect(v.screening.status).toBe('not-screened');
    expect(v.screening.gaps?.map(g => g.subject)).toEqual(['owner:1']);
    const w = await open({ name: 'Ольга Беленко', aliases: ['Olga Belenko'] });
    expect(w.screening.status).toBe('possible');
  });
});

describe('what stays', () => {
  it.each(['Bob Example', 'Ivan Virtanen', 'Olga Petrov', 'Ivan Dmitrievich Petrov', 'Matti Juhani Mäkelä'])('%s is clear and active once identified', async (name) => {
    const v = await open({ name });
    const w = await recordIdentity(f.deps, f.alice, f.org, v.id, seen);
    expect(w.screening).toMatchObject({ status: 'clear', hits: [] });
    expect(w.status).toBe('active');
  });
});

/**
 * @file test/unit/kyc-card-identity.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose verified identity a customer card holds (security review portion 44).
 *
 *   F-3068854bdf: the identify link identified the card with whoever opened it, and another name was only
 *   in the words of the evidence. F-a84057a08d: a caller could record a bank identification with the
 *   customer's account that this server never made. Coherence C12: an identity the operator took back was
 *   given to a firm.
 * @usage cd aimeat && pnpm exec vitest run test/unit/kyc-card-identity.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { kycFixture, storeList, NODE, type KycFixture } from '../helpers/kyc-fixture.js';
import * as cards from '../../src/services/kyc/cards.js';
import { acceptLink, createLink, describeLink } from '../../src/services/kyc/identify.js';
import { recordVerification } from '../../src/services/account/verification-history.js';
import { namesAgree, recordVerifiedName } from '../../src/services/account-facts/verified-name.js';
import { appendVersion } from '../../src/services/kyc/store.js';
import { callerFromAuth } from '../../src/services/caller-context.js';

const { openCustomer, readCustomer, recordIdentity, updateCustomer, rescreenAll } = cards;

let f: KycFixture;
const CARD = { kind: 'person', name: 'Anna Virtanen', birthDate: '1980-02-03', country: 'FI', pep: 'no', purpose: 'Books', sourceOfFunds: 'Salary' };
const agentOf = (name: string) => callerFromAuth({ sub: `bot#${name}@${NODE}`, owner: name, roles: ['agent'], scopes: ['compliance:read', 'compliance:write'] }, NODE, f.storage);

beforeEach(async () => {
  f = await kycFixture();
  await storeList(f, 'un', [{ id: '1', names: ['Zeno Quastel'] }]);
  await storeList(f, 'eu-fsf', [{ id: '1', names: ['Xerxes Quastel'] }]);
});

/** Dave verified with his bank, which proved `name`. */
async function verified(name: string | null, method: 'ftn' | 'eudiw' = 'ftn'): Promise<void> {
  await recordVerification(f.storage, `dave@${NODE}`, { level: 3, method, issuer: 'https://bank.example', by: `dave@${NODE}` });
  if (name) await recordVerifiedName(f.storage, `dave@${NODE}`, name, method);
}
/** Alice opens a card, sends the link, and dave gives his identity. */
async function givenTo(card: Record<string, unknown>): Promise<string> {
  const { id } = await openCustomer(f.deps, f.alice, f.org, card);
  const { token } = await createLink(f.deps, f.alice, f.org, id);
  await acceptLink(f.deps, f.person('dave'), token);
  return id;
}
const card = async (id: string) => (await readCustomer(f.deps, f.alice, f.org, id)).card;
const blocking = async (id: string) => (await card(id)).risk!.blocking;

describe('a verification that proved another name', () => {
  it('stops the card until a person of the firm decides', async () => {
    await verified('Boris Laine');
    const id = await givenTo(CARD);
    expect(await blocking(id)).toEqual(['identity-name-differs']);
    expect(await card(id)).toMatchObject({ status: 'blocked', identity: { source: 'node', provenName: 'Boris Laine', nameCheck: 'differs', ghii: `dave@${NODE}` } });

    // An agent prepares and never decides, whichever way it goes about it.
    await expect(cards.confirmIdentityName(f.deps, agentOf('bob'), f.org, id, 'looks fine')).rejects.toMatchObject({ code: 'KYC_DECISION_IN_PERSON' });
    await expect(recordIdentity(f.deps, agentOf('bob'), f.org, id, { level: 'high', method: 'document', verifiedAt: '2026-12-01', faceToFace: true })).rejects.toMatchObject({ code: 'KYC_DECISION_IN_PERSON' });
    await updateCustomer(f.deps, agentOf('bob'), f.org, id, { aliases: ['Boris Laine'] });
    expect(await blocking(id)).toEqual(['identity-name-differs']);

    await expect(cards.confirmIdentityName(f.deps, f.bob, f.org, id, 'x', 'Somebody Else')).rejects.toMatchObject({ code: 'CUSTOMER_CHANGED' });
    await cards.confirmIdentityName(f.deps, f.bob, f.org, id, 'Married name; seen the certificate.', 'Boris Laine');
    const after = await card(id);
    expect(after).toMatchObject({ status: 'active', identity: { provenName: 'Boris Laine', nameConfirmedBy: `bob@${NODE}`, nameNote: 'Married name; seen the certificate.' } });
    await expect(cards.confirmIdentityName(f.deps, f.bob, f.org, id, 'again')).rejects.toMatchObject({ code: 'NO_NAME_DIFFERENCE' });
  });

  it('stops the card when the verification proved no name', async () => {
    await verified(null);
    const id = await givenTo(CARD);
    expect(await blocking(id)).toEqual(['identity-name-differs']);
    expect((await card(id)).identity).toMatchObject({ nameCheck: 'missing' });
  });

  it('takes the name only from the verification that is given', async () => {
    // An older bank identification proved the name; the newest, from a wallet, carried none.
    await recordVerifiedName(f.storage, `dave@${NODE}`, 'Anna Virtanen', 'ftn');
    await verified(null, 'eudiw');
    const id = await givenTo(CARD);
    expect((await card(id)).identity).toMatchObject({ method: 'eudiw', level: 'high', nameCheck: 'missing' });
  });

  it('comes up at the daily run for a card identified before the names were compared', async () => {
    const { id } = await openCustomer(f.deps, f.alice, f.org, CARD);
    const old = (name: string) => ({ level: 'substantial' as const, method: 'ftn' as const, verifiedAt: '2026-11-20T10:00:00.000Z', faceToFace: false, ghii: `dave@${NODE}`, evidence: `Verified name: ${name}` });
    const same = await openCustomer(f.deps, f.alice, f.org, CARD);
    for (const [cid, name] of [[id, 'Boris Laine'], [same.id, 'Anna Maria Virtanen']] as const) {
      await appendVersion(f.storage, NODE, f.org, cid, (prev, n) => ({ ...prev!, n, change: 'identified', identity: old(name), status: 'active', risk: { ...prev!.risk!, blocking: [] } }));
    }
    await rescreenAll(f.deps, [f.org]);
    expect(await blocking(id)).toEqual(['identity-name-differs']);
    expect((await card(id)).note).toContain('a person decides');
    expect((await card(same.id)).n).toBe(2);
  });
});

describe('the identify link still works for the customer it was sent to', () => {
  it('identifies the card with the bank\'s full name, at the level the bank stated', async () => {
    await recordVerification(f.storage, `dave@${NODE}`, { level: 3, method: 'ftn', assurance: 'high', issuer: 'https://bank.example' });
    await recordVerifiedName(f.storage, `dave@${NODE}`, 'Anna Kaarina VIRTANEN', 'ftn');
    const { id } = await openCustomer(f.deps, f.alice, f.org, CARD);
    const { token } = await createLink(f.deps, f.alice, f.org, id);
    const shown = await describeLink(f.deps, f.person('dave'), token);
    expect(shown.verification).toMatchObject({ level: 'high', name: 'Anna Kaarina VIRTANEN' });
    await acceptLink(f.deps, f.person('dave'), token);
    expect(await card(id)).toMatchObject({ status: 'active', identity: { level: 'high', nameCheck: 'same', source: 'node' } });
  });

  it('keeps the identity when a person corrects the card to the proven name, and not when an agent or another name does', async () => {
    await verified('Anna Virtamo');
    const id = await givenTo(CARD);
    await updateCustomer(f.deps, f.alice, f.org, id, { name: 'Anna Virtamo' });
    expect(await card(id)).toMatchObject({ status: 'active', identity: { nameCheck: 'same', provenName: 'Anna Virtamo' } });
    await updateCustomer(f.deps, f.alice, f.org, id, { name: 'Cecilia Holm' });
    expect((await card(id)).identity).toBeNull();
    const second = await givenTo(CARD);
    await updateCustomer(f.deps, agentOf('bob'), f.org, second, { name: 'Anna Virtamo' });
    expect((await card(second)).identity).toBeNull();
  });

  it('can be used again when the card could not take the identity', async () => {
    await verified('Anna Virtanen');
    const { id } = await openCustomer(f.deps, f.alice, f.org, CARD);
    const { token } = await createLink(f.deps, f.alice, f.org, id);
    const real = f.storage.createMemoryIfAbsent.bind(f.storage);
    let failed = false;
    f.storage.createMemoryIfAbsent = async (rec) => {
      if (!failed && rec.key.includes(id)) { failed = true; throw new Error('the database went away'); }
      return real(rec);
    };
    await expect(acceptLink(f.deps, f.person('dave'), token)).rejects.toThrow('the database went away');
    expect((await card(id)).identity).toBeNull();
    await acceptLink(f.deps, f.person('dave'), token);
    expect(await card(id)).toMatchObject({ status: 'active' });
    await expect(acceptLink(f.deps, f.person('dave'), token)).rejects.toMatchObject({ code: 'LINK_USED' });
  });

  it('gives nothing when the link could not be spent', async () => {
    await verified('Anna Virtanen');
    const { id } = await openCustomer(f.deps, f.alice, f.org, CARD);
    const { token } = await createLink(f.deps, f.alice, f.org, id);
    const real = f.storage.setMemoryIfVersion.bind(f.storage);
    f.storage.setMemoryIfVersion = async (rec, v) => {
      if (rec.key.startsWith('kyc.link.')) throw new Error('the database went away');
      return real(rec, v);
    };
    await expect(acceptLink(f.deps, f.person('dave'), token)).rejects.toThrow('the database went away');
    expect((await card(id)).identity).toBeNull();
  });
});

describe('an identity the firm records itself', () => {
  it('is kept as what the firm states, whatever the caller sends', async () => {
    const { id } = await openCustomer(f.deps, f.alice, f.org, CARD);
    await recordIdentity(f.deps, agentOf('bob'), f.org, id, { level: 'high', method: 'eudiw', verifiedAt: '2026-12-01', source: 'node', provenName: 'Anna Virtanen', nameCheck: 'same' });
    const i = (await card(id)).identity!;
    expect(i).toMatchObject({ source: 'stated', statedBy: `bot#bob@${NODE}`, level: 'high', method: 'eudiw' });
    expect(i.provenName).toBeUndefined();
    expect((await card(id)).status).toBe('active');
    await expect(recordIdentity(f.deps, f.bob, f.org, id, { level: 'high', method: 'ftn', verifiedAt: '2026-12-01', ghii: `carol@${NODE}` })).rejects.toMatchObject({ code: 'INVALID_INPUT', status: 400 });
    expect((await card(id)).n).toBe(2);
  });
});

describe('an identity the operator took back', () => {
  it('cannot be given to a firm until the person verifies again', async () => {
    await verified('Eve Other');
    await recordVerification(f.storage, `dave@${NODE}`, { level: 0, method: 'operator', by: `op@${NODE}` });
    const { id } = await openCustomer(f.deps, f.alice, f.org, CARD);
    const { token } = await createLink(f.deps, f.alice, f.org, id);
    await expect(acceptLink(f.deps, f.person('dave'), token)).rejects.toMatchObject({ code: 'NOT_VERIFIED' });
    await verified('Anna Virtanen');
    await acceptLink(f.deps, f.person('dave'), token);
    expect(await card(id)).toMatchObject({ status: 'active', identity: { nameCheck: 'same' } });
  });
});

describe('namesAgree', () => {
  it('takes a name more, another order, letter case and accents, and nothing else', () => {
    expect(namesAgree('Matti Juhani Meikäläinen', 'Matti Meikäläinen')).toBe(true);
    expect(namesAgree('MEIKÄLÄINEN Matti', 'Matti Meikalainen')).toBe(true);
    expect(namesAgree('Anna-Liisa Virtanen', 'Anna Liisa Virtanen')).toBe(true);
    expect(namesAgree('Matti Juhani Meikäläinen', 'Matti Johannes Meikäläinen')).toBe(false);
    expect(namesAgree('Matti Meikäläinen', 'Matti')).toBe(false);
    expect(namesAgree('Сергей Иванов', 'Sergei Ivanov')).toBe(false);
    expect(namesAgree('', 'Matti Meikäläinen')).toBe(false);  });
});

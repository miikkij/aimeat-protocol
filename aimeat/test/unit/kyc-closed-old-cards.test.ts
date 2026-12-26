/**
 * @file test/unit/kyc-closed-old-cards.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The server has stopped customer due diligence and old cards remain (approved decisions of
 *   2026-12-24, item 15): the compliance officer, in person, reads them and ends them. Nothing new is
 *   made or screened, and every other caller gets the same refusal as before, which does not say that
 *   cards exist. The suspicions and the longer hold: kyc-closed-suspicions-and-hold.test.ts.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/kyc-closed-old-cards.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { addAccount, kycFixture, storeList, NODE, type KycFixture } from '../helpers/kyc-fixture.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import {
  approveCustomer, confirmIdentityName, customerAsOf, endCustomer, listCustomers, openCustomer, readCustomer, readSettingsFor,
  recordIdentity, reviewCustomer, screenCustomer, updateCustomer, updateSettings,
} from '../../src/services/kyc/cards.js';
import { markSuspicion } from '../../src/services/kyc/reports.js';
import { acceptLink, createLink, describeLink } from '../../src/services/kyc/identify.js';
import { kycOrganismsOf } from '../../src/services/kyc/overview.js';
import { readVersions } from '../../src/services/kyc/store.js';
import { recordVerification } from '../../src/services/account/verification-history.js';

let f: KycFixture;
let card = '';
const CARD = { kind: 'person', name: 'Erin Example', birthDate: '1980-02-03', country: 'FI', pep: 'no', purpose: 'Books', sourceOfFunds: 'Salary' };
const setMode = (mode: string) => { (f.config as { amlMode: string }).amlMode = mode; };
const agentOf = (name: string) => callerFromAuth({ sub: `helper#${name}@${NODE}`, owner: name, roles: ['agent'], scopes: ['compliance:read', 'compliance:write'] }, NODE, f.storage);

beforeEach(async () => {
  f = await kycFixture();
  await storeList(f, 'un', [{ id: '1', names: ['Zeno Quastel'] }]);
  await storeList(f, 'eu-fsf', [{ id: '1', names: ['Xerxes Quastel'] }]);
  card = (await openCustomer(f.deps, f.bob, f.org, CARD)).id;
});

describe.each(['none', 'report'])('the mode is %s and an old card remains', (mode) => {
  beforeEach(() => { setMode(mode); });

  it('the officer lists the cards, reads one, reads it as of a day, and ends it', async () => {
    expect((await listCustomers(f.deps, f.alice, f.org)).map(h => h.id)).toEqual([card]);
    expect((await readCustomer(f.deps, f.alice, f.org, card)).card.name).toBe('Erin Example');
    expect((await customerAsOf(f.deps, f.alice, f.org, card, new Date().toISOString())).card?.id).toBe(card);
    const screened = (await readCustomer(f.deps, f.alice, f.org, card)).card.screening.screenedAt;
    await endCustomer(f.deps, f.alice, f.org, card, 'The server stopped.');
    const after = (await readCustomer(f.deps, f.alice, f.org, card)).card;
    expect(after).toMatchObject({ status: 'ended', change: 'ended', note: 'The server stopped.' });
    // The end screens nobody again.
    expect(after.screening.screenedAt).toBe(screened);
    expect(after.retainUntil!.slice(0, 4)).toBe(String(new Date().getUTCFullYear() + 5));
  });

  it('the officer makes nothing new and screens nobody', async () => {
    const off = { status: 403, code: 'KYC_NOT_ENABLED' };
    const before = (await readVersions(f.storage, NODE, f.org, card)).length;
    const identity = { level: 'high', method: 'document', verifiedAt: new Date().toISOString(), faceToFace: true, evidence: 'A passport' };
    for (const [what, act] of Object.entries({
      open: () => openCustomer(f.deps, f.alice, f.org, CARD),
      update: () => updateCustomer(f.deps, f.alice, f.org, card, { purpose: 'Other' }),
      identity: () => recordIdentity(f.deps, f.alice, f.org, card, identity),
      confirm: () => confirmIdentityName(f.deps, f.alice, f.org, card, 'x'),
      screen: () => screenCustomer(f.deps, f.alice, f.org, card),
      review: () => reviewCustomer(f.deps, f.alice, f.org, card, 'x'),
      approve: () => approveCustomer(f.deps, f.alice, f.org, card, 'x'),
      link: () => createLink(f.deps, f.alice, f.org, card),
      settings: () => updateSettings(f.deps, f.alice, f.org, { staff: [] }),
      readSettings: () => readSettingsFor(f.deps, f.alice, f.org),
      mark: () => markSuspicion(f.deps, f.alice, f.org, { observation: 'Something odd happened here.' }),
    })) await expect(act(), what).rejects.toMatchObject(off);
    expect(await readVersions(f.storage, NODE, f.org, card)).toHaveLength(before);
    expect(await listCustomers(f.deps, f.alice, f.org)).toHaveLength(1);
  });

  it('staff, a manager and an agent of the officer get the same refusal, with no word of a card, and an outsider none that the organism exists', async () => {
    const at = new Date().toISOString();
    await addAccount(f.storage, 'carol', at);
    await addAccount(f.storage, 'dave', at);
    await f.storage.createMembership({ id: 'm-carol', organismId: f.org, ghii: 'carol', role: 'admin', status: 'active', joinedAt: at } as never);
    const texts = new Set<string>();
    for (const who of [f.bob, f.person('carol'), agentOf('alice'), f.person('dave')]) {
      for (const act of [
        () => listCustomers(f.deps, who, f.org), () => readCustomer(f.deps, who, f.org, card),
        () => customerAsOf(f.deps, who, f.org, card, at), () => endCustomer(f.deps, who, f.org, card),
      ]) {
        const err = await act().then(() => { throw new Error('let in'); }, (e: { status: number; code: string; message: string }) => e);
        if (who.owner === 'dave') { expect(err).toMatchObject({ status: 404, code: 'ORGANISM_NOT_FOUND', message: 'No such organism.' }); continue; }
        expect(err).toMatchObject({ status: 403, code: 'KYC_NOT_ENABLED' });
        texts.add(err.message);
      }
      expect((await kycOrganismsOf(f.deps, who)).organisms.some(o => 'oldRecordsOnly' in o)).toBe(false);
    }
    expect(texts.size).toBe(1);
    expect([...texts][0]).toMatch(/compliance\.aml_mode/);
    expect([...texts][0]).not.toMatch(/card/i);
    expect((await listCustomers(f.deps, f.alice, f.org))[0].status).not.toBe('ended');
  });

  it('the officer\'s organism list says that only the old cards are open', async () => {
    expect((await kycOrganismsOf(f.deps, f.alice)).organisms).toEqual([expect.objectContaining({ id: f.org, role: 'officer', oldRecordsOnly: true })]);
  });
});

describe('around it', () => {
  it('an officer whose organism has no card gets the refusal as before', async () => {
    const empty = await kycFixture({ amlMode: 'none' } as never);
    await expect(listCustomers(empty.deps, empty.alice, empty.org)).rejects.toMatchObject({ status: 403, code: 'KYC_NOT_ENABLED' });
    expect((await kycOrganismsOf(empty.deps, empty.alice)).organisms.some(o => 'oldRecordsOnly' in o)).toBe(false);
  });

  it('a customer cannot give an identity through an old link while the server has stopped, and can when it is on again', async () => {
    await addAccount(f.storage, 'dave', new Date().toISOString());
    const dave = f.person('dave');
    await recordVerification(f.storage, `dave@${NODE}`, { level: 2, method: 'ftn', acr: 'http://ftn.ficora.fi/2017/loa2', issuer: 'https://bank.example' } as never);
    const { token } = await createLink(f.deps, f.alice, f.org, card);
    setMode('none');
    await expect(describeLink(f.deps, dave, token)).rejects.toMatchObject({ status: 403, code: 'KYC_NOT_ENABLED' });
    await expect(acceptLink(f.deps, dave, token)).rejects.toMatchObject({ status: 403, code: 'KYC_NOT_ENABLED' });
    expect((await readCustomer(f.deps, f.alice, f.org, card)).card.identity).toBeNull();
    setMode('owners');
    expect((await acceptLink(f.deps, dave, token)).organism).toBe('Kyc Office');
  });

  it('use kept: with the mode owners, staff and an agent work on the cards', async () => {
    expect(await listCustomers(f.deps, f.bob, f.org)).toHaveLength(1);
    expect((await endCustomer(f.deps, agentOf('alice'), f.org, card)).status).toBe('ended');
    expect((await kycOrganismsOf(f.deps, f.alice)).organisms[0]).not.toHaveProperty('oldRecordsOnly');
  });
});

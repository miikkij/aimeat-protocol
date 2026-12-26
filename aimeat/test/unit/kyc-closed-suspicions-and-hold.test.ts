/**
 * @file test/unit/kyc-closed-suspicions-and-hold.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The server has stopped customer due diligence (Jouni, 2026-12-24): the compliance officer, in
 *   person, still reads the suspicions, records a submission and closes a case, and extends the hold of an ended
 *   card within the same limits. An organism with a suspicion and no card is reached too. Nobody else learns
 *   from any answer that a suspicion exists (AMLR art. 73), and nothing new is marked or drafted.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/kyc-closed-suspicions-and-hold.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addAccount, kycFixture, NODE, type KycFixture } from '../helpers/kyc-fixture.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { endCustomer, extendHold, listCustomers, openCustomer, readCustomer } from '../../src/services/kyc/cards.js';
import { assistNarrative, closeSuspicion, listSuspicions, markSuspicion, readSuspicion, submitSuspicion, updateSuspicion } from '../../src/services/kyc/reports.js';
import { kycOrganismsOf } from '../../src/services/kyc/overview.js';
import { listReports } from '../../src/services/kyc/store.js';
import { NOTIF_PREFIX } from '../../src/services/notify.js';
import { onChangeEvent, offChangeEvent, type ChangeEvent } from '../../src/services/event-bus.js';

const SEEN = 'Cash in small notes three days in a row.';
const OFF = { status: 403, code: 'KYC_NOT_ENABLED' };
/** dave has no relation to the private organism, so he meets the answer of an id that names nothing. */
const NO_ORGANISM = [404, 'ORGANISM_NOT_FOUND', 'No such organism.'];
const g = (name: string) => `${name}@${NODE}`;
let f: KycFixture;
let rid = '';
let events: ChangeEvent[] = [];
const hear = (e: ChangeEvent) => { events.push(e); };
const setMode = (mode: string) => { (f.config as { amlMode: string }).amlMode = mode; };
const agentOf = (name: string) => callerFromAuth({ sub: `helper#${name}@${NODE}`, owner: name, roles: ['agent'], scopes: ['compliance:read', 'compliance:write'] }, NODE, f.storage);
const bell = async (name: string) => (await f.storage.listMemory(g(name), { prefix: NOTIF_PREFIX })).length;

/** alice is the officer, bob staff, carol an admin with no named role, dave outside. The suspicion names no card. */
beforeEach(async () => {
  f = await kycFixture();
  const at = new Date().toISOString();
  for (const name of ['carol', 'dave']) await addAccount(f.storage, name, at);
  await f.storage.createMembership({ id: 'm-carol', organismId: f.org, ghii: 'carol', role: 'admin', status: 'active', joinedAt: at } as never);
  rid = (await markSuspicion(f.deps, f.bob, f.org, { observation: SEEN })).id;
  events = [];
  onChangeEvent(hear);
});
afterEach(() => { offChangeEvent(hear); });

describe.each(['none', 'report'])('the mode is %s, a suspicion is open and there is no card', (mode) => {
  beforeEach(() => { setMode(mode); });

  it('the officer in person reads it and records its submission', async () => {
    expect((await listSuspicions(f.deps, f.alice, f.org)).map(r => [r.id, r.status, r.observation])).toEqual([[rid, 'marked', SEEN]]);
    expect(await readSuspicion(f.deps, f.alice, f.org, rid)).toMatchObject({ id: rid, observation: SEEN });
    await submitSuspicion(f.deps, f.alice, f.org, rid, { goamlRef: 'GOAML-1' });
    const after = await readSuspicion(f.deps, f.alice, f.org, rid);
    expect(after).toMatchObject({ status: 'submitted', goamlRef: 'GOAML-1', updatedBy: g('alice') });
    expect(after.retainUntil!.slice(0, 4)).toBe(String(new Date().getUTCFullYear() + 5));
  });

  it('or closes it with the ground; the limits of a decision are the same as before', async () => {
    await expect(closeSuspicion(f.deps, f.alice, f.org, rid, ' ')).rejects.toMatchObject({ status: 400, code: 'INVALID_INPUT' });
    await expect(submitSuspicion(f.deps, f.alice, f.org, rid, { goamlRef: '' })).rejects.toMatchObject({ status: 400, code: 'INVALID_INPUT' });
    await expect(readSuspicion(f.deps, f.alice, f.org, 'r-none')).rejects.toMatchObject({ status: 404, code: 'REPORT_NOT_FOUND' });
    await closeSuspicion(f.deps, f.alice, f.org, rid, 'Explained by the season.');
    expect(await readSuspicion(f.deps, f.alice, f.org, rid)).toMatchObject({ status: 'not-reported', decision: 'Explained by the season.' });
  });

  it('nothing new is marked or drafted, by the officer either', async () => {
    const before = await listReports(f.storage, NODE, f.org);
    for (const act of [
      () => markSuspicion(f.deps, f.alice, f.org, { observation: SEEN }),
      () => updateSuspicion(f.deps, f.alice, f.org, rid, { narrative: 'x' }),
      () => assistNarrative(f.deps, f.alice, f.org, rid),
    ]) await expect(act()).rejects.toMatchObject(OFF);
    expect(await listReports(f.storage, NODE, f.org)).toEqual(before);
  });

  it('everybody else gets the refusal of a place with nothing, word for word, and nothing changes', async () => {
    const empty = await kycFixture({ amlMode: mode } as never);
    const words = (e: { status: number; code: string; message: string }) => [e.status, e.code, e.message];
    const refusal = async (act: () => Promise<unknown>) => words(await act().then(() => { throw new Error('let in'); }, e => e));
    const plain = await refusal(() => listSuspicions(empty.deps, empty.alice, empty.org));
    expect(plain.slice(0, 2)).toEqual([403, 'KYC_NOT_ENABLED']);
    expect(plain[2]).not.toMatch(/suspic|report|card/i);
    for (const who of [f.bob, f.person('carol'), agentOf('alice'), agentOf('bob'), f.person('dave')]) {
      for (const act of [
        () => listSuspicions(f.deps, who, f.org), () => readSuspicion(f.deps, who, f.org, rid), () => readSuspicion(f.deps, who, f.org, 'r-none'),
        () => submitSuspicion(f.deps, who, f.org, rid, { goamlRef: 'X' }), () => closeSuspicion(f.deps, who, f.org, rid, 'x'),
        () => listCustomers(f.deps, who, f.org), () => markSuspicion(f.deps, who, f.org, { observation: SEEN }),
      ]) expect(await refusal(act)).toEqual(who.owner === 'dave' ? NO_ORGANISM : plain);
      for (const o of (await kycOrganismsOf(f.deps, who)).organisms) expect(Object.keys(o).sort()).toEqual(['declared', 'id', 'name', 'role']);
    }
    expect((await readSuspicion(f.deps, f.alice, f.org, rid)).status).toBe('marked');
  });

  it('the officer\'s page opens, with an empty list of cards', async () => {
    expect((await kycOrganismsOf(f.deps, f.alice)).organisms).toEqual([expect.objectContaining({ id: f.org, role: 'officer', oldRecordsOnly: true })]);
    expect(await listCustomers(f.deps, f.alice, f.org)).toEqual([]);
  });

  it('a decision tells nobody but the officers', async () => {
    const bells = await Promise.all(['bob', 'carol', 'dave'].map(bell));
    await submitSuspicion(f.deps, f.alice, f.org, rid, { goamlRef: 'GOAML-1' });
    expect(await Promise.all(['bob', 'carol', 'dave'].map(bell))).toEqual(bells);
    expect([...new Set(events.map(e => e.ownerGaii))]).toEqual([g('alice')]);
    for (const name of ['bob', 'carol', 'dave']) expect(await f.storage.listAccountEvents({ ownerGhii: g(name), limit: 50 })).toEqual([]);
  });
});

describe('an authority asks for a longer hold after the server stopped', () => {
  let card = '';
  const day = (years: number) => { const d = new Date(); d.setUTCFullYear(d.getUTCFullYear() + years); return d.toISOString().slice(0, 10); };
  beforeEach(async () => {
    card = (await openCustomer(f.deps, f.bob, f.org, { kind: 'person', name: 'Erin Example', country: 'FI', pep: 'no' })).id;
    setMode('none');
  });

  it('the officer in person records it on an ended card, and nobody is screened again', async () => {
    await endCustomer(f.deps, f.alice, f.org, card, 'The server stopped.');
    const screened = (await readCustomer(f.deps, f.alice, f.org, card)).card.screening;
    await extendHold(f.deps, f.alice, f.org, card, day(8), 'Request of the Financial Intelligence Unit');
    const after = (await readCustomer(f.deps, f.alice, f.org, card)).card;
    expect(after).toMatchObject({ change: 'hold-extended', retainUntil: day(8), holdBasis: 'Request of the Financial Intelligence Unit' });
    expect(after.screening).toEqual(screened);
  });

  it('with the limits of the normal mode', async () => {
    await expect(extendHold(f.deps, f.alice, f.org, card, day(8), 'Request')).rejects.toMatchObject({ status: 409, code: 'CUSTOMER_NOT_ENDED' });
    await endCustomer(f.deps, f.alice, f.org, card);
    await expect(extendHold(f.deps, f.alice, f.org, card, day(8), ' ')).rejects.toMatchObject({ status: 400, code: 'INVALID_INPUT' });
    for (const until of [day(11), day(4), 'x']) await expect(extendHold(f.deps, f.alice, f.org, card, until, 'Request'), until).rejects.toMatchObject({ status: 400, code: 'INVALID_HOLD' });
    expect((await readCustomer(f.deps, f.alice, f.org, card)).card.change).toBe('ended');
  });

  it('nobody else records it, and they get the same refusal as before', async () => {
    await endCustomer(f.deps, f.alice, f.org, card);
    for (const who of [f.bob, f.person('carol'), agentOf('alice')]) {
      await expect(extendHold(f.deps, who, f.org, card, day(8), 'Request')).rejects.toMatchObject(OFF);
    }
    await expect(extendHold(f.deps, f.person('dave'), f.org, card, day(8), 'Request')).rejects.toMatchObject({ status: NO_ORGANISM[0], code: NO_ORGANISM[1] });
    expect((await readCustomer(f.deps, f.alice, f.org, card)).card.change).toBe('ended');
  });
});

describe('use kept: with the mode owners', () => {
  it('the officer drafts and decides, and staff and agents are told that the case is the officer\'s', async () => {
    await updateSuspicion(f.deps, f.alice, f.org, rid, { narrative: 'Facts in order.' });
    expect((await submitSuspicion(f.deps, f.alice, f.org, rid, { goamlRef: 'GOAML-1' })).narrative).toBe('Facts in order.');
    await expect(listSuspicions(f.deps, f.bob, f.org)).rejects.toMatchObject({ code: 'KYC_NOT_OFFICER' });
    await expect(listSuspicions(f.deps, agentOf('alice'), f.org)).rejects.toMatchObject({ code: 'KYC_OFFICER_IN_PERSON' });
  });
});

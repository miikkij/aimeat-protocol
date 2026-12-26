/**
 * @file test/unit/company-booking-rows-settled.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What becomes of a booker's name in the workspace row (services/company-public/
 *   retention.ts), with the real row service. A row that cannot be settled when the contact's time ends
 *   is found again on a later round, while the contact's own details go at once; one row's error does not
 *   stop the round; the earlier contents kept of an edited row go with the name; and the erasure of the
 *   company owner's account settles the rows too, because nothing leads to them afterwards.
 * @usage cd aimeat && pnpm exec vitest run test/unit/company-booking-rows-settled.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — A row in an organism the owner has left is settled on time; the row that waits is
 *     one the workspace refuses its member (security review portion 79).
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 79).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrganismMembershipRecord } from '../../src/storage/interface.js';
import type { CompanyRecord } from '../../src/models/company-schemas.js';
import { contactMonths, contactsOf, CONTACTS_PREFIX, putContact } from '../../src/services/company-public/booking-store.js';
import { runCompanyBookingRetention } from '../../src/services/company-public/retention.js';
import { bookingCaller, decideBooking, listBookings } from '../../src/services/company-public/booking.js';
import { readSettings, writeSettings } from '../../src/services/company-public/settings.js';
import { serviceNamespaceOf } from '../../src/services/service-records.js';
import { appendRows, type RowCaller } from '../../src/services/workspace-rows/row-service.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { NODE, ORG, WS, ghii, makeRiskWorld, type RiskWorld } from '../helpers/content-risk-world.js';

const BOB = ghii('bob');
const DAY = 86_400_000;
const PAST = new Date(Date.now() - DAY).toISOString();
const START = new Date(Date.now() - 40 * DAY).toISOString();
const AHEAD = new Date(Date.now() + 40 * DAY).toISOString();
const NS = 'shared.inbound';
const at = { organismId: ORG, wsId: WS, space: 'inbound' };
/** Bob, a plain member of alice's workspace, has a company whose bookings land there. */
const company = { id: 'c1', slug: 'shop', name: 'Shop', ownerGhii: BOB } as CompanyRecord;
let w: RiskWorld;

async function booking(id: string, over: { status?: string; removeAfter?: string } = {}): Promise<void> {
  const body = {
    id, title: 'Haircut: Vera Visitor', start: '2026-11-01T09:00', end: '2026-11-01T10:00', timeZone: 'UTC', status: over.status ?? 'confirmed',
    service_id: 's1', service_name: 'Haircut', booker_name: 'Vera Visitor', description: 'Ring twice.', start_at: START, end_at: START, created_at: START,
  };
  await appendRows(w.deps, bookingCaller(company, NODE, 'visitor'), { ...at, rows: [{ rowId: id, occurredAt: START, body }] });
  await putContact(w.storage, BOB, 'c1', id, {
    name: 'Vera Visitor', email: 'vera@example.test', note: 'Ring twice.', locale: 'en', start: START, confirmed_at: START, remove_after: over.removeAfter ?? PAST,
    row: { organism_id: ORG, ws: WS, space: 'inbound' },
  });
}
const row = (id: string) => w.storage.getWorkspaceRow(ORG, WS, NS, id);
const contactRecords = async (): Promise<string> => JSON.stringify(await w.storage.listMemory(serviceNamespaceOf(BOB), { prefix: CONTACTS_PREFIX }));
const membership = (status: 'active' | 'left') => (status === 'active'
  ? w.storage.createMembership({ id: 'm-bob', organismId: ORG, ghii: 'bob', role: 'member', status: 'active', joinedAt: START } as OrganismMembershipRecord)
  : w.storage.deleteMembership('m-bob'));

/** Who may write in the booking space: a plain member, or an admin only. */
const writeRole = (role: 'member' | 'admin') => w.put(ghii('alice'), `organism.${ORG}.w.${WS}.meta.manifest`, {
  manifestVersion: '1', name: 'Notes', kind: 'project', objectTypes: [{ name: 'inbound', namespace: NS, backing: 'rows', writeRole: role }],
});
const setBookingWorkspace = async (): Promise<void> => {
  const settings = await readSettings(w.storage, company);
  await writeSettings(w.storage, company, { ...settings, booking: { ...settings.booking, workspace: { organism_id: ORG, ws: WS, space: 'inbound' } } });
};

beforeEach(async () => { w = await makeRiskWorld(); });
afterEach(() => { vi.restoreAllMocks(); w.close(); });

describe('a row that cannot be settled when the contact\'s time ends', () => {
  it('the contact details go at once, and a later round takes the name out of the row', async () => {
    await booking('bk_1');
    await writeRole('admin');
    expect(await runCompanyBookingRetention(w.deps)).toEqual({ contacts: 1, archived: 0, removed: 0 });
    expect(await contactRecords()).not.toMatch(/vera|Ring twice/i);
    expect([...(await contactsOf(w.storage, BOB, 'c1', START, START)).keys()]).toEqual([]);
    // Nothing is counted twice while the row waits.
    expect(await runCompanyBookingRetention(w.deps)).toEqual({ contacts: 0, archived: 0, removed: 0 });
    expect(JSON.stringify((await row('bk_1'))!.body)).toContain('Vera Visitor');

    await writeRole('member');
    expect(await runCompanyBookingRetention(w.deps)).toEqual({ contacts: 0, archived: 1, removed: 0 });
    expect((await row('bk_1'))!.body).toMatchObject({ status: 'archived', title: 'Haircut' });
    expect(JSON.stringify((await row('bk_1'))!.body)).not.toMatch(/Vera|Ring twice/);
    expect(await contactMonths(w.storage, BOB, 'c1')).toEqual([]);
  });

  it('the names go on time also when the company\'s owner has left the organism', async () => {
    await booking('bk_1');
    await booking('bk_2', { status: 'declined' });
    await booking('bk_ahead', { removeAfter: AHEAD });
    await membership('left');
    expect(await runCompanyBookingRetention(w.deps)).toEqual({ contacts: 2, archived: 1, removed: 1 });
    expect((await row('bk_1'))!.body).toMatchObject({ status: 'archived', title: 'Haircut', service_name: 'Haircut' });
    expect(JSON.stringify(await row('bk_1'))).not.toMatch(/Vera|Ring twice/);
    expect(await row('bk_2')).toBeNull();
    // USE KEPT: a booking whose time has not ended keeps its name and its contact.
    expect(JSON.stringify((await row('bk_ahead'))!.body)).toContain('Vera Visitor');
    expect(await contactRecords()).toContain('vera@example.test');
  });

  it('DENIAL: an owner who has left reads and decides no booking there', async () => {
    await booking('bk_1', { removeAfter: AHEAD });
    await setBookingWorkspace();
    expect((await listBookings(w.deps, company, {}, { inPerson: true })).bookings).toBeDefined();
    await membership('left');
    await expect(listBookings(w.deps, company, {}, { inPerson: true })).rejects.toMatchObject({ code: expect.stringMatching(/NOT_FOUND|DENIED/) });
    await expect(decideBooking(w.deps, company, 'bk_1', 'cancel', null, { inPerson: true, principal: BOB })).rejects.toThrow();
    expect(JSON.stringify((await row('bk_1'))!.body)).toContain('Vera Visitor');
  });

  it('an error on one row does not stop the round for the others', async () => {
    await booking('bk_1');
    await booking('bk_2');
    const read = w.storage.getWorkspaceRow.bind(w.storage);
    vi.spyOn(w.storage, 'getWorkspaceRow').mockImplementation(async (o, ws, ns, id) => { if (id === 'bk_1') throw new Error('disk'); return read(o, ws, ns, id); });
    expect(await runCompanyBookingRetention(w.deps)).toEqual({ contacts: 2, archived: 1, removed: 0 });
    vi.restoreAllMocks();
    expect(JSON.stringify((await row('bk_2'))!.body)).not.toContain('Vera');
    expect(await runCompanyBookingRetention(w.deps)).toEqual({ contacts: 0, archived: 1, removed: 0 });
    expect(JSON.stringify((await row('bk_1'))!.body)).not.toContain('Vera');
  });

  it('a row the owner deleted, and a workspace that is gone, end the entry', async () => {
    await booking('bk_1');
    await w.storage.deleteWorkspaceRow(ORG, WS, NS, 'bk_1');
    await runCompanyBookingRetention(w.deps);
    expect(await contactMonths(w.storage, BOB, 'c1')).toEqual([]);
    await booking('bk_2');
    await w.storage.deleteMemory(ghii('alice'), `organism.${ORG}.w.${WS}.meta.manifest`);
    await runCompanyBookingRetention(w.deps);
    expect(await contactMonths(w.storage, BOB, 'c1')).toEqual([]);
  });
});

describe('the earlier contents kept of an edited booking row', () => {
  it('go when the name goes', async () => {
    await booking('bk_1');
    const alice = { principal: ghii('alice'), identity: ghii('alice'), owner: 'alice', roles: ['owner'], scopes: [] } as unknown as RowCaller;
    await appendRows(w.deps, alice, { ...at, rows: [{ rowId: 'bk_1', occurredAt: START, body: { ...(await row('bk_1'))!.body as object, room: '2' } }] });
    expect(await w.storage.listWorkspaceRowRevisions(ORG, WS, NS, 'bk_1')).toHaveLength(1);
    expect(await runCompanyBookingRetention(w.deps)).toEqual({ contacts: 1, archived: 1, removed: 0 });
    expect(await w.storage.listWorkspaceRowRevisions(ORG, WS, NS, 'bk_1')).toEqual([]);
    expect((await row('bk_1'))!.body).toMatchObject({ status: 'archived', room: '2' });
  });
});

describe('the erasure of the company owner\'s account', () => {
  it('takes the bookers\' names out of the rows in a workspace that lives on', async () => {
    await booking('bk_1', { removeAfter: AHEAD });
    await booking('bk_2', { removeAfter: AHEAD, status: 'declined' });
    await eraseOwner(w.storage, NODE, 'bob', w.config);
    expect(await contactRecords()).toBe('[]');
    expect(await row('bk_2')).toBeNull();
    const left = JSON.stringify(await row('bk_1'));
    expect(left).toContain('archived');
    expect(left).not.toMatch(/Vera|Ring twice/);
    expect(left, 'the erased account is named as the writer').not.toContain('bob');
    expect(await w.storage.listWorkspaceRowRevisions(ORG, WS, NS, 'bk_1')).toEqual([]);
  });
});

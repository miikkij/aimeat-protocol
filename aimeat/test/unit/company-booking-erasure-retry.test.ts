/**
 * @file test/unit/company-booking-erasure-retry.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The erasure step company_bookings when it cannot finish at once (services/owner/erasure.ts,
 *   services/company-public/retention.ts settleBookingsOfOwner). The contact records are the only way to
 *   the rows with the bookers' names, so they stay and the name stays reserved until the operator's retry
 *   (owner/erasure-retry.ts) has taken the names out of the rows. The erased account opens no workspace by
 *   then, and an owner who left the organism earlier opens none at the first run either.
 * @usage cd aimeat && pnpm exec vitest run test/unit/company-booking-erasure-retry.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 79, change prover).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CompanyRecord } from '../../src/models/company-schemas.js';
import { CONTACTS_PREFIX, putContact } from '../../src/services/company-public/booking-store.js';
import { bookingCaller } from '../../src/services/company-public/booking.js';
import type { IncidentEntry } from '../../src/services/security-incident.js';
import { serviceNamespaceOf } from '../../src/services/service-records.js';
import { appendRows } from '../../src/services/workspace-rows/row-service.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { retryReservedName } from '../../src/services/owner/erasure-retry.js';
import { NODE, ORG, ROOT, WS, ghii, makeRiskWorld, type RiskWorld } from '../helpers/content-risk-world.js';

const BOB = ghii('bob');
const NS = 'shared.inbound';
const START = new Date(Date.now() + 5 * 86_400_000).toISOString();
/** Bob, a plain member of alice's workspace, has a company whose bookings land there. */
const company = { id: 'c1', slug: 'shop', name: 'Shop', ownerGhii: BOB } as CompanyRecord;
let w: RiskWorld;

async function booking(id: string, status = 'confirmed'): Promise<void> {
  const body = { id, title: 'Haircut: Vera Visitor', status, service_name: 'Haircut', booker_name: 'Vera Visitor', description: 'Ring twice.', start_at: START, end_at: START };
  await appendRows(w.deps, bookingCaller(company, NODE, 'visitor'), { organismId: ORG, wsId: WS, space: 'inbound', rows: [{ rowId: id, occurredAt: START, body }] });
  await putContact(w.storage, BOB, 'c1', id, {
    name: 'Vera Visitor', email: 'vera@example.test', note: 'Ring twice.', locale: 'en', start: START, confirmed_at: START, remove_after: START, row: { organism_id: ORG, ws: WS, space: 'inbound' },
  });
}
const row = (id: string) => w.storage.getWorkspaceRow(ORG, WS, NS, id);
const contacts = () => w.storage.listMemory(serviceNamespaceOf(BOB), { prefix: CONTACTS_PREFIX });
const erase = () => eraseOwner(w.storage, NODE, 'bob', w.config);
const retry = () => retryReservedName(w.storage, w.config, { id: 'bob' } as IncidentEntry);
/** The next call that `match` accepts fails once, as a store that does not answer. */
function failOnce(method: 'listMemory' | 'getWorkspaceRow', match: (...args: unknown[]) => boolean): void {
  const real = (w.storage[method] as (...a: unknown[]) => Promise<unknown>).bind(w.storage);
  let failed = false;
  vi.spyOn(w.storage, method).mockImplementation((async (...args: unknown[]) => {
    if (!failed && match(...args)) { failed = true; throw new Error('the store did not answer'); }
    return real(...args);
  }) as never);
}
async function nobodyIsLeftInTheRows(): Promise<void> {
  expect(await row('bk_2'), 'a declined booking is removed').toBeNull();
  const left = JSON.stringify(await row('bk_1'));
  expect(left).toContain('archived');
  expect(left).toContain('Haircut');
  expect(left).not.toMatch(/Vera|Ring twice|bob/);
  expect(await contacts()).toEqual([]);
}

beforeEach(async () => { w = await makeRiskWorld(); await booking('bk_1'); await booking('bk_2', 'declined'); });
afterEach(() => { vi.restoreAllMocks(); w.close(); });

describe('the erasure of a company owner whose bookings could not be settled at once', () => {
  it.each([
    ['the contact records were not read', () => failOnce('listMemory', (_o, q) => (q as { prefix?: string } | undefined)?.prefix === CONTACTS_PREFIX)],
    ['a row was not read', () => failOnce('getWorkspaceRow', (_o, _w, _n, id) => id === 'bk_1')],
  ])('%s: the name stays reserved, and the retry finishes the rows before it is free', async (_what, fail) => {
    fail();
    expect((await erase()).nameReservedFor).toEqual(['company_bookings']);
    expect(await contacts(), 'the records that lead to the rows').toHaveLength(1);
    expect(await w.storage.getOwner('bob')).toMatchObject({ disabledBy: 'erasure' });

    expect(await retry()).toMatch(/the name is free/);
    expect(await w.storage.getOwner('bob')).toBeNull();
    await nobodyIsLeftInTheRows();
  });

  it('a retry that fails too keeps the name and the records for the next one', async () => {
    failOnce('getWorkspaceRow', (_o, _w, _n, id) => id === 'bk_1');
    await erase();
    vi.restoreAllMocks();
    failOnce('getWorkspaceRow', (_o, _w, _n, id) => id === 'bk_1');
    expect(await retry()).toMatch(/company_bookings/);
    expect(await contacts()).toHaveLength(1);
    expect(await retry()).toMatch(/the name is free/);
    await nobodyIsLeftInTheRows();
  });
});

describe('the erasure of a company owner who opens the booking workspace no more', () => {
  it('takes the names out of the rows of an organism the owner left', async () => {
    await w.storage.deleteMembership('m-bob');
    expect((await erase()).nameReservedFor ?? []).toEqual([]);
    await nobodyIsLeftInTheRows();
  });

  it('and out of the rows of a space the workspace does not name any more', async () => {
    await w.put(ghii('alice'), `${ROOT}.meta.manifest`, { manifestVersion: '1', name: 'Notes', kind: 'project', objectTypes: [{ name: 'notes', namespace: 'shared.notes', kind: 'document', writeRole: 'member' }] });
    expect((await erase()).nameReservedFor ?? []).toEqual([]);
    await nobodyIsLeftInTheRows();
  });

  it('a booking whose row is gone holds nothing up', async () => {
    await w.storage.deleteWorkspaceRow(ORG, WS, NS, 'bk_1');
    expect((await erase()).nameReservedFor ?? []).toEqual([]);
    expect(await contacts()).toEqual([]);
    expect(await row('bk_1')).toBeNull();
  });
});

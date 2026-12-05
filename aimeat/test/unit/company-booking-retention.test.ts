/**
 * @file test/unit/company-booking-retention.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How a booking goes stale (services/company-public/retention.ts and booking-store.ts),
 *   against in-memory SQLite, with the row service replaced by a recorder so the test states what the
 *   job asks of it. A request nobody confirmed answers nothing after its time and only once before
 *   it; a contact past its retention time is removed, a booking that took place is archived without
 *   the booker's name and note, and a declined one is removed with its row; a contact still inside
 *   its time and its row stay; another company's records are left alone by a company's delete.
 * @usage cd aimeat && pnpm exec vitest run test/unit/company-booking-retention.test.ts
 * @version-history
 *   2026-12-05 — Initial (wish-yrityksen-julkinen-agentti-ja-ajanvaraus).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const rowsByid = new Map<string, { occurredAt: string; body: Record<string, unknown> }>();
const appended: Array<{ rowId: string; body: Record<string, unknown>; principal: string }> = [];
const deleted: string[] = [];
class FakeRowError extends Error { constructor(public code: string, public statusCode: number, message: string) { super(message); } }
vi.mock('../../src/services/workspace-rows/row-service.js', () => ({
  WorkspaceRowError: FakeRowError,
  readRow: async (_d: unknown, _c: unknown, _o: string, _w: string, _s: string, rowId: string) => {
    const row = rowsByid.get(rowId);
    if (!row) throw new FakeRowError('NOT_FOUND', 404, 'no row');
    return { rowId, ...row };
  },
  appendRows: async (_d: unknown, caller: { principal: string }, input: { rows: Array<{ rowId: string; body: Record<string, unknown> }> }) => {
    for (const r of input.rows) { appended.push({ rowId: r.rowId, body: r.body, principal: caller.principal }); rowsByid.set(r.rowId, { occurredAt: 'x', body: r.body }); }
    return { written: input.rows.length, rowIds: input.rows.map(r => r.rowId), namespace: 'company.bookings', pruned: 0, revisionsKept: [] };
  },
  deleteRow: async (_d: unknown, _c: unknown, _o: string, _w: string, _s: string, rowId: string) => { deleted.push(rowId); rowsByid.delete(rowId); },
  readRows: async () => ({ rows: [], namespace: 'company.bookings', space: 'bookings', cursor: null, indexed: [] }),
}));

const { SqliteStorage } = await import('../../src/storage/providers/sqlite/index.js');
const { runCompanyBookingRetention } = await import('../../src/services/company-public/retention.js');
const store = await import('../../src/services/company-public/booking-store.js');
const { removeCompanyPublicData } = await import('../../src/services/company-public/manage.js');
const { writeSettings, readSettings, DEFAULT_SETTINGS } = await import('../../src/services/company-public/settings.js');
const { serviceNamespaceOf } = await import('../../src/services/service-records.js');
import type { AimeatConfig } from '../../src/config.js';

const NODE = 'test-node';
const ALICE = `alice@${NODE}`;
const DAY = 86_400_000;
const ROW = { organism_id: 'org1', ws: 'ws1', space: 'bookings' };
const config = { nodeId: NODE } as AimeatConfig;
const at = (msFromNow: number) => new Date(Date.now() + msFromNow).toISOString();
const contact = (start: string, removeAfter: string) => ({ name: 'Bob Booker', email: 'bob@example.test', note: 'Ring twice.', locale: 'en', start, confirmed_at: at(-40 * DAY), remove_after: removeAfter, row: ROW });
const rowOf = (id: string, status: string) => ({ occurredAt: at(-35 * DAY), body: { id, title: 'Haircut: Bob Booker', booker_name: 'Bob Booker', description: 'Ring twice.', status, service_id: 'haircut', service_name: 'Haircut', start_at: at(-35 * DAY) } });

describe('a booking going stale', () => {
  let storage: InstanceType<typeof SqliteStorage>;
  beforeEach(() => { storage = new SqliteStorage(':memory:'); rowsByid.clear(); appended.length = 0; deleted.length = 0; });
  afterEach(() => { storage.close(); });

  it('a request nobody confirmed answers once inside its time and never after it', async () => {
    const token = store.newLinkToken();
    const pending = { company_id: 'c1', slug: 's', owner_ghii: ALICE, service_id: 'haircut', service_name: 'Haircut', start: at(DAY), end: at(DAY + 3_600_000), local_start: '2026-06-08T09:00:00', local_end: '2026-06-08T10:00:00', time_zone: 'UTC', name: 'Bob', email: 'bob@example.test', note: null, locale: 'en', created_at: at(0) };
    await store.putPending(token, pending, Date.now() + 60_000);
    expect((await store.getPending(token))?.email).toBe('bob@example.test');
    expect(await store.getPending(token, Date.now() + 61_000)).toBeNull();
    expect(await store.getPending('not a token')).toBeNull();
    expect(await store.getPending(store.newLinkToken())).toBeNull();
    expect((await store.takePending(token))?.name).toBe('Bob');
    expect(await store.takePending(token)).toBeNull();
    expect(await store.getPending(token)).toBeNull();
    const late = store.newLinkToken();
    await store.putPending(late, pending, Date.now() - 1);
    expect(await store.takePending(late)).toBeNull();
  });

  it('the per-email limit refuses the sixth request and gives the company its count back', async () => {
    for (let i = 0; i < store.EMAIL_REQUESTS_PER_DAY; i++) await store.takeRequestSlot('c-limit', 'Carol@Example.test');
    await expect(store.takeRequestSlot('c-limit', 'carol@example.test')).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS', status: 429 });
    await expect(store.takeRequestSlot('c-limit', 'dave@example.test')).resolves.toBeUndefined();
  });

  it('archives a booking that took place, removes a declined one, and leaves one inside its time alone', async () => {
    const start = at(-35 * DAY);
    await store.putContact(storage, ALICE, 'c1', 'bk_past', contact(start, at(-DAY)));
    await store.putContact(storage, ALICE, 'c1', 'bk_declined', contact(start, at(-DAY)));
    await store.putContact(storage, ALICE, 'c1', 'bk_kept', contact(start, at(10 * DAY)));
    await store.putContact(storage, ALICE, 'c1', 'bk_norow', contact(start, at(-DAY)));
    rowsByid.set('bk_past', rowOf('bk_past', 'confirmed'));
    rowsByid.set('bk_declined', rowOf('bk_declined', 'declined'));
    rowsByid.set('bk_kept', rowOf('bk_kept', 'confirmed'));

    const done = await runCompanyBookingRetention({ storage, config });
    expect(done).toEqual({ contacts: 3, archived: 1, removed: 1 });

    const left = await store.contactsOf(storage, ALICE, 'c1', start, start);
    expect([...left.keys()]).toEqual(['bk_kept']);
    expect(deleted).toEqual(['bk_declined']);
    expect(appended).toHaveLength(1);
    const archived = appended[0]!;
    expect(archived.rowId).toBe('bk_past');
    expect(archived.principal).toBe(`receiver:alice/company-booking@${NODE}`);
    expect(archived.body).toMatchObject({ status: 'archived', title: 'Haircut', service_id: 'haircut' });
    expect(JSON.stringify(archived.body)).not.toContain('Bob');
    expect(JSON.stringify(archived.body)).not.toContain('Ring twice');
    expect(rowsByid.get('bk_kept')!.body.booker_name).toBe('Bob Booker');

    // A second round finds nothing to do, and the month record with one contact left is still there.
    expect(await runCompanyBookingRetention({ storage, config })).toEqual({ contacts: 0, archived: 0, removed: 0 });
    expect(await store.contactMonths(storage, ALICE, 'c1')).toEqual([start.slice(0, 7)]);
  });

  it('removes an emptied month record, and no memory route\'s namespace ever held a contact', async () => {
    const start = at(-35 * DAY);
    await store.putContact(storage, ALICE, 'c2', 'bk_only', contact(start, at(-DAY)));
    expect(await storage.getMemory(ALICE, `${store.CONTACTS_PREFIX}c2.${start.slice(0, 7)}`)).toBeNull();
    expect(await storage.getMemory(serviceNamespaceOf(ALICE), `${store.CONTACTS_PREFIX}c2.${start.slice(0, 7)}`)).not.toBeNull();
    await runCompanyBookingRetention({ storage, config });
    expect(await store.contactMonths(storage, ALICE, 'c2')).toEqual([]);
  });

  it('deleting a company removes its facts record, settings and contacts, and leaves another company\'s', async () => {
    const start = at(DAY);
    for (const id of ['c3', 'c4']) {
      await store.putContact(storage, ALICE, id, `bk_${id}`, contact(start, at(40 * DAY)));
      await writeSettings(storage, { id, ownerGhii: ALICE }, { ...DEFAULT_SETTINGS, booking: { ...DEFAULT_SETTINGS.booking, approval: 'owner' }, updated_at: at(0) });
      await storage.setMemory({ key: `company.public.slug-${id}`, ownerGaii: ALICE, value: { kind: 'company.public' }, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: at(0), updatedAt: at(0) });
    }
    await removeCompanyPublicData(storage, { id: 'c3', slug: 'slug-c3', ownerGhii: ALICE });
    expect(await store.contactMonths(storage, ALICE, 'c3')).toEqual([]);
    expect((await readSettings(storage, { id: 'c3', ownerGhii: ALICE })).booking.approval).toBe('auto');
    expect(await storage.getMemory(ALICE, 'company.public.slug-c3')).toBeNull();
    expect(await store.contactMonths(storage, ALICE, 'c4')).toHaveLength(1);
    expect((await readSettings(storage, { id: 'c4', ownerGhii: ALICE })).booking.approval).toBe('owner');
    expect(await storage.getMemory(ALICE, 'company.public.slug-c4')).not.toBeNull();
  });
});

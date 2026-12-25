/**
 * @file src/services/company-public/retention.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How a booking goes stale, run by the scheduled job core:company-booking-retention.
 *
 *   - A request nobody confirmed never became a row: the one-time store deletes it when its time runs
 *     out (services/ephemeral-claims.ts), so this job has nothing to do for it.
 *   - A booking that took place is ARCHIVED when its contact's retention time has passed
 *     (features.company_booking_contact_days after the booked time): the booker's name, email and note
 *     are removed, and the row stays as `archived` with its service and time, until the row space's own
 *     retention removes it.
 *   - A booking that was declined or cancelled is REMOVED a week after the decision: its contact and
 *     its row.
 *
 *   The contact entry drives both: it carries `remove_after` and the row space its row was written to
 *   (./booking-store.ts), so a company that changed its booking workspace still has its old rows
 *   cleaned. The row is changed through the row service on the receiver path, as it was written.
 * @structure runCompanyBookingRetention
 * @usage const done = await runCompanyBookingRetention({ storage, config });
 * @version-history
 *   2026-12-25 — The contact records are read in pages by the last row read (security review portion 59,
 *     F-bc9dc1a667).
 *   2026-12-23 — A booking held for its content risk marks is settled by its own state: its body was read as
 *     empty, so a declined one stayed and one that took place lost its service and times. The check of the
 *     archived words ends the hold (security review portion 41).
 *   2026-12-13 — The row is settled with bookingCaller's 'retention', so a lead's place stop does not keep a
 *     booker's name past its time (round 2 of F-2bbf6fb531).
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-julkinen-agentti-ja-ajanvaraus).
 */
import { ownerOfServiceNamespace, SERVICE_NAMESPACE_PREFIX } from '../service-records.js';
import { logger } from '../../utils/logger.js';
import { readerForCaller } from '../classification/reader.js';
import { appendRows, deleteRow, readRow, WorkspaceRowError } from '../workspace-rows/row-service.js';
import type { CompanyPublicDeps } from './facts.js';
import { bookingCaller, wholeBody } from './booking.js';
import { contentRiskAfterWrite, contentRiskTextOf } from '../content/risk-intake.js';
import { CONTACTS_PREFIX, pruneContacts, type BookingRowRef } from './booking-store.js';

export interface BookingRetentionResult { contacts: number; archived: number; removed: number }

/** Archive or remove the row of one booking whose contact has just been removed. */
async function settleRow(deps: CompanyPublicDeps, ownerGhii: string, ref: BookingRowRef, bookingId: string, at: string): Promise<'archived' | 'removed' | 'none'> {
  const rowDeps = { storage: deps.storage, config: deps.config };
  // The node's own removal of a booker's name: a place stop does not hold it, as it did not before
  // the stop held booking writes (RowCaller.passesPlaceStop, 2026-12-13).
  const caller = bookingCaller({ ownerGhii }, deps.config.nodeId, 'retention');
  const reader = readerForCaller(rowDeps, { gaii: caller.principal, owner: caller.owner, roles: ['receiver'], scopes: [] });
  try {
    const row = await readRow(rowDeps, caller, ref.organism_id, ref.ws, ref.space, bookingId, reader);
    const body = await wholeBody(deps, ref, row);
    if (body.status === 'declined' || body.status === 'cancelled') {
      await deleteRow(rowDeps, caller, ref.organism_id, ref.ws, ref.space, bookingId);
      return 'removed';
    }
    // The name was in three fields: the title, booker_name and the booker's own note.
    const kept = Object.fromEntries(Object.entries(body).filter(([field]) => field !== 'booker_name' && field !== 'description'));
    const archived = { ...kept, title: typeof body.service_name === 'string' ? body.service_name : 'Booking', status: 'archived', archived_at: at };
    const out = await appendRows(rowDeps, caller, {
      organismId: ref.organism_id, wsId: ref.ws, space: ref.space, rows: [{ rowId: bookingId, occurredAt: row.occurredAt, body: archived }],
    });
    // The visitor's words are gone, so what was marked or held for them is checked again on what is left.
    contentRiskAfterWrite(rowDeps, { kind: 'row', org: ref.organism_id, ws: ref.ws, space: out.namespace, id: bookingId }, { point: 'intake', text: contentRiskTextOf(archived) });
    return 'archived';
  } catch (err) {
    // A row the owner already deleted, or a workspace the owner left: the contact is gone either way.
    if (err instanceof WorkspaceRowError) {
      if (err.code !== 'NOT_FOUND') logger.warn('company booking retention: a booking row was not settled', { booking: bookingId, code: err.code });
      return 'none';
    }
    throw err;
  }
}

/** One round over every company's contact records on this node. */
export async function runCompanyBookingRetention(deps: CompanyPublicDeps, now: Date = new Date()): Promise<BookingRetentionResult> {
  const result: BookingRetentionResult = { contacts: 0, archived: 0, removed: 0 };
  const at = now.toISOString();
  const records: Array<{ ownerGhii: string; companyId: string; month: string }> = [];
  for (let after: { key: string; ownerGaii: string } | undefined; ;) {
    const { items } = await deps.storage.listAllMemoryMeta({ prefix: CONTACTS_PREFIX, ownerPrefix: SERVICE_NAMESPACE_PREFIX, limit: 500, after, excludeVersionRows: true });
    for (const row of items) {
      const ownerGhii = ownerOfServiceNamespace(row.ownerGaii);
      const rest = row.key.startsWith(CONTACTS_PREFIX) ? row.key.slice(CONTACTS_PREFIX.length) : '';
      const dot = rest.lastIndexOf('.');
      if (ownerGhii && dot > 0) records.push({ ownerGhii, companyId: rest.slice(0, dot), month: rest.slice(dot + 1) });
    }
    if (items.length < 500) break;
    after = items.at(-1);
  }
  for (const rec of records) {
    const gone = await pruneContacts(deps.storage, rec.ownerGhii, rec.companyId, rec.month, at);
    for (const entry of gone) {
      result.contacts += 1;
      const settled = entry.row ? await settleRow(deps, rec.ownerGhii, entry.row, entry.id, at) : 'none';
      if (settled === 'archived') result.archived += 1;
      if (settled === 'removed') result.removed += 1;
    }
  }
  return result;
}

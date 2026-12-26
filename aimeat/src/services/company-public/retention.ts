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
 *
 *   THE ENTRY IS THE ONLY WAY TO THE ROW, so it goes after the row is settled. While the row cannot be
 *   (the owner may not write in the workspace now, a quota or a rule refuses the write, the store
 *   fails), the entry loses the name, the email and the note at once and keeps where the row is, and
 *   every later round tries the row again. The earlier contents kept of an archived row go with the name.
 *
 *   A DECISION TAKES TURNS WITH THE JOB. Each booking is settled under the company's lock, which the owner's
 *   decision holds too (./booking.ts decideBooking): both read the row and write it whole, so the later of
 *   two side by side put the booker's name back.
 *
 *   THE OWNER HAS LEFT THE ORGANISM: the row service opens nothing for them, and the booker's time still
 *   ends. The node then settles the row itself, as it does when the account is erased. Nothing else passes
 *   this way: the owner reads and decides no booking there until they are a member again.
 *
 *   THE OWNER'S ACCOUNT IS ERASED: settleBookingsOfOwner settles every booking of theirs, whatever its
 *   time. Nobody is left afterwards who could take a booker's name out of a workspace that lives on, so it
 *   is the node's own removal, past the row service: the owner may have left the organism long ago, and at
 *   a retry of the erasure (owner/erasure-retry.ts) their account opens no workspace. It finishes every
 *   row or throws, and the caller then keeps the records for the next run (services/owner/erasure.ts).
 * @structure runCompanyBookingRetention · settleBookingsOfOwner
 * @usage const done = await runCompanyBookingRetention({ storage, config });
 * @version-history
 *   2026-12-26 — A row in an organism the owner has left is settled on time too, by the node itself
 *     (security review portion 79).
 *   2026-12-26 — The erasure of the owner's account settles the rows itself, with no membership asked, and an
 *     error ends it instead of leaving a row behind; a booking is settled under the company's lock
 *     (security review portion 79, change prover).
 *   2026-12-26 — The row is settled before its entry goes, a row that could not be is tried again, one row's
 *     error does not end the round, an archived row keeps no earlier contents, and the erasure of the
 *     owner's account settles their bookings (security review portion 79).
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
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { readerForCaller } from '../classification/reader.js';
import { appendRows, deleteRow, readRow, WorkspaceRowError } from '../workspace-rows/row-service.js';
import { columnsForBody, resolveRowSpace, type RowObjectType } from '../workspace-rows/row-space.js';
import { isRowBackedSpace } from '../place/meta-read.js';
import { readWorkspaceManifest } from '../workspace/meta.js';
import { dropWorkspaceRiskEntry } from '../content/risk-keys.js';
import { emitChange } from '../event-bus.js';
import type { CompanyPublicDeps } from './facts.js';
import { bookingCaller, wholeBody } from './booking.js';
import { contentRiskAfterWrite, contentRiskTextOf } from '../content/risk-intake.js';
import { clearContact, CONTACTS_PREFIX, monthContacts, withCompanyLock, type BookingContact, type BookingRowRef } from './booking-store.js';

export interface BookingRetentionResult { contacts: number; archived: number; removed: number }

/**
 * Whether the row is still stored, asked past the row service: it answers NOT_FOUND both for a row the
 * owner deleted and for an organism the owner has left, and only the first one ends the entry.
 */
async function rowStands(deps: CompanyPublicDeps, ref: BookingRowRef, bookingId: string): Promise<boolean> {
  if (!(await deps.storage.getOrganism(ref.organism_id))) return false;
  const manifest = await readWorkspaceManifest(deps.storage, ref.organism_id, ref.ws, deps.config.nodeId);
  if (!manifest) return false;
  const { namespace } = resolveRowSpace(manifest.objectTypes as RowObjectType[] | undefined, ref.space);
  return (await deps.storage.getWorkspaceRow(ref.organism_id, ref.ws, namespace, bookingId)) !== null;
}

/** A booking's row without its booker: the name was in three fields, the title, booker_name and the booker's own note. */
function archivedBody(body: Record<string, unknown>, at: string): Record<string, unknown> {
  const kept = Object.fromEntries(Object.entries(body).filter(([field]) => field !== 'booker_name' && field !== 'description'));
  return { ...kept, title: typeof body.service_name === 'string' ? body.service_name : 'Booking', status: 'archived', archived_at: at };
}

/** Whether a decision ended the booking, so its row is removed and not archived. */
const ended = (body: Record<string, unknown>): boolean => body.status === 'declined' || body.status === 'cancelled';

/** Whether the account is an active member of the organism its booking row is in. A question the store does not answer counts as yes: the next round asks again. */
const isStillMember = async (deps: CompanyPublicDeps, organismId: string, ownerGhii: string): Promise<boolean> =>
  deps.storage.getMembership(organismId, localAccountName(ownerGhii)).then(m => m?.status === 'active', () => true);

/**
 * Archive or remove the row of one booking as the node, for an account that is being erased or that is no
 * longer a member of the organism the row is in. The row is
 * looked for in every row space of its workspace by the booking's own id, so a space that was renamed or
 * taken out of the manifest hides none. Throws when the store does not answer.
 */
async function settleRowAsNode(deps: CompanyPublicDeps, ref: BookingRowRef, bookingId: string, at: string): Promise<'archived' | 'removed' | 'none'> {
  const { storage, config } = deps;
  const { organism_id: org, ws } = ref;
  let settled: 'archived' | 'removed' | 'none' = 'none';
  for (const { namespace } of await storage.workspaceRowStats(org, ws)) {
    const row = await storage.getWorkspaceRow(org, ws, namespace, bookingId);
    if (!row) continue;
    if (ended(row.body)) {
      await storage.deleteWorkspaceRow(org, ws, namespace, bookingId);
      await dropWorkspaceRiskEntry(storage, config.nodeId, org, ws, `row:${namespace}:${bookingId}`);
      settled = 'removed';
    } else {
      const body = archivedBody(row.body, at);
      const types = ((await readWorkspaceManifest(storage, org, ws, config.nodeId))?.objectTypes ?? []) as RowObjectType[];
      // The columns a space indexes can hold the name too; a space the workspace does not name any more indexes none.
      const indexed = types.some(t => isRowBackedSpace(t) && (t.namespace ?? t.name) === namespace) ? resolveRowSpace(types, namespace) : { indexOn: [] };
      await storage.appendWorkspaceRows([{ ...row, ...columnsForBody(indexed, body), body, bytes: Buffer.byteLength(JSON.stringify(body), 'utf8'), updatedAt: at }]);
      contentRiskAfterWrite({ storage, config }, { kind: 'row', org, ws, space: namespace, id: bookingId }, { point: 'intake', text: contentRiskTextOf(body) });
      settled = 'archived';
    }
    await storage.deleteWorkspaceRowRevisions(org, ws, namespace, bookingId);
  }
  if (settled !== 'none') emitChange('organisms', undefined);
  return settled;
}

/** Archive or remove the row of one booking. `none`: there is no row. `waits`: there may be one, and it was not settled. */
async function settleRow(deps: CompanyPublicDeps, ownerGhii: string, ref: BookingRowRef, bookingId: string, at: string): Promise<'archived' | 'removed' | 'none' | 'waits'> {
  const rowDeps = { storage: deps.storage, config: deps.config };
  // The node's own removal of a booker's name: a place stop does not hold it, as it did not before
  // the stop held booking writes (RowCaller.passesPlaceStop, 2026-12-13).
  const caller = bookingCaller({ ownerGhii }, deps.config.nodeId, 'retention');
  const reader = readerForCaller(rowDeps, { gaii: caller.principal, owner: caller.owner, roles: ['receiver'], scopes: [] });
  try {
    const row = await readRow(rowDeps, caller, ref.organism_id, ref.ws, ref.space, bookingId, reader);
    const body = await wholeBody(deps, ref, row);
    if (ended(body)) {
      await deleteRow(rowDeps, caller, ref.organism_id, ref.ws, ref.space, bookingId);
      return 'removed';
    }
    const archived = archivedBody(body, at);
    const out = await appendRows(rowDeps, caller, {
      organismId: ref.organism_id, wsId: ref.ws, space: ref.space, rows: [{ rowId: bookingId, occurredAt: row.occurredAt, body: archived }],
    });
    // The write kept the row as it was before, with the name, when a member had edited it last.
    await deps.storage.deleteWorkspaceRowRevisions(ref.organism_id, ref.ws, out.namespace, bookingId);
    // The visitor's words are gone, so what was marked or held for them is checked again on what is left.
    contentRiskAfterWrite(rowDeps, { kind: 'row', org: ref.organism_id, ws: ref.ws, space: out.namespace, id: bookingId }, { point: 'intake', text: contentRiskTextOf(archived) });
    return 'archived';
  } catch (err) {
    // A question the store does not answer counts as a row that stands: the next round asks again.
    const stands = (): Promise<boolean> => rowStands(deps, ref, bookingId).catch((e: unknown) => {
      logger.warn('company booking retention: it is not known whether a booking row is still stored', { booking: bookingId, error: String(e) });
      return true;
    });
    let failed: unknown = err;
    if (err instanceof WorkspaceRowError) {
      if ((err.code === 'NOT_FOUND' || err.code === 'WS_NOT_FOUND') && !(await stands())) return 'none';
      if (!(await isStillMember(deps, ref.organism_id, ownerGhii))) {
        try { return await settleRowAsNode(deps, ref, bookingId, at); } catch (e) { failed = e; }
      }
    }
    // Every hour until it succeeds, so the log names the booking and the reason and no person.
    logger.warn('company booking retention: a booking row was not settled, and the next round tries it again', {
      booking: bookingId, ...(failed instanceof WorkspaceRowError ? { code: failed.code } : { error: String(failed) }),
    });
    return 'waits';
  }
}

/** One contact record: its account, its company and the month of the booked times. */
interface ContactRecordRef { ownerGhii: string; companyId: string; month: string }

/** Settle the row of one entry, then end the entry (./booking-store.ts clearContact). `asNode`: for an account that is being erased. */
async function settleContact(deps: CompanyPublicDeps, rec: ContactRecordRef, id: string, contact: BookingContact, at: string, result: BookingRetentionResult, asNode = false): Promise<void> {
  const settled = !contact.row ? 'none' : asNode ? await settleRowAsNode(deps, contact.row, id, at) : await settleRow(deps, rec.ownerGhii, contact.row, id, at);
  await clearContact(deps.storage, rec.ownerGhii, rec.companyId, rec.month, id, settled === 'waits' ? { settled: false, at } : { settled: true });
  // Counted when the person's details went, which for a row that waited was an earlier round.
  if (!contact.cleared_at) result.contacts += 1;
  if (settled === 'archived') result.archived += 1;
  if (settled === 'removed') result.removed += 1;
}

/**
 * Settle every booking whose contact the owner's service records hold, whatever its time: the owner's
 * account is being erased. Answers how many contacts went, each with its row settled. An error of the store
 * ends it, and the records of the bookings that are left must stay: they are the only way to those rows.
 */
export async function settleBookingsOfOwner(deps: CompanyPublicDeps, ownerGhii: string, now: Date = new Date()): Promise<BookingRetentionResult> {
  const result: BookingRetentionResult = { contacts: 0, archived: 0, removed: 0 };
  const rows = await deps.storage.listMemory(`${SERVICE_NAMESPACE_PREFIX}${ownerGhii}`, { prefix: CONTACTS_PREFIX });
  for (const row of rows) {
    const ref = refOfKey(row.key);
    if (!ref) continue;
    const rec = { ownerGhii, ...ref };
    for (const [id, contact] of await monthContacts(deps.storage, ownerGhii, rec.companyId, rec.month)) await settleContact(deps, rec, id, contact, now.toISOString(), result, true);
  }
  return result;
}

/** The company and the month a contact record's key names. */
function refOfKey(key: string): { companyId: string; month: string } | null {
  const rest = key.startsWith(CONTACTS_PREFIX) ? key.slice(CONTACTS_PREFIX.length) : '';
  const dot = rest.lastIndexOf('.');
  return dot > 0 ? { companyId: rest.slice(0, dot), month: rest.slice(dot + 1) } : null;
}

/** One round over every company's contact records on this node. */
export async function runCompanyBookingRetention(deps: CompanyPublicDeps, now: Date = new Date()): Promise<BookingRetentionResult> {
  const result: BookingRetentionResult = { contacts: 0, archived: 0, removed: 0 };
  const at = now.toISOString();
  const records: ContactRecordRef[] = [];
  for (let after: { key: string; ownerGaii: string } | undefined; ;) {
    const { items } = await deps.storage.listAllMemoryMeta({ prefix: CONTACTS_PREFIX, ownerPrefix: SERVICE_NAMESPACE_PREFIX, limit: 500, after, excludeVersionRows: true });
    for (const row of items) {
      const ownerGhii = ownerOfServiceNamespace(row.ownerGaii);
      const ref = refOfKey(row.key);
      if (ownerGhii && ref) records.push({ ownerGhii, ...ref });
    }
    if (items.length < 500) break;
    after = items.at(-1);
  }
  for (const rec of records) {
    try {
      const due = (contact: BookingContact | undefined): contact is BookingContact => typeof contact?.remove_after === 'string' && contact.remove_after <= at;
      for (const [id, listed] of await monthContacts(deps.storage, rec.ownerGhii, rec.companyId, rec.month)) {
        if (!due(listed)) continue;
        // One turn with the owner's decision, and the contact as it is inside it: a decision can have given it more time.
        await withCompanyLock(rec.companyId, async () => {
          const contact = new Map(await monthContacts(deps.storage, rec.ownerGhii, rec.companyId, rec.month)).get(id);
          if (due(contact)) await settleContact(deps, rec, id, contact, at, result);
        });
      }
    } catch (err) {
      // One company's record that cannot be read or written stays for the next round; the others go on.
      logger.warn('company booking retention: a contact record was not finished', { company: rec.companyId, month: rec.month, error: String(err) });
    }
  }
  return result;
}

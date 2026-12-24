/**
 * @file src/services/company-public/booking-store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a booking keeps outside the workspace row: the request that waits for its email
 *   link, the request limits, the short lock that puts two confirmations of one company in order, and
 *   the bookers' contact details.
 *
 *   A REQUEST THAT WAITS IS A ONE-TIME VALUE (services/ephemeral-claims.ts oneTimeStore). The link's
 *   token is the value: the row's id is a hash of it and the payload, the booker's name and email
 *   included, is sealed under a key derived from it. Nothing is written into any account's namespace
 *   before the link is opened, a request nobody confirms is deleted by that store's own sweep, and
 *   the first use takes the request out, so a second use finds nothing.
 *
 *   CONTACT DETAILS ARE THE OWNER'S ALONE. The booker's name and email are kept in the company
 *   owner's service namespace (services/service-records.ts), one record per company and month of the
 *   booked time, prefix `company-bookings.`. No memory route reads that namespace, the workspace row
 *   holds no email, and GET /v1/companies/:id/bookings (company:read) is the one read. An entry leaves
 *   when its `remove_after` has passed (./retention.ts); the account's export carries the records and
 *   the account's erasure removes them.
 * @structure PendingBooking · BookingContact · LINK_TOKEN_RE · newLinkToken · putPending · getPending ·
 *   takePending · takeRequestSlot · withCompanyLock · putContact · removeContact · contactsOf ·
 *   contactMonths · pruneContacts · deleteCompanyContacts · CONTACTS_PREFIX
 * @usage const token = newLinkToken(); await putPending(token, pending, expiresAtMs);
 * @version-history
 *   2026-12-24 — A contact keeps `untold`, the decision its booker was not mailed (security review, item 37.5).
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-julkinen-agentti-ja-ajanvaraus).
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import { oneTimeStore, spendOnce, windowCounter } from '../ephemeral-claims.js';
import { serviceRecords, serviceNamespaceOf } from '../service-records.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { CompanyPublicError } from './facts.js';

/** A booking request between the request and the opened link. */
export interface PendingBooking {
  company_id: string;
  slug: string;
  owner_ghii: string;
  service_id: string;
  service_name: string;
  /** The booked time as two instants. */
  start: string;
  end: string;
  /** The same time on the clock of the company's time zone (`YYYY-MM-DDTHH:mm:ss`), and that zone. */
  local_start: string;
  local_end: string;
  time_zone: string;
  name: string;
  email: string;
  note: string | null;
  locale: string;
  created_at: string;
}

/** The workspace row space a booking's row was written to. */
export interface BookingRowRef { organism_id: string; ws: string; space: string }

/** A booker's contact details, kept for the owner. */
export interface BookingContact {
  name: string;
  email: string;
  note: string | null;
  locale: string;
  /** The booked start, an instant. */
  start: string;
  confirmed_at: string;
  /** The instant after which the retention sweep removes this entry. */
  remove_after: string;
  /** Where the booking's row is, so the sweep finds it after the company changed its workspace. */
  row: BookingRowRef;
  /** The decision whose mail had no turn of the account's mail limit; the same decision again sends it. */
  untold?: string;
}

export const LINK_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const pending = oneTimeStore<PendingBooking>('company-booking-pending');

/** A new link token: 32 random bytes. It goes to the booker's email and nowhere else. */
export function newLinkToken(): string {
  return randomBytes(32).toString('base64url');
}

export async function putPending(token: string, request: PendingBooking, expiresAt: number): Promise<void> {
  await pending.put(token, request, expiresAt);
}

/** The waiting request this token opens, or null: no such token, a used one, or one past its time. */
export async function getPending(token: unknown, now = Date.now()): Promise<PendingBooking | null> {
  if (typeof token !== 'string' || !LINK_TOKEN_RE.test(token)) return null;
  const entry = await pending.get(token);
  return entry && entry.expiresAt > now ? entry.data : null;
}

/** Take the waiting request out. One caller receives it; every later use of the token finds nothing. */
export async function takePending(token: string, now = Date.now()): Promise<PendingBooking | null> {
  const entry = await pending.take(token);
  return entry && entry.expiresAt > now ? entry.data : null;
}

// ── Request limits ───────────────────────────────────────────────────────────────────────

/** Booking requests one company takes in an hour, whoever sends them. */
export const COMPANY_REQUESTS_PER_HOUR = 60;
/** Booking requests one email address may be named in during a day, across every company. */
export const EMAIL_REQUESTS_PER_DAY = 5;
const HOUR_MS = 60 * 60_000;
const perCompany = windowCounter('company-booking-company');
const perEmail = windowCounter('company-booking-email');
const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

/**
 * Count one booking request against its company and its email address, and refuse past either
 * limit. Called after every check that writes nothing and before the request is stored and mailed.
 * The per-address limit is the route's own (routes/company/public.ts).
 */
export async function takeRequestSlot(companyId: string, email: string): Promise<void> {
  const company = await perCompany.bump(companyId, { windowMs: HOUR_MS });
  if (company.count > COMPANY_REQUESTS_PER_HOUR) {
    throw new CompanyPublicError('TOO_MANY_REQUESTS', 429, 'This company has taken all the booking requests it takes in an hour. Try again later.', { retry_after_seconds: Math.max(1, Math.ceil((company.expiresAt - Date.now()) / 1000)) });
  }
  const mail = await perEmail.bump(sha(email.toLowerCase()), { windowMs: 24 * HOUR_MS });
  if (mail.count > EMAIL_REQUESTS_PER_DAY) {
    // The company's count was taken for a request that is now refused: give it back.
    await perCompany.release(companyId);
    throw new CompanyPublicError('TOO_MANY_REQUESTS', 429, 'This email address has been used for the booking requests it may make in a day. Try again tomorrow.', { retry_after_seconds: Math.max(1, Math.ceil((mail.expiresAt - Date.now()) / 1000)) });
  }
}

// ── The confirmation lock ──────────────────────────────────────────────────────────────────

const LOCK_KIND = 'company-booking-lock';
const LOCK_MS = 30_000;
const locks = oneTimeStore<null>(LOCK_KIND);
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

/**
 * Run `work` while no other confirmation or decision of the same company runs, on any process of
 * the node. The overlap check reads the booked rows and the write adds one: without this, two
 * confirmations of overlapping times could both read before either wrote. The lock is a value spent
 * for 30 seconds and removed when the work ends, so a process that stops inside it holds nobody
 * longer than that. A caller that cannot get it within about five seconds is told to try again.
 */
export async function withCompanyLock<T>(companyId: string, work: () => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 25; attempt++) {
    if (await spendOnce(LOCK_KIND, companyId, Date.now() + LOCK_MS)) {
      try {
        return await work();
      } finally {
        await locks.remove(companyId);
      }
    }
    await sleep(200);
  }
  throw new CompanyPublicError('BUSY', 503, 'Another booking of this company is being stored right now. Try again in a moment.');
}

// ── Contact details ────────────────────────────────────────────────────────────────────────

export const CONTACTS_PREFIX = 'company-bookings.';
interface ContactMonth { entries: Record<string, BookingContact> }

const parseMonth = (v: unknown): ContactMonth => {
  const entries = (v as { entries?: unknown } | null | undefined)?.entries;
  return { entries: entries && typeof entries === 'object' && !Array.isArray(entries) ? { ...(entries as Record<string, BookingContact>) } : {} };
};
const months = (storage: Storage) => serviceRecords<ContactMonth>(storage, CONTACTS_PREFIX, { parse: parseMonth });
/** The month record a booking's contact is kept in: the month of its booked start, in UTC. */
const monthKey = (companyId: string, start: string): string => `${companyId}.${start.slice(0, 7)}`;

async function changeMonth(storage: Storage, ownerGhii: string, key: string, mutate: (entries: Record<string, BookingContact>) => boolean): Promise<void> {
  await updateRecord<ContactMonth>(storage, serviceNamespaceOf(ownerGhii), `${CONTACTS_PREFIX}${key}`, parseMonth, cur => {
    const entries = { ...cur.entries };
    return mutate(entries) ? { entries } : UNCHANGED;
  }, { tag: 'company-booking' });
}

export async function putContact(storage: Storage, ownerGhii: string, companyId: string, bookingId: string, contact: BookingContact): Promise<void> {
  await changeMonth(storage, ownerGhii, monthKey(companyId, contact.start), entries => { entries[bookingId] = contact; return true; });
}

export async function removeContact(storage: Storage, ownerGhii: string, companyId: string, bookingId: string, start: string): Promise<void> {
  await changeMonth(storage, ownerGhii, monthKey(companyId, start), entries => {
    if (!(bookingId in entries)) return false;
    delete entries[bookingId];
    return true;
  });
}

/** The month keys (`YYYY-MM`) a company has contact records for. */
export async function contactMonths(storage: Storage, ownerGhii: string, companyId: string): Promise<string[]> {
  const prefix = `${companyId}.`;
  return (await months(storage).list(ownerGhii)).filter(r => r.key.startsWith(prefix)).map(r => r.key.slice(prefix.length)).sort();
}

/** The contacts of the bookings whose start lies in the months `from` to `to` (instants), by booking id. */
export async function contactsOf(storage: Storage, ownerGhii: string, companyId: string, from: string, to: string): Promise<Map<string, BookingContact>> {
  const out = new Map<string, BookingContact>();
  const first = from.slice(0, 7), last = to.slice(0, 7);
  for (const month of await contactMonths(storage, ownerGhii, companyId)) {
    if (month < first || month > last) continue;
    const rec = await months(storage).get(ownerGhii, `${companyId}.${month}`);
    for (const [id, contact] of Object.entries(rec?.entries ?? {})) out.set(id, contact);
  }
  return out;
}

/**
 * Remove every contact of one month record whose `remove_after` has passed, and the record when it
 * is empty. Answers the booking ids removed, so the caller takes the name out of their rows too.
 */
export async function pruneContacts(storage: Storage, ownerGhii: string, companyId: string, month: string, now: string): Promise<Array<{ id: string; row: BookingRowRef | null }>> {
  const removed: Array<{ id: string; row: BookingRowRef | null }> = [];
  await changeMonth(storage, ownerGhii, `${companyId}.${month}`, entries => {
    removed.length = 0;
    for (const [id, c] of Object.entries(entries)) {
      if (typeof c?.remove_after === 'string' && c.remove_after <= now) { removed.push({ id, row: c.row ?? null }); delete entries[id]; }
    }
    return removed.length > 0;
  });
  const left = await months(storage).get(ownerGhii, `${companyId}.${month}`);
  if (left && Object.keys(left.entries).length === 0) await months(storage).delete(ownerGhii, `${companyId}.${month}`);
  return removed;
}

/** Remove every contact record of a company (the company was deleted). */
export async function deleteCompanyContacts(storage: Storage, ownerGhii: string, companyId: string): Promise<void> {
  for (const month of await contactMonths(storage, ownerGhii, companyId)) await months(storage).delete(ownerGhii, `${companyId}.${month}`);
}

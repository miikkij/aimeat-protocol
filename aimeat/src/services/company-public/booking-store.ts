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
 *   takePending · unconfirmedKey · takeRequestSlot · releaseRequestSlot · releaseUnconfirmed ·
 *   withCompanyLock · withSettingsLock · putContact · changeContact · removeContact · contactsOf · contactMonths · monthContacts ·
 *   clearContact · deleteCompanyContacts · CONTACTS_PREFIX
 * @usage const token = newLinkToken(); await putPending(token, pending, expiresAtMs);
 * @version-history
 *   2026-12-26 — One network address holds a limited number of unconfirmed requests at a company, a refused
 *     request or one whose mail failed uses up no count, and the lock is the shared takeLock, which leaves
 *     the next holder's lock alone. A contact whose row could not be settled loses its details and keeps
 *     the reference (clearContact), instead of pruneContacts, which dropped both (security review portion 79).
 *     changeContact: a change is made on the contact as it is stored, and brings back none that went.
 *   2026-12-24 — A contact keeps `untold`, the decision its booker was not mailed (security review, item 37.5).
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-julkinen-agentti-ja-ajanvaraus).
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import { oneTimeStore, takeLock, windowCounter } from '../ephemeral-claims.js';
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
  /** The count of unconfirmed requests this one is in (unconfirmedKey); given back when it is confirmed. */
  network?: string;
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
  /** Set when the retention time took the name, the email and the note but the row could not be settled yet. */
  cleared_at?: string;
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
/** Requests from one network address that wait unconfirmed at one company, in a day. A confirmed one leaves the count. */
export const UNCONFIRMED_PER_NETWORK_PER_DAY = 20;
const HOUR_MS = 60 * 60_000;
const perCompany = windowCounter('company-booking-company');
const perEmail = windowCounter('company-booking-email');
const unconfirmed = windowCounter('company-booking-unconfirmed');
const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');
const emailKey = (email: string): string => sha(email.toLowerCase());
const secondsTo = (at: number): number => Math.max(1, Math.ceil((at - Date.now()) / 1000));

/** The key one network address's unconfirmed requests at one company are counted under; never the address itself. */
export const unconfirmedKey = (companyId: string, network: string): string => sha(`${companyId}\n${network}`);

/**
 * Count one booking request against its network address, its company and its email address, and refuse
 * past any of the limits. A refused request leaves no count behind. Called after every check that writes
 * nothing and before the request is stored and mailed. `network` is an unconfirmedKey: its count comes
 * first, so one address that never confirms uses up its own places and not the company's hour. The limit
 * of requests per hour and address is the route's own (routes/company/public.ts).
 */
export async function takeRequestSlot(companyId: string, email: string, network?: string): Promise<void> {
  if (network) {
    const mine = await unconfirmed.bump(network, { windowMs: 24 * HOUR_MS });
    if (mine.count > UNCONFIRMED_PER_NETWORK_PER_DAY) {
      await unconfirmed.release(network);
      throw new CompanyPublicError('TOO_MANY_REQUESTS', 429, `${UNCONFIRMED_PER_NETWORK_PER_DAY} booking requests from this network address at this company were not confirmed, which is the most in a day. Open the link in a confirmation mail that has arrived, or try again tomorrow.`, { retry_after_seconds: secondsTo(mine.expiresAt) });
    }
  }
  const company = await perCompany.bump(companyId, { windowMs: HOUR_MS });
  if (company.count > COMPANY_REQUESTS_PER_HOUR) {
    await perCompany.release(companyId);
    await releaseUnconfirmed(network);
    throw new CompanyPublicError('TOO_MANY_REQUESTS', 429, 'This company has taken all the booking requests it takes in an hour. Try again later.', { retry_after_seconds: secondsTo(company.expiresAt) });
  }
  const mail = await perEmail.bump(emailKey(email), { windowMs: 24 * HOUR_MS });
  if (mail.count > EMAIL_REQUESTS_PER_DAY) {
    // The other counts were taken for a request that is now refused: give them back.
    await releaseRequestSlot(companyId, email, network);
    throw new CompanyPublicError('TOO_MANY_REQUESTS', 429, 'This email address has been used for the booking requests it may make in a day. Try again tomorrow.', { retry_after_seconds: secondsTo(mail.expiresAt) });
  }
}

/** Give back every count takeRequestSlot took, for a request that was not mailed. */
export async function releaseRequestSlot(companyId: string, email: string, network?: string): Promise<void> {
  await perCompany.release(companyId);
  await perEmail.release(emailKey(email));
  await releaseUnconfirmed(network);
}

/** Take one request out of its network address's count: it was confirmed, or never mailed. */
export async function releaseUnconfirmed(network: string | undefined): Promise<void> {
  if (network) await unconfirmed.release(network);
}

// ── The confirmation lock ──────────────────────────────────────────────────────────────────

const LOCK = { standMs: 30_000, waitMs: 5_000 } as const;

/**
 * Run `work` while no other confirmation or decision of the same company runs, on any process of
 * the node. The overlap check reads the booked rows and the write adds one: without this, two
 * confirmations of overlapping times could both read before either wrote. The lock stands for 30
 * seconds and is given back when the work ends, so a process that stops inside it holds nobody
 * longer than that, and a holder slower than that leaves the next holder's lock alone (takeLock).
 * A caller that cannot get it within about five seconds is told to try again.
 */
export async function withCompanyLock<T>(companyId: string, work: () => Promise<T>): Promise<T> {
  const lock = await takeLock('company-booking', companyId, LOCK);
  if (!lock) throw new CompanyPublicError('BUSY', 503, 'Another booking of this company is being stored right now. Try again in a moment.');
  try {
    return await work();
  } finally {
    await lock.release();
  }
}

/** Run `work` while no other save of the same company's public settings runs, on any process of the node. */
export async function withSettingsLock<T>(companyId: string, work: () => Promise<T>): Promise<T> {
  const lock = await takeLock('company-public-settings', companyId, LOCK);
  if (!lock) throw new CompanyPublicError('BUSY', 503, 'The public settings of this company are being saved right now. Try again in a moment.');
  try {
    return await work();
  } finally {
    await lock.release();
  }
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

/**
 * Change one contact as it is stored now. One that is gone, or that only waits for its row, stays so, and
 * `change` answers null to write nothing. `start` is the booked start, which names the month record.
 */
export async function changeContact(storage: Storage, ownerGhii: string, companyId: string, bookingId: string, start: string, change: (cur: BookingContact) => BookingContact | null): Promise<void> {
  await changeMonth(storage, ownerGhii, monthKey(companyId, start), entries => {
    const cur = entries[bookingId];
    const next = cur && !cur.cleared_at ? change(cur) : null;
    if (next) entries[bookingId] = next;
    return !!next;
  });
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
    for (const [id, contact] of Object.entries(rec?.entries ?? {})) if (!contact?.cleared_at) out.set(id, contact);
  }
  return out;
}

/** Every entry of one month record, the ones that only wait for their row included. */
export async function monthContacts(storage: Storage, ownerGhii: string, companyId: string, month: string): Promise<Array<[string, BookingContact]>> {
  return Object.entries((await months(storage).get(ownerGhii, `${companyId}.${month}`))?.entries ?? {});
}

/**
 * End one contact whose time has passed. With its row settled the entry goes, and the month record with
 * its last entry. While the row could not be settled, the name, the email and the note go at once and
 * the entry keeps only where the row is, so a later round finds it.
 */
export async function clearContact(storage: Storage, ownerGhii: string, companyId: string, month: string, bookingId: string, how: { settled: true } | { settled: false; at: string }): Promise<void> {
  const key = `${companyId}.${month}`;
  await changeMonth(storage, ownerGhii, key, entries => {
    const cur = entries[bookingId];
    if (!cur || (!how.settled && cur.cleared_at)) return false;
    if (how.settled) { delete entries[bookingId]; return true; }
    entries[bookingId] = { name: '', email: '', note: null, locale: cur.locale, start: cur.start, confirmed_at: cur.confirmed_at, remove_after: cur.remove_after, row: cur.row, cleared_at: how.at };
    return true;
  });
  if (how.settled && (await monthContacts(storage, ownerGhii, companyId, month)).length === 0) await months(storage).delete(ownerGhii, key);
}

/** Remove every contact record of a company (the company was deleted). */
export async function deleteCompanyContacts(storage: Storage, ownerGhii: string, companyId: string): Promise<void> {
  for (const month of await contactMonths(storage, ownerGhii, companyId)) await months(storage).delete(ownerGhii, `${companyId}.${month}`);
}

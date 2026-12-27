/**
 * @file src/services/company-public/booking.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Appointment booking for a company's public agent: the free times, a booking request
 *   from a person with no account, its confirmation through the emailed link, and the owner's list
 *   and decisions. Routes (routes/company/public.ts) and the company MCP tools call these functions.
 *
 *   THE ORDER OF A BOOKING.
 *   1. requestBooking (no credential): the service, the time and the limits are checked, the request
 *      is kept as a one-time value under the link's token (./booking-store.ts) and the link is mailed.
 *      Nothing is written into the owner's memory or workspace, and the time is not held.
 *   2. confirmBooking (the link's token is the credential, auth/credential-strategies.ts
 *      'booking-link'): under the company's lock the request is taken out, the time is checked again
 *      against the opening hours and the rows booked meanwhile, and only then one row is appended.
 *      An overlap is refused here, at write time, with SLOT_TAKEN.
 *   3. The row says `confirmed` when the company accepts at once and `requested` when the owner
 *      decides; decideBooking moves it to confirmed, declined or cancelled.
 *
 *   THE ROW IS WRITTEN THROUGH THE RECEIVER PATH of the row service (services/workspace-rows/
 *   row-service.ts authorizeReceiver): the booking writes as `receiver:<owner>/company-booking@<node>`,
 *   decides as the owner signed in as themselves (their membership, the workspace read decision, the
 *   space's writeRole), is refused a fenced space, and never holds more than the owner does. The
 *   space's schema, the quotas and the retention apply as to every writer. One difference from an
 *   incoming webhook: when a lead stops the agents' work in the organism, a visitor's booking still
 *   lands, because it is the visitor's own act, and the owner decides in person as always; an agent's
 *   decision is refused with 409 PLACE_AGENTS_STOPPED (RowCaller.passesPlaceStop; decided 2026-12-13).
 *   The retention job (./retention.ts) passes the stop too: it removes a booker's name when the
 *   contact's time ends.
 *
 *   THE BUSY TIMES ARE READ FROM STORAGE, AFTER THE GATE. busyOf first reads one page through
 *   readRows, which runs the row gate for the owner, and then lists the rows of the range straight
 *   from storage. The reason: the overlap check needs every row's two timestamps whatever the row's
 *   classification label or content risk mark, and a reader's page leaves such rows or their bodies
 *   out. Nothing of a row leaves this function but the two instants.
 *
 *   A HELD BOOKING IS STILL THE OWNER'S BOOKING. When the content risk rules hold a row, the receiver's read
 *   leaves its body out. The list, a decision and the retention job read the stored body then (wholeBody),
 *   and an AI gets only what the node itself writes into those fields (knownFields).
 * @structure BookingView · resolveBookable · listSlots · requestBooking · describePending ·
 *   confirmBooking · listBookings · wholeBody · decideBooking · bookingCaller
 * @usage const out = await requestBooking(deps, slug, body, { locale });
 * @version-history
 *   2026-12-26 — A confirmed request whose time was taken meanwhile leaves the count of unconfirmed requests;
 *     checkBookingDecision(): the checks of a decision without the decision (security review portions 78, 79).
 *   2026-12-26 — The confirmation mail is the company owner's: it is refused while their mail sending is
 *     blocked, and their companies share one limit. A request that was not mailed gives its counts back,
 *     and unconfirmed requests are counted per network address (security review portion 79). A decision
 *     changes the contact as it is stored at that moment (changeContact).
 *   2026-12-24 — The mail of a decision takes a turn of the account's mail limit; without one the decision
 *     holds, the answer says when the mail can go, and the same decision again sends it (security review,
 *     item 37.5; Jouni, 2026-12-24).
 *   2026-12-23 — A held booking is listed with its status, service and times and can be decided: the list said
 *     "unknown" and a decision answered 409. The visitor's words go to the owner in person only, and an AI
 *     gets the content risk marks with each booking (security review portion 41).
 *   2026-12-23 — A decision changes the booking's status and not the visitor's words, so what was decided on
 *     their content risk marks stays (content/risk-node-write.ts; security review portion 41).
 *   2026-12-13 — Only the visitor's confirmation passes a place stop (bookingCaller's `passes`, 'visitor'):
 *     decideBooking takes who decides, the owner in person passes, and an agent's decision answers 409
 *     PLACE_AGENTS_STOPPED with the stop's details. bookingCaller had exempted every booking write, so an
 *     agent decided a booking during a stop (round 2 of F-2bbf6fb531, decided 2026-12-13).
 *   2026-12-13 — bookingCaller sets RowCaller.companyBooking, so the place stop, which now holds an
 *     incoming webhook's write, does not hold a booking (F-2bbf6fb531, decided 2026-12-13).
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-julkinen-agentti-ja-ajanvaraus).
 */
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { CompanyRecord } from '../../models/company-schemas.js';
import { localAccountName } from '../../utils/gaii.js';
import { isValidEmail } from '../../utils/email-validator.js';
import { requiredText, safeText } from '../../models/input-limits.js';
import { logger } from '../../utils/logger.js';
import { mailHeld, releaseBookingMailOnNode, takeBookingMailOnNode, takeMailSendOnNode } from '../account/limits.js';
import { calendarLib } from '../calendar/calendar-lib.js';
import { readerForCaller } from '../classification/reader.js';
import { contentRiskAfterWrite, contentRiskTextOf } from '../content/risk-intake.js';
import { keepDecisionOverNodeWrite } from '../content/risk-node-write.js';
import type { ContentRisk } from '../content-risk/risk-types.js';
import { placeStopRefusal } from '../place/namespace-access.js';
import { receiverPrincipalOf } from '../receivers/contract.js';
import { appendRows, readRows, readRow, WorkspaceRowError, type RowCaller } from '../workspace-rows/row-service.js';
import {
  CompanyPublicError, featureOff, featureState, readPublicFacts, type CompanyFacts, type CompanyPublicDeps,
} from './facts.js';
import { readSettings, type CompanySettings } from './settings.js';
import {
  freeStarts, slotRefusal, parseStart, isDate, addDays, localDateOf, MAX_SLOT_DAYS, type BusyInterval, type Slot,
} from './internal/slots.js';
import {
  newLinkToken, putPending, takePending, takeRequestSlot, releaseRequestSlot, releaseUnconfirmed, unconfirmedKey,
  withCompanyLock, putContact, changeContact, removeContact, contactsOf,
  type PendingBooking, type BookingContact, type BookingRowRef,
} from './booking-store.js';
import { mailEnabled, sendLinkMail, sendBookerMail, tellOwner, type BookingWords } from './internal/booking-mail.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** A row that was declined or cancelled, and its contact, stay this long before the sweep removes them. */
export const CANCELLED_KEEP_DAYS = 7;
/** The longest a booked row can last: how far before a range the busy read starts. */
const LONGEST_BOOKING_MS = 24 * 60 * MINUTE;
const BUSY_PAGES = 10;

export type BookingStatus = 'requested' | 'confirmed' | 'declined' | 'cancelled' | 'archived';
const ACTIVE: ReadonlySet<string> = new Set(['requested', 'confirmed']);

/**
 * The principal a booking writes its row as: the company owner's, on the receiver path. `passes` says
 * why a write passes a place stop (RowCaller.passesPlaceStop): the visitor's confirmation, the owner's
 * decision in person, or the node's retention. Without it a write meets the stop, as an agent's
 * decision does (row-service.ts authorizeReceiver; decided 2026-12-13). Reads are not held either way.
 */
export function bookingCaller(company: Pick<CompanyRecord, 'ownerGhii'>, nodeId: string, passes?: RowCaller['passesPlaceStop']): RowCaller {
  const owner = localAccountName(company.ownerGhii);
  const principal = receiverPrincipalOf(owner, 'company-booking', nodeId);
  return { principal, identity: principal, owner, roles: ['receiver'], scopes: [], receiver: true, ...(passes ? { passesPlaceStop: passes } : {}) };
}

/** Who decides a booking: the company's owner signed in themselves, or a caller acting for them (an agent). */
export interface BookingDecider {
  inPerson: boolean;
  /** The resolved principal, whose mail the decision's mail is: the owner when left out, or the agent whose act it is. */
  principal?: string;
}

const rowDepsOf = (deps: CompanyPublicDeps) => ({ storage: deps.storage, config: deps.config });
const readerOf = (deps: CompanyPublicDeps, caller: RowCaller) =>
  readerForCaller(rowDepsOf(deps), { gaii: caller.principal, owner: caller.owner, roles: ['receiver'], scopes: [] });

/** A company that takes bookings right now, with what a booking needs, or the refusal. */
export interface Bookable { company: CompanyRecord; facts: CompanyFacts; settings: CompanySettings; target: BookingRowRef }

export async function resolveBookable(deps: CompanyPublicDeps, company: CompanyRecord | null): Promise<Bookable> {
  if (!featureState(deps.config).booking) throw featureOff('booking');
  const facts = company ? await readPublicFacts(deps, company) : null;
  if (!company || !facts) throw new CompanyPublicError('NOT_FOUND', 404, 'No company with public facts at this address.');
  const settings = await readSettings(deps.storage, company);
  if (!settings.booking.enabled || !settings.booking.workspace) {
    throw new CompanyPublicError('BOOKING_NOT_OFFERED', 404, 'This company takes no bookings here.');
  }
  return { company, facts, settings, target: settings.booking.workspace };
}

const instantOr = (v: unknown): string | null => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : null);

/**
 * The times already taken between two instants: every row of the booking space that is not
 * cancelled, declined or archived and has a start and an end. The row gate runs first, for the owner.
 */
export async function busyOf(deps: CompanyPublicDeps, b: Pick<Bookable, 'company' | 'target'>, from: string, to: string): Promise<BusyInterval[]> {
  const caller = bookingCaller(b.company, deps.config.nodeId);
  const since = new Date(Date.parse(from) - LONGEST_BOOKING_MS).toISOString();
  // The gate, as the owner: membership, the workspace read decision and the manifest's row space.
  const gated = await readRows(rowDepsOf(deps), caller, { organismId: b.target.organism_id, wsId: b.target.ws, space: b.target.space, reader: readerOf(deps, caller), limit: 1 });
  const calendar = await calendarLib();
  const busy: BusyInterval[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < BUSY_PAGES; page++) {
    const res = await deps.storage.listWorkspaceRows({
      organismId: b.target.organism_id, wsId: b.target.ws, namespace: gated.namespace, since, until: to, limit: 500, order: 'asc', ...(cursor ? { cursor } : {}),
    });
    for (const row of res.rows) {
      const body = row.body as Record<string, unknown>;
      if (body.cancelled === true || (typeof body.status === 'string' && !ACTIVE.has(body.status))) continue;
      let start = instantOr(body.start_at), end = instantOr(body.end_at);
      // A row the owner added by hand to keep a time free of bookings: wall times and a time zone.
      if ((!start || !end) && typeof body.start === 'string' && typeof body.end === 'string') {
        try {
          const zone = typeof body.timeZone === 'string' ? body.timeZone : 'UTC';
          start = calendar.toInstant(body.start, zone); end = calendar.toInstant(body.end, zone);
        } catch (err) {
          // A row whose times the calendar library does not read is not a booked time: it is left out of the busy list.
          logger.debug('company booking: a row with times the calendar does not read', { row: row.rowId, error: String(err) });
          start = null; end = null;
        }
      }
      if (start && end && Date.parse(end) > Date.parse(start)) busy.push({ start, end });
    }
    if (!res.cursor) return busy;
    cursor = res.cursor;
  }
  throw new CompanyPublicError('RANGE_TOO_BUSY', 422, 'This range holds more booked times than one answer reads. Ask for fewer days.');
}

/** What a visitor is told when the reason is the owner's to know: a refused workspace, a held mail account. */
const notAvailable = (): CompanyPublicError => new CompanyPublicError('BOOKING_NOT_AVAILABLE', 503, 'This company cannot take bookings right now. Contact the company directly.');

const rowRefusal = (err: unknown): never => {
  if (err instanceof WorkspaceRowError) {
    logger.warn('company booking: the booking workspace refused', { code: err.code, message: err.message });
    throw notAvailable();
  }
  throw err;
};

function bookableService(facts: CompanyFacts, serviceId: unknown) {
  const service = (facts.services ?? []).find(s => s.id === serviceId);
  if (!service || !service.bookable || !service.duration_minutes) {
    throw new CompanyPublicError('SERVICE_NOT_BOOKABLE', 404, 'This company has no bookable service with that id.', {
      bookable_services: (facts.services ?? []).filter(s => s.bookable && s.duration_minutes).map(s => ({ id: s.id, name: s.name, duration_minutes: s.duration_minutes })),
    });
  }
  return { ...service, duration_minutes: service.duration_minutes };
}

/** The free times of one service between two dates of the company's calendar. */
export async function listSlots(deps: CompanyPublicDeps, company: CompanyRecord | null, query: { service?: unknown; from?: unknown; to?: unknown }): Promise<Record<string, unknown>> {
  const b = await resolveBookable(deps, company);
  const service = bookableService(b.facts, query.service);
  const calendar = await calendarLib();
  const now = new Date();
  const today = localDateOf(calendar, now.toISOString(), b.facts.time_zone);
  const fromDate = isDate(query.from) ? (query.from < today ? today : query.from) : today;
  const toDate = isDate(query.to) ? query.to : addDays(fromDate, 6);
  if (toDate < fromDate) throw new CompanyPublicError('INVALID_INPUT', 400, 'to is the same day as from, or later.');
  if (toDate > addDays(fromDate, MAX_SLOT_DAYS - 1)) throw new CompanyPublicError('INVALID_INPUT', 400, `One question covers at most ${MAX_SLOT_DAYS} days.`);
  const rangeStart = new Date(`${fromDate}T00:00:00Z`).getTime() - DAY;
  const rangeEnd = new Date(`${toDate}T00:00:00Z`).getTime() + 2 * DAY;
  const busy = await busyOf(deps, b, new Date(rangeStart).toISOString(), new Date(rangeEnd).toISOString()).catch(rowRefusal);
  const found = await freeStarts({ facts: b.facts, rules: b.settings.booking, durationMinutes: service.duration_minutes, fromDate, toDate, busy, now });
  return {
    company: b.company.slug, service: { id: service.id, name: service.name, duration_minutes: service.duration_minutes },
    time_zone: b.facts.time_zone, from: fromDate, to: toDate,
    slots: found.slots, ...(found.more_from ? { more_from: found.more_from } : {}),
    approval: b.settings.booking.approval,
  };
}

/** What a booking request carries. The route checks the body against it before anything else runs. */
export const BookingRequestSchema = z.object({
  service_id: requiredText(40),
  start: requiredText(40),
  // The name and the note are text from a person with no account: bounded, and no control character.
  name: requiredText(120),
  email: requiredText(254),
  note: safeText(500).optional(),
  locale: safeText(10).optional(),
}).strict();

const SLOT_WORDS: Record<string, [number, string]> = {
  TOO_SOON: [422, 'This time is too soon to book. Ask for the free times again.'],
  TOO_FAR_AHEAD: [422, 'This time is further ahead than the company takes bookings for.'],
  OUTSIDE_OPENING_HOURS: [422, 'This time is not one the company offers: it is outside the opening hours, or it is not a start time on the list of free times.'],
  SLOT_TAKEN: [409, 'This time is already booked. Ask for the free times again and choose another.'],
};
const slotError = (code: string): CompanyPublicError => new CompanyPublicError(code, SLOT_WORDS[code]![0], SLOT_WORDS[code]![1]);

const wordsOf = (facts: CompanyFacts, p: Pick<PendingBooking, 'service_name' | 'local_start' | 'time_zone' | 'locale'>): BookingWords =>
  ({ company: facts.name, service: p.service_name, local_start: p.local_start, time_zone: p.time_zone, locale: p.locale, reply_to: facts.contact?.email ?? null });

/**
 * A booking request from a person with no account. Stores nothing in the owner's data: the request
 * waits under the link's token until the link is opened or its time runs out. `meta.network` is the
 * visitor's network address as the route counts it.
 */
export async function requestBooking(deps: CompanyPublicDeps, company: CompanyRecord | null, raw: unknown, meta: { locale?: string; network?: string }): Promise<Record<string, unknown>> {
  const b = await resolveBookable(deps, company);
  // The mail names the company the owner named, so it is the owner's mail: a block of theirs holds it.
  if (mailHeld(b.company.ownerGhii)) throw notAvailable();
  if (!mailEnabled()) throw new CompanyPublicError('MAIL_NOT_CONFIGURED', 503, 'This server sends no mail, so a booking cannot be confirmed here. Contact the company directly.');
  const parsed = BookingRequestSchema.safeParse(raw);
  if (!parsed.success) {
    throw new CompanyPublicError('INVALID_INPUT', 400, 'A booking needs service_id, start, name and email.', {
      problems: parsed.error.issues.slice(0, 10).map(i => ({ field: i.path.join('.'), problem: i.message })),
      fields: ['service_id', 'start', 'name', 'email', 'note', 'locale'],
    });
  }
  const input = parsed.data;
  const email = input.email.trim().toLowerCase();
  if (!isValidEmail(email)) throw new CompanyPublicError('INVALID_INPUT', 400, 'email is not an email address.');
  const service = bookableService(b.facts, input.service_id.trim());
  const calendar = await calendarLib();
  const start = parseStart(calendar, input.start, b.facts.time_zone);
  if (!start) throw new CompanyPublicError('INVALID_INPUT', 400, 'start is an ISO 8601 time, such as a `start` from the list of free times.');
  const end = new Date(Date.parse(start) + service.duration_minutes * MINUTE).toISOString();
  const now = new Date();
  const busy = await busyOf(deps, b, start, end).catch(rowRefusal);
  const refusal = await slotRefusal({ facts: b.facts, rules: b.settings.booking, durationMinutes: service.duration_minutes, busy, now, start });
  if (refusal) throw slotError(refusal);

  // Every check that writes nothing has passed: count the request, then keep it and mail the link.
  const network = meta.network ? unconfirmedKey(b.company.id, meta.network) : undefined;
  await takeRequestSlot(b.company.id, email, network);
  const turn = await takeBookingMailOnNode(b.company.ownerGhii);
  if (!turn.ok) {
    await releaseRequestSlot(b.company.id, email, network);
    if (turn.code === 'ACTION_BLOCKED') throw notAvailable();
    throw new CompanyPublicError('TOO_MANY_REQUESTS', 429, turn.message, { retry_after_seconds: turn.retryAfterSec });
  }
  const holdMinutes = deps.config.companyBookingHoldMinutes;
  const expiresAt = now.getTime() + holdMinutes * MINUTE;
  const pending: PendingBooking = {
    company_id: b.company.id, slug: b.company.slug, owner_ghii: b.company.ownerGhii,
    service_id: service.id, service_name: service.name, start, end,
    local_start: calendar.fromInstant(start, b.facts.time_zone), local_end: calendar.fromInstant(end, b.facts.time_zone), time_zone: b.facts.time_zone,
    name: input.name.trim(), email, note: input.note?.trim() || null,
    locale: input.locale?.trim() || meta.locale || 'en', created_at: now.toISOString(), ...(network ? { network } : {}),
  };
  const token = newLinkToken();
  await putPending(token, pending, expiresAt);
  if (!(await sendLinkMail(deps, pending.email, wordsOf(b.facts, pending), token, holdMinutes, turn))) {
    await takePending(token);
    await releaseBookingMailOnNode(b.company.ownerGhii);
    await releaseRequestSlot(b.company.id, email, network);
    throw new CompanyPublicError('MAIL_NOT_SENT', 502, 'The confirmation mail could not be sent, so nothing was booked. Try again later.');
  }
  return {
    status: 'confirmation_sent',
    company: b.company.slug, service: { id: service.id, name: service.name },
    start, end, local_start: pending.local_start, time_zone: pending.time_zone,
    expires_at: new Date(expiresAt).toISOString(),
    next: `A link went to the email address given. The booking is stored when the person opens it, within ${holdMinutes} minutes. Until then the time is not held.`,
  };
}

/** What a waiting request is, for whoever opens the link: no name and no email. */
export function describePending(p: PendingBooking): Record<string, unknown> {
  return {
    status: 'waiting_for_confirmation', company: p.slug, service: { id: p.service_id, name: p.service_name },
    start: p.start, end: p.end, local_start: p.local_start, time_zone: p.time_zone,
    next: 'POST to this address with the same token to confirm the booking.',
  };
}

/** The row a booking is stored as: a calendar event (services/calendar/calendar-feed.ts reads these fields) and the booking's own. */
function rowBody(id: string, p: PendingBooking, status: BookingStatus, now: string): Record<string, unknown> {
  return {
    id, title: `${p.service_name}: ${p.name}`, start: p.local_start, end: p.local_end, timeZone: p.time_zone,
    status, service_id: p.service_id, service_name: p.service_name, booker_name: p.name,
    ...(p.note ? { description: p.note } : {}),
    start_at: p.start, end_at: p.end, created_at: now,
  };
}

/**
 * Confirm a booking with the link's token, which acceptCredential('booking-link') has matched. The
 * request is taken out once, the time is checked again under the company's lock, and one row is written.
 */
export async function confirmBooking(deps: CompanyPublicDeps, token: string, seen: PendingBooking): Promise<Record<string, unknown>> {
  const gone = (): CompanyPublicError => new CompanyPublicError('LINK_NOT_VALID', 404, 'This link is not valid any more. Ask for the booking again.');
  const company = (await deps.storage.getCompany(seen.company_id)) ?? null;
  // A company deleted since, or its address taken by another account: the request is nobody's.
  if (company && company.ownerGhii !== seen.owner_ghii) throw gone();
  const b = await resolveBookable(deps, company);
  const contactDays = deps.config.companyBookingContactDays;

  const stored = await withCompanyLock(b.company.id, async () => {
    const p = await takePending(token);
    if (!p || p.company_id !== b.company.id) throw gone();
    const service = (b.facts.services ?? []).find(s => s.id === p.service_id);
    const minutes = Math.round((Date.parse(p.end) - Date.parse(p.start)) / MINUTE);
    if (!service || !service.bookable || service.duration_minutes !== minutes) {
      throw new CompanyPublicError('SERVICE_NOT_BOOKABLE', 409, 'The company changed this service after the booking was asked for. Ask for the booking again.');
    }
    const now = new Date();
    const busy = await busyOf(deps, b, p.start, p.end).catch(rowRefusal);
    // The notice time was met when the request was made; here the start only has to be ahead still.
    const refusal = await slotRefusal({ facts: b.facts, rules: { ...b.settings.booking, min_notice_minutes: 0 }, durationMinutes: minutes, busy, now, start: p.start });
    if (refusal) {
      // The visitor confirmed, and somebody else had the time first: it is not an unconfirmed request.
      if (refusal === 'SLOT_TAKEN') await releaseUnconfirmed(p.network);
      throw slotError(refusal);
    }

    const id = `bk_${randomBytes(12).toString('hex')}`;
    const status: BookingStatus = b.settings.booking.approval === 'owner' ? 'requested' : 'confirmed';
    const at = now.toISOString();
    const contact: BookingContact = {
      name: p.name, email: p.email, note: p.note, locale: p.locale, start: p.start, confirmed_at: at,
      remove_after: new Date(Date.parse(p.end) + contactDays * DAY).toISOString(), row: b.target,
    };
    // The contact first: a row never stands without the address its owner answers to.
    await putContact(deps.storage, b.company.ownerGhii, b.company.id, id, contact);
    try {
      const body = rowBody(id, p, status, at);
      // The visitor's own act: a place stop does not hold it (decided 2026-12-13).
      const out = await appendRows(rowDepsOf(deps), bookingCaller(b.company, deps.config.nodeId, 'visitor'), {
        organismId: b.target.organism_id, wsId: b.target.ws, space: b.target.space,
        rows: [{ rowId: id, occurredAt: p.start, body }],
      });
      // The name and the note are text from outside: their risk marks are written beside the row, off this request.
      contentRiskAfterWrite(rowDepsOf(deps), { kind: 'row', org: b.target.organism_id, ws: b.target.ws, space: out.namespace, id }, { point: 'intake', text: contentRiskTextOf(body) });
    } catch (err) {
      await removeContact(deps.storage, b.company.ownerGhii, b.company.id, id, p.start);
      return rowRefusal(err);
    }
    return { id, status, p };
  });

  await releaseUnconfirmed(stored.p.network);
  const words = wordsOf(b.facts, stored.p);
  await sendBookerMail(stored.p.email, stored.status === 'confirmed' ? 'confirmed' : 'requested', words, null, { account: b.company.ownerGhii });
  await tellOwner(deps, b.company.ownerGhii, stored.status === 'confirmed' ? 'new' : 'requested', { id: stored.id, who: stored.p.name, words });
  return {
    booking_id: stored.id, status: stored.status, company: b.company.slug,
    service: { id: stored.p.service_id, name: stored.p.service_name },
    start: stored.p.start, end: stored.p.end, local_start: stored.p.local_start, time_zone: stored.p.time_zone,
    next: stored.status === 'confirmed' ? 'The booking is stored and the company was told.' : 'The booking is stored and waits for the company to accept it. The answer comes by email.',
  };
}

/** One booking as its company's owner sees it. */
export interface BookingView {
  booking_id: string;
  status: string;
  service_id: string | null;
  service_name: string | null;
  start: string | null;
  end: string | null;
  local_start: string | null;
  time_zone: string | null;
  note: string | null;
  /** The booker's name and email: for the owner only, and gone after the retention time. The name is null while a hold keeps it from an AI. */
  booker: { name: string | null; email: string } | null;
  created_at: string | null;
  /** The decision whose mail the booker did not get, for want of a turn; the same decision again sends it. */
  mail_waits?: BookingDecision;
  /** The content risk marks of the visitor's words, for an AI (services/content/risk-read.ts). */
  content_risk?: ContentRisk;
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** The company's booking space, or the refusal that names what the owner sets first. */
async function ownTarget(deps: CompanyPublicDeps, company: CompanyRecord): Promise<{ settings: CompanySettings; target: BookingRowRef }> {
  const settings = await readSettings(deps.storage, company);
  return { settings, target: targetOf(settings) };
}

function targetOf(settings: CompanySettings): BookingRowRef {
  if (!settings.booking.workspace) {
    throw new CompanyPublicError('BOOKING_NOT_SET_UP', 409, 'This company has no booking workspace yet. Set booking.workspace in the company\'s public settings first.');
  }
  return settings.booking.workspace;
}

/** The owner's list: the rows of the booking space between two instants, each with its booker's contact. */
export async function listBookings(
  deps: CompanyPublicDeps, company: CompanyRecord, query: { from?: unknown; to?: unknown; limit?: unknown }, by: Pick<BookingDecider, 'inPerson'>,
): Promise<{ bookings: BookingView[]; from: string; to: string }> {
  const { settings, target } = await ownTarget(deps, company);
  const now = Date.now();
  const from = instantOr(query.from) ?? new Date(now - DAY).toISOString();
  const to = instantOr(query.to) ?? new Date(now + settings.booking.max_days_ahead * DAY).toISOString();
  const limit = typeof query.limit === 'number' && Number.isInteger(query.limit) ? Math.min(200, Math.max(1, query.limit)) : 100;
  const caller = bookingCaller(company, deps.config.nodeId);
  const page = await readRows(rowDepsOf(deps), caller, {
    organismId: target.organism_id, wsId: target.ws, space: target.space, reader: readerOf(deps, caller), since: from, until: to, limit, order: 'asc',
  }).catch(err => { if (err instanceof WorkspaceRowError) throw new CompanyPublicError(err.code, err.statusCode, err.message); throw err; });
  const contacts = await contactsOf(deps.storage, company.ownerGhii, company.id, from, to);
  // The outside words of a held booking go to the owner in person, and not to an AI.
  const isHidden = (row: (typeof page.rows)[number]): boolean => !!row.content_risk?.held && !by.inPerson;
  const facts = page.rows.some(isHidden) ? await readPublicFacts(deps, company) : null;
  const bookings = await Promise.all(page.rows.map(async (row): Promise<BookingView> => {
    const hidden = isHidden(row);
    const stored = await wholeBody(deps, target, row);
    const body = hidden ? knownFields(stored, facts) : stored;
    const contact = contacts.get(row.rowId);
    return {
      booking_id: row.rowId, status: str(body.status) ?? 'unknown',
      service_id: str(body.service_id), service_name: str(body.service_name),
      start: str(body.start_at), end: str(body.end_at), local_start: str(body.start), time_zone: str(body.timeZone),
      note: hidden ? null : str(body.description),
      booker: contact ? { name: hidden ? null : contact.name, email: contact.email } : null,
      ...(isBookingDecision(contact?.untold) ? { mail_waits: contact.untold } : {}),
      created_at: str(body.created_at),
      ...(row.content_risk && !by.inPerson ? { content_risk: row.content_risk } : {}),
    };
  }));
  return { bookings, from, to };
}

/**
 * The whole body of a row the row service answered. A content risk hold leaves the body out of a read as
 * the receiver, and the owner's list and decision need the booking's status and times while the outside
 * words wait for a release. Nothing of it goes to an AI but knownFields.
 */
export async function wholeBody(deps: CompanyPublicDeps, target: BookingRowRef, row: Awaited<ReturnType<typeof readRow>>): Promise<Record<string, unknown>> {
  const stored = row.content_risk?.held ? await deps.storage.getWorkspaceRow(target.organism_id, target.ws, row.namespace, row.rowId) : row;
  return { ...((stored?.body ?? {}) as Record<string, unknown>) };
}

const STATUSES: readonly BookingStatus[] = ['requested', 'confirmed', 'declined', 'cancelled', 'archived'];
const WALL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;

/**
 * What a held row can tell an AI: a state, a time and one of the company's own services. A member can write
 * a row of this space too, with any words in these fields, so each is given only in the form the node
 * writes it, and never as the row has it.
 */
function knownFields(body: Record<string, unknown>, facts: CompanyFacts | null): Record<string, unknown> {
  const service = (facts?.services ?? []).find(s => s.id === body.service_id);
  return {
    status: STATUSES.find(s => s === body.status),
    service_id: service?.id, service_name: service?.name,
    start_at: instantOr(body.start_at), end_at: instantOr(body.end_at), start: typeof body.start === 'string' && WALL_TIME.test(body.start) ? body.start : null,
    timeZone: facts?.time_zone && body.timeZone === facts.time_zone ? facts.time_zone : null,
    created_at: instantOr(body.created_at),
  };
}

const DECISIONS = { accept: { from: ['requested'], to: 'confirmed', mail: 'accepted' }, decline: { from: ['requested'], to: 'declined', mail: 'declined' }, cancel: { from: ['requested', 'confirmed'], to: 'cancelled', mail: 'cancelled' } } as const;
export type BookingDecision = keyof typeof DECISIONS;
export const isBookingDecision = (v: unknown): v is BookingDecision => typeof v === 'string' && Object.prototype.hasOwnProperty.call(DECISIONS, v);

/**
 * The owner's decision on one booking: accept or decline one that waits, or cancel one. The booker is
 * mailed. `by` is who decides: the owner in person passes a place stop, and any other caller (an agent)
 * meets it with the stop's own 409 PLACE_AGENTS_STOPPED and its details (decided 2026-12-13).
 *
 * THE MAIL TAKES A TURN of the account's mail limit (services/account/limits.ts), because a booking put
 * back to `requested` can be decided any number of times. With no turn left, or while the account's mail
 * sending is blocked, the decision still holds, and the answer's `booker_mail` says why the mail did not
 * go out and when it can. The same decision sent again then changes nothing and mails the booker
 * (security review, item 37.5; Jouni, 2026-12-24).
 */
export async function decideBooking(deps: CompanyPublicDeps, company: CompanyRecord, bookingId: string, decision: BookingDecision, message: string | null | undefined, by: BookingDecider): Promise<Record<string, unknown>> {
  const { target } = await ownTarget(deps, company);
  const rule = DECISIONS[decision];
  const caller = bookingCaller(company, deps.config.nodeId, by.inPerson ? 'in-person' : undefined);
  const asCompanyError = (err: unknown): never => { if (err instanceof WorkspaceRowError) throw new CompanyPublicError(err.code, err.statusCode, err.message, err.details); throw err; };
  const facts = await readPublicFacts(deps, company);

  const done = await withCompanyLock(company.id, async () => {
    const row = await readRow(rowDepsOf(deps), caller, target.organism_id, target.ws, target.space, bookingId, readerOf(deps, caller)).catch(asCompanyError);
    const body = await wholeBody(deps, target, row);
    const status = STATUSES.find(s => s === body.status) ?? '';
    const start = str(body.start_at) ?? row.occurredAt;
    const contact = (await contactsOf(deps.storage, company.ownerGhii, company.id, start, start)).get(bookingId) ?? null;
    // The same decision again, for a booker its mail did not reach: only the mail goes. The row is
    // written as it is, so this meets the same row gate and place stop as the decision itself.
    const mailOnly = contact?.untold === decision && status === rule.to;
    mustBeDecidable(decision, status, mailOnly);
    const at = new Date().toISOString();
    const next: Record<string, unknown> = mailOnly ? body : { ...body, status: rule.to, decided_at: at, ...(rule.to === 'confirmed' ? {} : { cancelled: true }) };
    const out = await appendRows(rowDepsOf(deps), caller, {
      organismId: target.organism_id, wsId: target.ws, space: target.space, rows: [{ rowId: bookingId, occurredAt: row.occurredAt, body: next }],
    }).catch(asCompanyError);
    await keepDecisionOverNodeWrite(rowDepsOf(deps), [{
      subject: { kind: 'row', org: target.organism_id, ws: target.ws, space: out.namespace, id: bookingId },
      before: body, after: next, own: ['status', 'decided_at', 'cancelled'],
    }]);
    if (!contact) return { body: next, contact, turn: null };
    // After the decision is written: a refused turn holds the mail back and never the decision.
    const turn = await takeMailSendOnNode(by.principal ?? company.ownerGhii);
    // On the contact as it is stored now: one the retention job took meanwhile does not come back.
    await changeContact(deps.storage, company.ownerGhii, company.id, bookingId, contact.start, cur => {
      const kept: BookingContact = { ...cur };
      // A booking that will not take place keeps its contact a week, for a question about the decision.
      if (!mailOnly && rule.to !== 'confirmed') kept.remove_after = new Date(Date.parse(at) + CANCELLED_KEEP_DAYS * DAY).toISOString();
      if (turn.ok) delete kept.untold; else kept.untold = decision;
      return kept.remove_after !== cur.remove_after || kept.untold !== cur.untold ? kept : null;
    });
    return { body: next, contact, turn };
  });

  const answer = { booking_id: bookingId, status: rule.to };
  if (!done.contact || !done.turn) return { ...answer, booker_told: false };
  if (!done.turn.ok) {
    return { ...answer, booker_told: false, booker_mail: {
      code: done.turn.code,
      message: `The decision is stored, and the email to the booker did not go out. ${done.turn.message} Send the same decision again ${done.turn.code === 'RATE_LIMITED' ? 'after that' : 'when the account may send email again'}, and only the email goes out.`,
      ...(done.turn.retryAfterSec === undefined ? {} : { retry_after_sec: done.turn.retryAfterSec }),
    } };
  }
  const mailed = await sendBookerMail(done.contact.email, rule.mail, {
    company: facts?.name ?? company.name, service: str(done.body.service_name) ?? '', local_start: str(done.body.start) ?? '',
    time_zone: str(done.body.timeZone) ?? 'UTC', locale: done.contact.locale, reply_to: facts?.contact?.email ?? company.email,
  }, message, { turn: done.turn });
  return { ...answer, booker_told: mailed };
}

/** The refusal of a decision the booking's status does not take. `mailOnly`: the same decision again, for the mail. */
function mustBeDecidable(decision: BookingDecision, status: string, mailOnly: boolean): void {
  if (mailOnly || (DECISIONS[decision].from as readonly string[]).includes(status)) return;
  throw new CompanyPublicError('INVALID_STATE', 409, `This booking is ${status || 'not a booking'}, so it cannot be ${decision === 'accept' ? 'accepted' : decision === 'decline' ? 'declined' : 'cancelled'}.`, { status });
}

/**
 * Every check of decideBooking, with nothing stored and no mail: the booking is there, its status takes the
 * decision, and an agent meets the place stop. `settings` are the company's as the same call leaves them.
 */
export async function checkBookingDecision(
  deps: CompanyPublicDeps, company: CompanyRecord, settings: CompanySettings | null, bookingId: string, decision: BookingDecision, by: BookingDecider,
): Promise<void> {
  const target = settings ? targetOf(settings) : (await ownTarget(deps, company)).target;
  const caller = bookingCaller(company, deps.config.nodeId, by.inPerson ? 'in-person' : undefined);
  const row = await readRow(rowDepsOf(deps), caller, target.organism_id, target.ws, target.space, bookingId, readerOf(deps, caller)).catch((err: unknown) => {
    if (err instanceof WorkspaceRowError) throw new CompanyPublicError(err.code, err.statusCode, err.message, err.details);
    throw err;
  });
  const body = await wholeBody(deps, target, row);
  const status = STATUSES.find(s => s === body.status) ?? '';
  const start = str(body.start_at) ?? row.occurredAt;
  const contact = (await contactsOf(deps.storage, company.ownerGhii, company.id, start, start)).get(bookingId);
  mustBeDecidable(decision, status, contact?.untold === decision && status === DECISIONS[decision].to);
  const stopped = by.inPerson ? null : await placeStopRefusal(deps.storage, target.organism_id);
  if (stopped) throw new CompanyPublicError(stopped.code, stopped.status, stopped.message, stopped.details);
}

export type { Slot };

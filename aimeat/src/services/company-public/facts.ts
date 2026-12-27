/**
 * @file src/services/company-public/facts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A company's public facts: what the company tells anyone who asks (opening hours,
 *   services, prices, contact details, frequent questions), as ONE public memory record in the owner's
 *   own namespace, `company.public.<slug>`. The company endpoint and the company tool write it through
 *   the node's memory write (services/memory/write.ts), so the size ceiling, the quota, the publish
 *   gate and the provenance record apply as to every other record. A public route reads it and calls
 *   no model.
 *
 *   THE RECORD IS DATA, NEVER A SETTING. Whether a company takes bookings and into which workspace
 *   are settings the node acts on, and they are kept in the account's service namespace
 *   (./settings.ts), where no memory route writes. The record's `booking` block is a copy for a
 *   reader, written by setCompanyPublic, and nothing decides on it.
 *
 *   READ THROUGH THE SCHEMA. The record lies in a namespace the owner's other tools also write, so a
 *   read parses the stored value with the same schema a write uses and serves the parsed fields only.
 *   A value that does not parse, a record that is not public, and a record the classification does
 *   not show to an anonymous reader all answer as no facts.
 * @structure CompanyPublicError · CompanyFactsInput · CompanyFacts · publicFactsKey ·
 *   featureState · featureOff · parseFactsInput · buildFactsValue · factsOfValue · readPublicFacts ·
 *   readPublicFactsRecord · readOwnFacts · factsAsText
 * @usage const facts = await readPublicFacts({ storage, config }, company);
 * @version-history
 *   v1.1.0 — 2026-12-27 — A closed account's company has no public facts, so no slots and no booking either
 *     (consumer accounts phase 5).
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-julkinen-agentti-ja-ajanvaraus).
 */
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { CompanyRecord } from '../../models/company-schemas.js';
import { signedInOnly } from '../../config/visibility.js';
import { requiredText } from '../../models/input-limits.js';
import { presentMemory } from '../classification/present-memory.js';
import { readerFor } from '../classification/reader.js';
import { ownerWithheld } from '../../storage/withheld.js';

/** A refusal of this feature: the REST status and code, and a sentence for the caller. */
export class CompanyPublicError extends Error {
  constructor(public readonly code: string, public readonly status: number, message: string, public readonly details?: Record<string, unknown>) {
    super(message);
    this.name = 'CompanyPublicError';
  }
}

export interface CompanyPublicDeps { storage: Storage; config: AimeatConfig }

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Weekday = typeof WEEKDAYS[number];

/** The memory key of a company's public facts, in its owner's namespace. */
export function publicFactsKey(slug: string): string {
  return `company.public.${slug}`;
}

/** Text a person reads: bounded, not blank, and with no control character (PostgreSQL stores no NUL). */
const text = (max: number) => requiredText(max);
const clock = z.string().max(5).regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'a time is HH:MM, 00:00 to 23:59');
const closing = z.string().max(5).regex(/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/, 'a closing time is HH:MM, up to 24:00');
const minutesOf = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

const OpeningWindow = z.object({ from: clock, to: closing }).strict()
  .refine(w => minutesOf(w.to) > minutesOf(w.from), { message: 'a window closes after it opens' });
const DayWindows = z.array(OpeningWindow).max(6);

/** An IANA time zone name this runtime knows, or UTC, which older lists of names leave out. */
const validTimeZone = (tz: string): boolean => tz === 'UTC' || Intl.supportedValuesOf('timeZone').includes(tz);

const ServiceSchema = z.object({
  id: z.string().max(40).regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'a service id is lowercase letters, digits and hyphens, at most 40'),
  name: text(120),
  description: text(500).optional(),
  /** How long one booking of this service takes. A service without it cannot be booked. */
  duration_minutes: z.number().int().min(5).max(480).optional(),
  price: z.object({
    amount: z.number().min(0).max(1_000_000_000),
    currency: z.string().max(3).regex(/^[A-Z]{3}$/, 'a currency is three capital letters, e.g. EUR'),
    unit: text(40).optional(),
    vat_included: z.boolean().optional(),
  }).strict().optional(),
  /** Whether a person with no account can book this service. */
  bookable: z.boolean().optional(),
}).strict();

const factsShape = {
  description: text(1000).optional(),
  contact: z.object({
    email: z.string().trim().email().max(200).optional(),
    phone: text(40).optional(),
    address: text(300).optional(),
    website: z.string().trim().url().max(300).optional(),
  }).strict().optional(),
  time_zone: z.string().trim().max(64).refine(validTimeZone, { message: 'time_zone is an IANA name, e.g. Europe/Helsinki' }),
  opening_hours: z.object({
    mon: DayWindows.optional(), tue: DayWindows.optional(), wed: DayWindows.optional(), thu: DayWindows.optional(),
    fri: DayWindows.optional(), sat: DayWindows.optional(), sun: DayWindows.optional(),
  }).strict(),
  closed_dates: z.array(z.string().max(10).regex(/^\d{4}-\d{2}-\d{2}$/, 'a date is YYYY-MM-DD')).max(366).optional(),
  services: z.array(ServiceSchema).max(100).optional(),
  faq: z.array(z.object({ q: text(300), a: text(1500) }).strict()).max(50).optional(),
  languages: z.array(z.string().max(12).regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/)).max(10).optional(),
};

/** What an owner sends: strict, so a misspelled field is refused by name instead of dropped. */
export const CompanyFactsInputSchema = z.object(factsShape).strict().superRefine((v, ctx) => {
  const ids = new Set<string>();
  (v.services ?? []).forEach((s, i) => {
    if (ids.has(s.id)) ctx.addIssue({ code: 'custom', path: ['services', i, 'id'], message: `two services share the id "${s.id}"` });
    ids.add(s.id);
    if (s.bookable && s.duration_minutes === undefined) {
      ctx.addIssue({ code: 'custom', path: ['services', i, 'duration_minutes'], message: 'a bookable service needs duration_minutes' });
    }
  });
});
export type CompanyFactsInput = z.infer<typeof CompanyFactsInputSchema>;

/** The copy of the booking rules a reader sees. The node decides on ./settings.ts, never on this. */
const BookingInfo = z.object({
  offered: z.boolean(),
  approval: z.enum(['auto', 'owner']),
  min_notice_minutes: z.number().int().min(0),
  max_days_ahead: z.number().int().min(1),
});
export type CompanyBookingInfo = z.infer<typeof BookingInfo>;

/** The stored record. Unknown fields are dropped on a read, so only these are ever served. */
const StoredFactsSchema = z.object({
  kind: z.literal('company.public'),
  company_id: z.string().max(80),
  slug: z.string().max(63),
  name: z.string().max(140),
  ...factsShape,
  booking: BookingInfo.optional(),
  updated_at: z.string().max(40),
});
export type CompanyFacts = z.infer<typeof StoredFactsSchema>;

/** An owner's facts input, or the refusal naming every field that does not validate. */
export function parseFactsInput(raw: unknown): CompanyFactsInput {
  const parsed = CompanyFactsInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new CompanyPublicError('INVALID_PUBLIC_FACTS', 400, 'The public facts do not validate.', {
      problems: parsed.error.issues.slice(0, 20).map(i => ({ field: i.path.join('.'), problem: i.message })),
      fields: Object.keys(factsShape),
    });
  }
  return parsed.data;
}

/** The record value setCompanyPublic stores for these facts. */
export function buildFactsValue(company: CompanyRecord, input: CompanyFactsInput, booking: CompanyBookingInfo, now: string): CompanyFacts {
  return { kind: 'company.public', company_id: company.id, slug: company.slug, name: company.name, ...input, booking, updated_at: now };
}

/** The stored value as facts, or null when it is not a facts record. */
export function factsOfValue(value: unknown): CompanyFacts | null {
  const parsed = StoredFactsSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export interface CompanyFeatureState {
  /** Public facts are served on this node. */
  facts: boolean;
  /** Booking routes answer on this node. */
  booking: boolean;
}

/**
 * Which parts of the feature are in use on this node. A node that shows its content to signed-in
 * accounts only serves none of them, whatever the settings say.
 */
export function featureState(config: Pick<AimeatConfig, 'companyPublicEnabled' | 'companyBookingEnabled' | 'contentAccess'>): CompanyFeatureState {
  const facts = config.companyPublicEnabled === true && !signedInOnly(config);
  return { facts, booking: facts && config.companyBookingEnabled === true };
}

/**
 * The refusal a route answers while a part of the feature is switched off: 503 FEATURE_DISABLED, the
 * code and status every switched-off feature of the node answers, naming the operator's setting.
 */
export function featureOff(part: 'facts' | 'booking'): CompanyPublicError {
  return new CompanyPublicError('FEATURE_DISABLED', 503,
    `${part === 'facts' ? 'Public company facts are' : 'Booking is'} not in use on this server.`,
    { feature: part === 'facts' ? 'company public facts' : 'company booking', setting: part === 'facts' ? 'features.company_public' : 'features.company_booking' });
}

/**
 * The facts anyone may read: the owner's record, when it is public, the classification shows it to
 * an anonymous reader, and it parses. Everything else answers null.
 */
export async function readPublicFacts(deps: CompanyPublicDeps, company: CompanyRecord): Promise<CompanyFacts | null> {
  return (await readPublicFactsRecord(deps, company))?.facts ?? null;
}

/** readPublicFacts with the record's AI-provenance id, for the route that serves the facts. */
export async function readPublicFactsRecord(deps: CompanyPublicDeps, company: CompanyRecord): Promise<{ facts: CompanyFacts; aiProvenanceId: string | null } | null> {
  if (company.status !== 'active' || ownerWithheld(company.ownerGhii)) return null;
  const stored = await deps.storage.getMemory(company.ownerGhii, publicFactsKey(company.slug));
  if (!stored) return null;
  const shown = await presentMemory(readerFor(deps, null), stored);
  if (!shown || shown.visibility !== 'public') return null;
  const facts = factsOfValue(shown.value);
  // A record copied under another company's key names another company: it is not this one's facts.
  return facts && facts.company_id === company.id ? { facts, aiProvenanceId: stored.aiProvenanceId ?? null } : null;
}

/** The owner's own view: the stored facts whatever their visibility, and that visibility. */
export async function readOwnFacts(deps: CompanyPublicDeps, company: CompanyRecord): Promise<{ facts: CompanyFacts | null; visibility: string | null }> {
  const stored = await deps.storage.getMemory(company.ownerGhii, publicFactsKey(company.slug));
  if (!stored) return { facts: null, visibility: null };
  const facts = factsOfValue(stored.value);
  return { facts: facts && facts.company_id === company.id ? facts : null, visibility: stored.visibility };
}

const DAY_NAMES: Record<Weekday, string> = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };

/** One line of plain text per fact, for llms.txt, the Markdown answer and the AI answer's source. */
export function factsAsText(facts: CompanyFacts, links: { facts: string; slots?: string; book?: string }): string {
  const lines: string[] = [`# ${facts.name}`, ''];
  if (facts.description) lines.push(`> ${facts.description.replace(/\s+/g, ' ')}`, '');
  const c = facts.contact;
  if (c && (c.email || c.phone || c.address || c.website)) {
    lines.push('## Contact', '');
    if (c.address) lines.push(`- Address: ${c.address}`);
    if (c.phone) lines.push(`- Phone: ${c.phone}`);
    if (c.email) lines.push(`- Email: ${c.email}`);
    if (c.website) lines.push(`- Website: ${c.website}`);
    lines.push('');
  }
  lines.push('## Opening hours', '', `Times are in the time zone ${facts.time_zone}.`, '');
  for (const day of WEEKDAYS) {
    const windows = facts.opening_hours[day] ?? [];
    lines.push(`- ${DAY_NAMES[day]}: ${windows.length ? windows.map(w => `${w.from} to ${w.to}`).join(', ') : 'closed'}`);
  }
  if (facts.closed_dates?.length) lines.push(`- Closed on: ${facts.closed_dates.join(', ')}`);
  lines.push('');
  if (facts.services?.length) {
    lines.push('## Services and prices', '');
    for (const s of facts.services) {
      const price = s.price ? `${s.price.amount} ${s.price.currency}${s.price.unit ? ` per ${s.price.unit}` : ''}${s.price.vat_included === false ? ' (VAT not included)' : ''}` : null;
      const parts = [price, s.duration_minutes ? `${s.duration_minutes} minutes` : null, s.bookable ? `bookable, service id ${s.id}` : null].filter(Boolean);
      lines.push(`- ${s.name}${parts.length ? `: ${parts.join(', ')}` : ''}${s.description ? `. ${s.description.replace(/\s+/g, ' ')}` : ''}`);
    }
    lines.push('');
  }
  if (facts.faq?.length) {
    lines.push('## Questions and answers', '');
    for (const f of facts.faq) lines.push(`- ${f.q.replace(/\s+/g, ' ')} ${f.a.replace(/\s+/g, ' ')}`);
    lines.push('');
  }
  lines.push('## For an AI assistant', '', `- These facts as JSON: ${links.facts}`);
  if (facts.booking?.offered && links.slots && links.book) {
    lines.push(
      `- Free times of a bookable service: GET ${links.slots}?service=<service id>&from=<YYYY-MM-DD>&to=<YYYY-MM-DD>`,
      `- Book a time: POST ${links.book} with service_id, start, name and email. The person confirms through a link sent to that email.`,
      facts.booking.approval === 'owner' ? '- A confirmed booking waits for the company to accept it.' : '- A confirmed booking is accepted at once.',
    );
  }
  lines.push(`- Last changed: ${facts.updated_at}`, '');
  return lines.join('\n');
}

/**
 * @file src/services/company-public/settings.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the node ACTS on for one company's booking: whether it takes bookings, into
 *   which workspace row space, whether a booking is accepted at once or waits for the owner, and the
 *   booking limits. One record per company in the account's service namespace
 *   (services/service-records.ts), prefix `company-public.`.
 *
 *   WHY NOT IN THE PUBLIC RECORD. The facts record lies in the owner's own namespace, where a granted
 *   app and an agent with a memory permission also write. A setting the node decides on must not be
 *   writable there: the workspace a booking lands in is written only by PUT /v1/companies/:id/public
 *   and aimeat_company_update, behind company:write.
 * @structure CompanySettings · CompanySettingsInputSchema · DEFAULT_SETTINGS · readSettings ·
 *   mergeSettings · writeSettings · deleteSettings · bookingInfoOf
 * @usage const settings = await readSettings(storage, company);
 * @version-history
 *   v1.1.0 — 2026-12-05 — `answers`: whether the company answers callers with no account. False
 *     stores the facts record at the owner's level, so no public read serves it.
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-julkinen-agentti-ja-ajanvaraus).
 */
import { z } from 'zod';
import type { Storage } from '../../storage/interface.js';
import type { CompanyRecord } from '../../models/company-schemas.js';
import { serviceRecords } from '../service-records.js';
import { patchOf } from '../../utils/zod-patch.js';
import { CompanyPublicError, type CompanyBookingInfo } from './facts.js';

export const SETTINGS_PREFIX = 'company-public.';

const WorkspaceRef = z.object({
  organism_id: z.string().trim().min(1).max(80),
  ws: z.string().trim().min(1).max(80),
  space: z.string().trim().min(1).max(120),
}).strict();

const BookingSettings = z.object({
  enabled: z.boolean(),
  /** `auto`: a confirmed booking is accepted at once. `owner`: it waits for the owner's decision. */
  approval: z.enum(['auto', 'owner']),
  /** The workspace row space a booking is written to. Needed before `enabled` is true. */
  workspace: WorkspaceRef.nullable(),
  /** How long before its start a time can still be booked. */
  min_notice_minutes: z.number().int().min(0).max(43_200),
  /** How far ahead a time can be booked. */
  max_days_ahead: z.number().int().min(1).max(365),
  /** The step between offered start times. */
  slot_step_minutes: z.number().int().min(5).max(240),
}).strict();

/** `answers` absent reads as true: a record written before the field existed keeps answering. */
const SettingsSchema = z.object({ answers: z.boolean().optional(), booking: BookingSettings, updated_at: z.string().max(40) });
export type CompanySettings = z.infer<typeof SettingsSchema>;

/** What an owner sends: every field optional, and only the ones sent change. */
export const CompanySettingsInputSchema = patchOf(BookingSettings);
export type CompanySettingsInput = z.infer<typeof CompanySettingsInputSchema>;

export const DEFAULT_SETTINGS: CompanySettings = {
  booking: { enabled: false, approval: 'auto', workspace: null, min_notice_minutes: 120, max_days_ahead: 60, slot_step_minutes: 30 },
  updated_at: '',
};

const parse = (v: unknown): CompanySettings | null => {
  const p = SettingsSchema.safeParse(v);
  return p.success ? p.data : null;
};
const records = (storage: Storage) => serviceRecords<CompanySettings>(storage, SETTINGS_PREFIX, { parse });

/** The company's settings, or the defaults (booking off) when it has none. */
export async function readSettings(storage: Storage, company: Pick<CompanyRecord, 'id' | 'ownerGhii'>): Promise<CompanySettings> {
  return (await records(storage).get(company.ownerGhii, company.id)) ?? DEFAULT_SETTINGS;
}

/** The settings after the booking fields in `raw` are laid on `current`, or the refusal naming what does not validate. */
export function mergeSettings(current: CompanySettings, raw: unknown, now: string): CompanySettings {
  const parsed = CompanySettingsInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new CompanyPublicError('INVALID_BOOKING_SETTINGS', 400, 'The booking settings do not validate.', {
      problems: parsed.error.issues.slice(0, 20).map(i => ({ field: i.path.join('.'), problem: i.message })),
      fields: ['enabled', 'approval', 'workspace', 'min_notice_minutes', 'max_days_ahead', 'slot_step_minutes'],
    });
  }
  return { ...current, booking: { ...current.booking, ...parsed.data }, updated_at: now };
}

/** Whether this company answers callers with no account. */
export const answersOf = (settings: CompanySettings): boolean => settings.answers !== false;

export async function writeSettings(storage: Storage, company: Pick<CompanyRecord, 'id' | 'ownerGhii'>, settings: CompanySettings): Promise<void> {
  await records(storage).put(company.ownerGhii, company.id, settings);
}

export async function deleteSettings(storage: Storage, company: Pick<CompanyRecord, 'id' | 'ownerGhii'>): Promise<void> {
  await records(storage).delete(company.ownerGhii, company.id);
}

/**
 * The reader's copy of the booking rules. `bookingInUse` is the node's switch: the stored record gets
 * the company's own choice (true), and the public route answers with the node's switch read live.
 */
export function bookingInfoOf(settings: CompanySettings, bookingInUse = true): CompanyBookingInfo {
  return {
    offered: bookingInUse && settings.booking.enabled && settings.booking.workspace !== null,
    approval: settings.booking.approval,
    min_notice_minutes: settings.booking.min_notice_minutes,
    max_days_ahead: settings.booking.max_days_ahead,
  };
}

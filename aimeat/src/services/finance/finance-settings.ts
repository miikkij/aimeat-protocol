/**
 * @file src/services/finance/finance-settings.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner's finance settings, in one record and through one route
 *   (GET and PUT /v1/finance/settings, the PUT by the owner in person):
 *
 *   - `sendWaitsForOwner`. Absent or false (the default, as before the setting existed): the owner's
 *     agents and apps that hold finance:write send invoices and quotes on their own. True: a send by
 *     anything but the owner in person waits for the owner (send-approval.ts).
 *   - `reminders`: whether an overdue invoice gets a payment reminder proposal (`propose`, default
 *     true), how many days past its due date (`afterDays`, default 7, 0 to 90), and whether a reminder
 *     is mailed without the owner's approval (`autoSend`, default false) (payment-reminders/reminders.ts).
 *
 *   ONE RECORD. `finance.settings` under the owner (the reserved `finance.` prefix: no memory write of
 *   an agent or an app reaches it). The reminder settings used to live in the reminder record
 *   (`finance.reminders`, its `settings`); an owner whose finance settings do not hold `reminders` yet
 *   reads them from there, and the first write copies them over, so nobody's choice is lost.
 * @structure ReminderSettings · FinanceSettings · REMINDER_DEFAULTS · readFinanceSettings · writeFinanceSettings ·
 *   parseFinanceSettingsBody · financeSettingsView
 * @usage const { sendWaitsForOwner, reminders } = await readFinanceSettings(storage, ownerGhii);
 * @version-history
 *   v1.0.0 — 2026-12-06 — Initial: the send setting moved here from send-approval.ts, and the reminder
 *     settings from the reminder record, so the finance settings are one record and one route.
 */
import type { Storage } from '../../storage/interface.js';
import { FinanceError } from './errors.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';

const SETTINGS_KEY = 'finance.settings';
/** Where the reminder settings were kept before they joined the finance settings. */
const LEGACY_REMINDERS_KEY = 'finance.reminders';

export interface ReminderSettings {
  /** True (the default): an overdue invoice gets a reminder proposal. False: none is made. */
  propose: boolean;
  /** How many days past the due date an invoice is when its reminder is proposed (default 7). */
  afterDays: number;
  /** True: a reminder is mailed without the owner's approval. False (the default): the owner approves each. */
  autoSend: boolean;
}

export interface FinanceSettings {
  /** True: a send by the owner's agents and apps waits for the owner's approval. False (the default): they send at once. */
  sendWaitsForOwner: boolean;
  reminders: ReminderSettings;
}

export const REMINDER_DEFAULTS: ReminderSettings = { propose: true, afterDays: 7, autoSend: false };

const validDays = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 90;

function parseReminders(v: unknown): ReminderSettings | null {
  if (!v || typeof v !== 'object') return null;
  const s = v as Partial<ReminderSettings>;
  return { propose: s.propose !== false, afterDays: validDays(s.afterDays) ? s.afterDays : REMINDER_DEFAULTS.afterDays, autoSend: s.autoSend === true };
}

type Stored = { sendWaitsForOwner: boolean; reminders: ReminderSettings | null };
const parseStored = (v: unknown): Stored => {
  const o = (v && typeof v === 'object' ? v : {}) as { sendWaitsForOwner?: unknown; reminders?: unknown };
  return { sendWaitsForOwner: o.sendWaitsForOwner === true, reminders: parseReminders(o.reminders) };
};

/** The reminder settings an owner chose before they joined this record, or the defaults. */
async function legacyReminders(storage: Storage, ownerGhii: string): Promise<ReminderSettings> {
  const book = (await storage.getMemory(ownerGhii, LEGACY_REMINDERS_KEY))?.value as { settings?: unknown } | undefined;
  return parseReminders(book?.settings) ?? { ...REMINDER_DEFAULTS };
}

export async function readFinanceSettings(storage: Storage, ownerGhii: string): Promise<FinanceSettings> {
  const s = parseStored((await storage.getMemory(ownerGhii, SETTINGS_KEY))?.value);
  return { sendWaitsForOwner: s.sendWaitsForOwner, reminders: s.reminders ?? await legacyReminders(storage, ownerGhii) };
}

export interface FinanceSettingsPatch {
  sendWaitsForOwner?: boolean;
  reminders?: Partial<ReminderSettings>;
}

/** Change the owner's finance settings. The caller has already established that this is the owner in person. */
export async function writeFinanceSettings(storage: Storage, ownerGhii: string, patch: FinanceSettingsPatch): Promise<FinanceSettings> {
  const r = patch.reminders ?? {};
  if (r.afterDays !== undefined && !validDays(r.afterDays)) {
    throw new FinanceError('INVALID_SETTINGS', 400, 'after_days is a whole number of days, 0 to 90');
  }
  // Read before the write: the settings the owner chose in the old place are the base of the new.
  const legacy = await legacyReminders(storage, ownerGhii);
  const stored = await updateRecord(storage, ownerGhii, SETTINGS_KEY, parseStored, (cur) => {
    const base = cur.reminders ?? legacy;
    const reminders: ReminderSettings = {
      propose: typeof r.propose === 'boolean' ? r.propose : base.propose,
      afterDays: r.afterDays ?? base.afterDays,
      autoSend: typeof r.autoSend === 'boolean' ? r.autoSend : base.autoSend,
    };
    const next: Stored = { sendWaitsForOwner: typeof patch.sendWaitsForOwner === 'boolean' ? patch.sendWaitsForOwner : cur.sendWaitsForOwner, reminders };
    return JSON.stringify(next) === JSON.stringify(cur) ? UNCHANGED : next;
  }, { tag: 'finance' });
  return { sendWaitsForOwner: stored.sendWaitsForOwner, reminders: stored.reminders ?? legacy };
}

const BODY_FIELDS = ['send_waits_for_owner', 'reminders_propose', 'reminders_after_days', 'reminders_auto_send'] as const;

/** PUT /v1/finance/settings: the fields sent, each checked; anything else is refused by name. */
export function parseFinanceSettingsBody(body: unknown): FinanceSettingsPatch | { invalid: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const unknown = Object.keys(b).filter(k => !(BODY_FIELDS as readonly string[]).includes(k));
  if (unknown.length) return { invalid: `Unknown field ${unknown.join(', ')}. The settings are ${BODY_FIELDS.join(', ')}.` };
  if (!BODY_FIELDS.some(k => b[k] !== undefined)) return { invalid: `Send at least one of ${BODY_FIELDS.join(', ')}.` };
  for (const k of ['send_waits_for_owner', 'reminders_propose', 'reminders_auto_send'] as const) {
    if (b[k] !== undefined && typeof b[k] !== 'boolean') return { invalid: `${k} is true or false` };
  }
  if (b.reminders_after_days !== undefined && !validDays(b.reminders_after_days)) return { invalid: 'reminders_after_days is a whole number of days, 0 to 90' };
  const reminders: Partial<ReminderSettings> = {
    ...(b.reminders_propose !== undefined ? { propose: b.reminders_propose as boolean } : {}),
    ...(b.reminders_after_days !== undefined ? { afterDays: b.reminders_after_days as number } : {}),
    ...(b.reminders_auto_send !== undefined ? { autoSend: b.reminders_auto_send as boolean } : {}),
  };
  return {
    ...(b.send_waits_for_owner !== undefined ? { sendWaitsForOwner: b.send_waits_for_owner as boolean } : {}),
    ...(Object.keys(reminders).length ? { reminders } : {}),
  };
}

/** The settings as the routes and the tool answer them: snake case, the reminder fields flat. */
export function financeSettingsView(s: FinanceSettings): Record<string, unknown> {
  return {
    send_waits_for_owner: s.sendWaitsForOwner,
    reminders_propose: s.reminders.propose, reminders_after_days: s.reminders.afterDays, reminders_auto_send: s.reminders.autoSend,
  };
}

/**
 * @file src/services/intake/internal/form-settings.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The settings of a stored public intake form in the names the define call takes them by,
 *   and which of them a define call left out.
 *
 *   WHY. Defining a form again replaces the whole form, so a setting the call leaves out goes back to
 *   its default: a form that held submissions for review published them, and a daily limit or a hidden
 *   spam field was gone. The list did not show those settings, so a caller could not send them again.
 *   The list answers them now (form-list.ts), and the define answer names what went back to its
 *   default (form-define.ts). Both read the settings here.
 * @structure StoredFormSettings · FormSettings · formSettingsOf · settingsLeftOut
 * @usage
 *   const { required_fields, defaults } = formSettingsOf(form);
 *   const names = settingsLeftOut(existing, body);   // ['mode', 'max_per_day', 'thread.ttl_days']
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 97).
 */
import { THREAD_DEFAULTS, type IntakeThreadConfig } from '../thread.js';

/** The part of a stored form config these functions read (form-define.ts IntakeFormConfig). */
export interface StoredFormSettings {
  allowedFields: string[]; requiredFields: string[]; defaults: Record<string, unknown>;
  mode: string; enabled: boolean; honeypotField: string | null; maxPerDay: number | null; title: string;
  fields: Array<{ key: string }>; successMessage: string; redirectUrl: string | null;
  thread?: IntakeThreadConfig | null;
}

/** The settings beside the ones every list entry has. One that is at its default is left out. */
export interface FormSettings {
  required_fields?: string[]; defaults?: Record<string, unknown>; fields?: Array<{ key: string }>;
  honeypot_field?: string; max_per_day?: number; success_message?: string; redirect_url?: string;
  /** The conversation settings, in the shape the define call takes them in `thread`. */
  thread_settings?: {
    reply_namespace: string; signal_namespace: string;
    max_turns: number; max_chars: number; ttl_days: number; max_agent_turns_per_day: number;
  };
}

/** The settings of a stored form that are not at their default. */
export function formSettingsOf(form: StoredFormSettings): FormSettings {
  const out: FormSettings = {};
  // A manager may also store a config with a plain memory write, so the shapes are asked, not assumed.
  if (Array.isArray(form.requiredFields) && form.requiredFields.length) out.required_fields = form.requiredFields;
  if (form.defaults && typeof form.defaults === 'object' && Object.keys(form.defaults).length) out.defaults = form.defaults;
  // A form defined without `fields` stores one plain entry per allowed field.
  const plain = JSON.stringify((Array.isArray(form.allowedFields) ? form.allowedFields : []).map(key => ({ key })));
  if (Array.isArray(form.fields) && JSON.stringify(form.fields) !== plain) out.fields = form.fields;
  if (form.honeypotField) out.honeypot_field = form.honeypotField;
  if (form.maxPerDay) out.max_per_day = form.maxPerDay;
  if (form.successMessage) out.success_message = form.successMessage;
  if (form.redirectUrl) out.redirect_url = form.redirectUrl;
  if (form.thread) {
    const t = form.thread;
    out.thread_settings = {
      reply_namespace: t.replyNamespace, signal_namespace: t.signalNamespace,
      max_turns: t.maxTurns, max_chars: t.maxChars, ttl_days: t.ttlDays, max_agent_turns_per_day: t.maxAgentTurnsPerDay,
    };
  }
  return out;
}

const THREAD_NUMBERS = [
  ['max_turns', THREAD_DEFAULTS.maxTurns], ['max_chars', THREAD_DEFAULTS.maxChars],
  ['ttl_days', THREAD_DEFAULTS.ttlDays], ['max_agent_turns_per_day', THREAD_DEFAULTS.maxAgentTurnsPerDay],
] as const;

/**
 * The settings the stored form had and a new definition does not name, so they go back to their
 * defaults. A setting sent as null or empty is a choice, and is not in the list.
 */
export function settingsLeftOut(stored: StoredFormSettings, body: Record<string, unknown>): string[] {
  const { thread_settings: thread, ...plain } = formSettingsOf(stored);
  const had = [
    ...(stored.mode === 'draft' ? ['mode'] : []),
    ...(stored.enabled === false ? ['enabled'] : []),
    ...(stored.title ? ['title'] : []),
    ...Object.keys(plain),
    ...(thread ? ['thread'] : []),
  ];
  const left = had.filter(name => body[name] === undefined);
  const sent = body.thread;
  if (thread && sent && typeof sent === 'object') {
    for (const [name, byDefault] of THREAD_NUMBERS) {
      if (thread[name] !== byDefault && (sent as Record<string, unknown>)[name] === undefined) left.push(`thread.${name}`);
    }
  }
  return left;
}

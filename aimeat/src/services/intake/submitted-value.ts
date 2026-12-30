/**
 * @file src/services/intake/submitted-value.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The kind and the size of what a public form holds: the values a visitor submits, and the
 *   field list and the texts the form's author gives it.
 *
 *   A visitor has no account, so the contract check of the request body does not refuse for them
 *   (middleware/openapi-body-guard.ts), and until 2026-12-30 only a text had a limit here: a list or an
 *   object went into the owner's workspace as sent, up to the size of the request. The kinds a form
 *   takes: text, a number, yes or no, and a list or a small object (the ticks of a check-box list).
 * @structure SUBMITTED_VALUE_MAX · SUBMITTED_RECORD_MAX · submittedValue(value, field) · recordTooLarge(record) ·
 *   FormField · formFields(raw) · formFieldsProblem(raw) · formTextProblem(body)
 * @usage
 *   const got = submittedValue(body[name], field); if (!got.ok) return refuse(400, got.problem);
 *   const problem = formFieldsProblem(body.fields) ?? formTextProblem(body);
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial; stripControls moved from routes/organisms/intake.ts (security review
 *     portion 98, V7-C, V8-6, V8-12).
 */
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { flagValue, listValue, numberValue, objectValue, textValue } from '../../utils/stored-value.js';

/** The most characters of one submitted value; a value that is no text is counted as its JSON. */
export const SUBMITTED_VALUE_MAX = 8_000;
/** The most characters of one whole submission as JSON, the form's own defaults included. */
export const SUBMITTED_RECORD_MAX = 64_000;
/** The fields one form shows, as many as a submission may hold. */
const FIELDS_MAX = 60;
/** The most characters of a field's name. A form over a schema of another system can have long ones. */
const FIELD_NAME_MAX = INPUT_LIMITS.line;
/** The choices of one select or radio field. */
const OPTIONS_MAX = 200;

/** One field of a form, as its page draws it. */
export interface FormField { key: string; label?: string; type?: string; required?: boolean; options?: unknown[]; maxLength?: number }

/** Without the C0 control characters, tab, newline and return kept. PostgreSQL cannot store a NUL at all. */
function stripControls(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}

/** One submitted value as it is stored, or why it is not taken. `problem` follows the field's name in a sentence. */
export function submittedValue(value: unknown, field?: Pick<FormField, 'maxLength'>): { ok: true; value: unknown } | { ok: false; problem: string } {
  if (typeof value === 'string') {
    const max = field?.maxLength ? Math.min(field.maxLength, SUBMITTED_VALUE_MAX) : SUBMITTED_VALUE_MAX;
    return value.length > max ? { ok: false, problem: 'is too long' } : { ok: true, value: stripControls(value) };
  }
  if (typeof value === 'number') return Number.isFinite(value) ? { ok: true, value } : { ok: false, problem: 'is not a number' };
  if (typeof value === 'boolean') return { ok: true, value };
  return JSON.stringify(value).length > SUBMITTED_VALUE_MAX ? { ok: false, problem: 'is too long' } : { ok: true, value };
}

export const recordTooLarge = (record: Record<string, unknown>): boolean => JSON.stringify(record).length > SUBMITTED_RECORD_MAX;

/** One choice of a field: text or a number, or an object with a value and a label. */
const isOption = (v: unknown): boolean =>
  v !== null && ['string', 'number', 'boolean', 'object'].includes(typeof v) && JSON.stringify(v).length <= INPUT_LIMITS.line;

function formField(raw: unknown): FormField | undefined {
  const f = objectValue(raw);
  const key = textValue(f?.key, FIELD_NAME_MAX);
  if (!f || !key) return undefined;
  return {
    key, label: textValue(f.label, INPUT_LIMITS.title), type: textValue(f.type, INPUT_LIMITS.name), required: flagValue(f.required),
    maxLength: numberValue(f.maxLength, 1),
    options: Array.isArray(f.options) ? f.options.filter(isOption).slice(0, OPTIONS_MAX) : undefined,
  };
}

/** The fields of a stored form. An entry that is no field is left out, and the others are shown. */
export function formFields(raw: unknown): FormField[] {
  return listValue(raw, FIELDS_MAX, formField) ?? [];
}

/** Why a field list an author sent is not one, or null. A form without a list shows its allowed fields. */
export function formFieldsProblem(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw) || raw.length > FIELDS_MAX) return `fields is a list of at most ${FIELDS_MAX} entries, each { key, label, type, required, options, maxLength }.`;
  for (const [i, entry] of raw.entries()) {
    const f = objectValue(entry);
    if (!f || !textValue(f.key, FIELD_NAME_MAX)) return `fields[${i}] needs a key: the name of an allowed field, at most ${FIELD_NAME_MAX} characters.`;
    if (typeof f.label === 'string' && f.label.length > INPUT_LIMITS.title) return `fields[${i}].label has at most ${INPUT_LIMITS.title} characters.`;
    if (Array.isArray(f.options) && (f.options.length > OPTIONS_MAX || !f.options.every(isOption))) return `fields[${i}].options has at most ${OPTIONS_MAX} choices, each at most ${INPUT_LIMITS.line} characters.`;
  }
  return null;
}

/** Why a text or the defaults of a form an author sent are too large, or null. */
export function formTextProblem(body: Record<string, unknown>): string | null {
  const texts: Array<[string, number]> = [['title', INPUT_LIMITS.title], ['success_message', INPUT_LIMITS.description], ['redirect_url', INPUT_LIMITS.url], ['honeypot_field', FIELD_NAME_MAX]];
  for (const [name, max] of texts) {
    const v = body[name];
    if (typeof v === 'string' && v.length > max) return `${name} has at most ${max} characters.`;
  }
  // An address with a scheme of its own (`javascript:`) is no page to go to; `localhost:3000` is a host and a port.
  if (typeof body.redirect_url === 'string' && /^\s*(?!https?:)[a-z][a-z0-9+.-]*:(?!\d)/i.test(body.redirect_url)) {
    return 'redirect_url is a web address that begins with https:// or http://, or a path of the page that sends the form.';
  }
  for (const name of ['allowed_fields', 'required_fields']) {
    const v = body[name];
    if (Array.isArray(v) && (v.length > FIELDS_MAX || v.some(x => typeof x === 'string' && x.length > FIELD_NAME_MAX))) return `${name} has at most ${FIELDS_MAX} names of at most ${FIELD_NAME_MAX} characters.`;
  }
  if (body.defaults && typeof body.defaults === 'object' && JSON.stringify(body.defaults).length > SUBMITTED_RECORD_MAX / 2) return `defaults has at most ${SUBMITTED_RECORD_MAX / 2} characters as JSON.`;
  return null;
}

/**
 * @file src/models/validation-issues.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The 400 a request gets when its body breaks a schema: one entry per field, each with
 *   the field's path, a code a client branches on, the limit when there is one, and a sentence in
 *   the caller's language. Shared by validateBody, the routes that call `safeParse` themselves and
 *   the request-level input guard, so a form gets the same answer from every route.
 *
 *   THE SHAPE. `error.details` is `[{ path, code, message, max?, min? }]`. `path` is the field's
 *   dotted path in the body ("title", "items.2.name"; "" for the body itself), which is the name a
 *   form gives its field, so a page puts each message beside its field with no code of its own
 *   (public/js/field-errors.js). `message` and the envelope's `error.message` follow the caller's
 *   language (?lang=, the aimeat-lang cookie, Accept-Language); `code` never changes with it.
 *
 *   Codes: too_long, too_short, required, blank, control_char, nul_byte, invalid_unicode,
 *   unknown_field, invalid_type, invalid_format, invalid_value, invalid.
 * @structure validationDetails(issues, input, locale) · validationFailure(nodeId, details, locale) ·
 *   requestLocale(req) · ValidationDetail
 * @usage if (!parsed.success) { const l = requestLocale(req); res.status(400).json(validationFailure(config.nodeId, validationDetails(parsed.error.issues, req.body, l), l)); return; }
 * @version-history
 *   2026-12-26 — At most 200 entries, at most 20 for the items of one list, and the message has the real count
 *     (security review U8, F-de01e7e7d6). Of a union, a form refused for a reason of its own is the one named.
 *   v1.1.0 — 2026-12-22 — A field that takes several forms (an object or a list of them) names what is
 *     wrong inside the form that was sent; it answered only "Invalid input".
 *   v1.0.0 — 2026-10-27 — Initial (wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 */
import type { Request } from 'express';
import type { z } from 'zod';
import { createT, resolveLocale, type Locale } from '../i18n.js';
import { error, type AimeatResponse } from '../middleware/envelope.js';
import { TEXT_REASON } from './input-limits.js';

export interface ValidationDetail {
    path: string;
    code: string;
    message: string;
    max?: number;
    min?: number;
}

/** The caller's language, as the pages and the server's own words decide it. */
export function requestLocale(req: Request): Locale {
    const lang = typeof req.query?.lang === 'string' ? req.query.lang : undefined;
    return resolveLocale(lang, req.headers.cookie, req.headers['accept-language']);
}

/** Whether `path` names nothing in `input`: the field was left out, not sent wrong. */
function absent(input: unknown, path: readonly PropertyKey[]): boolean {
    let cur: unknown = input;
    for (const key of path) {
        if (cur === null || typeof cur !== 'object') return true;
        cur = (cur as Record<PropertyKey, unknown>)[key];
    }
    return cur === undefined;
}

const REASONS = new Set<string>(Object.values(TEXT_REASON));

/**
 * Of a field that takes several forms (an object or a list of them), the problems of the one form the
 * value has: the forms whose own type did not match are left out. When several remain, the one the
 * schema refused with a sentence of its own (a signal over its size). Undefined otherwise.
 */
function nearestForm(forms: ReadonlyArray<readonly z.core.$ZodIssue[]>): readonly z.core.$ZodIssue[] | undefined {
    const same = forms.filter(issues => issues.length > 0 && !issues.some(i => i.code === 'invalid_type' && i.path.length === 0));
    if (same.length === 1) return same[0];
    const said = same.filter(issues => issues.every(i => i.code === 'custom' && i.path.length === 0));
    return said.length === 1 ? said[0] : undefined;
}

/**
 * How many entries one answer has. One body can be wrong in hundreds of thousands of places, and an entry for
 * each made the answer many times the size of the request. A place is one field, or one field of every
 * item of a list; the entries under a field (`items.3.name`) leave room for the form's own fields.
 */
const LIMITS = { all: 200, nested: 120, perPlace: 20, pathChars: 300 } as const;

/** The most problems an answer lists, for POST /v1/validate too. */
export const ISSUES_SHOWN_MAX = LIMITS.all;

/** The entries of an answer. `total`: how many problems there were, when some of them have no entry. */
type Details = ValidationDetail[] & { total?: number };

/** The entries taken so far, across the forms of a union and their own issues. */
class Taken {
    readonly out: ValidationDetail[] = [];
    total = 0;
    private nested = 0;
    private readonly places = new Map<string, number>();

    /** Counts one problem; true when it gets an entry. `under` puts the problems of one place together. */
    room(path: readonly PropertyKey[], under = ''): boolean {
        this.total++;
        if (this.out.length >= LIMITS.all || (path.length > 1 && this.nested >= LIMITS.nested)) return false;
        const place = path.map(p => (typeof p === 'number' ? '*' : String(p).slice(0, 100))).join('.') + under;
        const had = this.places.get(place) ?? 0;
        if (had >= LIMITS.perPlace) return false;
        this.places.set(place, had + 1);
        if (path.length > 1) this.nested++;
        return true;
    }
}

/** A problem's path as text, cut when a key in it is very long. */
export const pathText = (path: readonly PropertyKey[]): string => {
    const text = path.map(String).join('.');
    return text.length > LIMITS.pathChars ? `${text.slice(0, LIMITS.pathChars)}...` : text;
};

/**
 * One entry per problem up to LIMITS, in the caller's language. `input` is what was parsed, so a missing
 * field reads as required.
 */
export function validationDetails(issues: readonly z.core.$ZodIssue[], input: unknown, locale: Locale): Details {
    const taken = new Taken();
    collect(issues, input, locale, taken);
    return taken.total > taken.out.length ? Object.assign(taken.out, { total: taken.total }) : taken.out;
}

function collect(issues: readonly z.core.$ZodIssue[], input: unknown, locale: Locale, taken: Taken): void {
    const t = createT(locale);
    const { out } = taken;
    for (const issue of issues) {
        if (issue.code === 'unrecognized_keys') {
            for (const key of issue.keys) {
                if (taken.room(issue.path, '.?')) out.push({ path: pathText([...issue.path, key]), code: 'unknown_field', message: t('validation.unknownField') });
            }
            continue;
        }
        if (issue.code === 'invalid_union') {
            const nearest = nearestForm(issue.errors);
            if (nearest) { collect(nearest.map(i => ({ ...i, path: [...issue.path, ...i.path] })), input, locale, taken); continue; }
        }
        if (!taken.room(issue.path)) continue;
        const path = pathText(issue.path);
        switch (issue.code) {
            case 'too_big': {
                const max = Number(issue.maximum);
                const text = issue.origin === 'string';
                out.push({ path, code: 'too_long', max, message: t(text ? 'validation.tooLong' : 'validation.tooMany', { n: max }) });
                break;
            }
            case 'too_small': {
                const min = Number(issue.minimum);
                if (issue.origin === 'string' && min === 1) out.push({ path, code: 'required', min, message: t('validation.required') });
                else out.push({ path, code: 'too_short', min, message: t(issue.origin === 'string' ? 'validation.tooShort' : 'validation.tooFew', { n: min }) });
                break;
            }
            case 'invalid_type':
                if (absent(input, issue.path)) out.push({ path, code: 'required', message: t('validation.required') });
                else out.push({ path, code: 'invalid_type', message: t('validation.invalidType', { expected: issue.expected }) });
                break;
            case 'invalid_format':
                out.push({ path, code: 'invalid_format', message: t('validation.invalidFormat') });
                break;
            case 'invalid_value':
                out.push({ path, code: 'invalid_value', message: t('validation.invalidValue') });
                break;
            case 'custom': {
                const reason = typeof issue.params?.reason === 'string' ? issue.params.reason : '';
                if (REASONS.has(reason)) out.push({ path, code: reason, message: t(`validation.${reasonKey(reason)}`) });
                else out.push({ path, code: 'invalid', message: issue.message });
                break;
            }
            default:
                out.push({ path, code: 'invalid', message: issue.message });
        }
    }
}

function reasonKey(reason: string): string {
    return reason.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
}

/** The 400 envelope: VALIDATION_ERROR, a sentence with the number of problems, and the details. */
export function validationFailure(nodeId: string, details: Details, locale: Locale): AimeatResponse {
    const t = createT(locale);
    const only = details.length === 1 ? details[0] : undefined;
    const message = only
        ? (only.path ? t('validation.oneField', { field: only.path, problem: only.message }) : only.message)
        : t('validation.failed', { n: details.total ?? details.length });
    return error(nodeId, 'VALIDATION_ERROR', message, 400, details);
}

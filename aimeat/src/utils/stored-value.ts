/**
 * @file src/utils/stored-value.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reads a value of unknown origin field by field: each function answers the value in its
 *   own type and size, or `undefined`.
 *
 *   WHY. A memory record, a file's JSON, another node's answer and a model's answer hold whatever
 *   their writer put there. A reader that asserts a type (`value as Offering`) passes a number or an
 *   object on as text, and the first `.split` or template literal throws: one record then stops a
 *   list for every account that shares it. A reader built from these functions leaves out what does
 *   not fit, so the row reads as incomplete and the other rows still answer.
 *
 *   No function here throws, whatever it is given, an object whose `toString` is not a function
 *   included. A text is cut only by `cutText`; `textValue` refuses one that is too long.
 * @structure objectValue · textValue · cutText · numberValue · wholeValue · flagValue · oneOfValue ·
 *   dateValue · listValue · textList
 * @usage const v = objectValue(rec.value); const id = textValue(v?.offeringId, INPUT_LIMITS.id);
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */

/** The value when it is an object that is no list, else undefined. */
export function objectValue(raw: unknown): Record<string, unknown> | undefined {
    return raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined;
}

/** A text of 1 to `max` characters. An empty or a longer text is undefined: use it for ids and keys. */
export function textValue(raw: unknown, max: number): string | undefined {
    return typeof raw === 'string' && raw.length > 0 && raw.length <= max ? raw : undefined;
}

/** A text cut at `max` characters, for words that are only shown. An empty text stays empty. */
export function cutText(raw: string, max: number): string;
export function cutText(raw: unknown, max: number): string | undefined;
export function cutText(raw: unknown, max: number): string | undefined {
    if (typeof raw !== 'string') return undefined;
    if (raw.length <= max) return raw;
    // A cut between the two halves of a surrogate pair leaves a text PostgreSQL refuses.
    const last = raw.charCodeAt(max - 1);
    return raw.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/** A finite number from `min` to `max`. A number written as text is undefined. */
export function numberValue(raw: unknown, min = -Number.MAX_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER): number | undefined {
    return typeof raw === 'number' && Number.isFinite(raw) && raw >= min && raw <= max ? raw : undefined;
}

/** A whole number from `min` to `max`. */
export function wholeValue(raw: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): number | undefined {
    return Number.isSafeInteger(raw) ? numberValue(raw, min, max) : undefined;
}

/** true or false, and nothing that only counts as one. */
export function flagValue(raw: unknown): boolean | undefined {
    return typeof raw === 'boolean' ? raw : undefined;
}

/** One of the words in `allowed`. */
export function oneOfValue<T extends string>(raw: unknown, allowed: readonly T[]): T | undefined {
    return typeof raw === 'string' && (allowed as readonly string[]).includes(raw) ? raw as T : undefined;
}

/** A text that is a time JavaScript reads, as it was stored. */
export function dateValue(raw: unknown): string | undefined {
    return typeof raw === 'string' && raw.length <= 64 && Number.isFinite(Date.parse(raw)) ? raw : undefined;
}

/** The first `max` items `read` takes; an item it answers undefined for is left out. */
export function listValue<T>(raw: unknown, max: number, read: (item: unknown) => T | undefined): T[] | undefined {
    if (!Array.isArray(raw)) return undefined;
    const out: T[] = [];
    for (const item of raw) {
        if (out.length >= max) break;
        const value = read(item);
        if (value !== undefined) out.push(value);
    }
    return out;
}

/** The first `max` texts of a list, each 1 to `maxLength` characters. */
export function textList(raw: unknown, max: number, maxLength: number): string[] | undefined {
    return listValue(raw, max, (item) => textValue(item, maxLength));
}

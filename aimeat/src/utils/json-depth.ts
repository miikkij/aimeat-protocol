/**
 * @file src/utils/json-depth.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How deeply a JSON value may be nested, and the test for it. JSON.parse reads a value of
 *   any depth, but JSON.stringify, a schema validator, a search text and every other recursive reader
 *   run out of call stack on it, and a search over it visits each level again.
 *
 *   200 levels: a rich text document and a JSON Schema written by a person stay under 50.
 * @structure JSON_MAX_DEPTH · deeperThan(value, max)
 * @usage if (deeperThan(value, JSON_MAX_DEPTH)) refuse();
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */

/** Levels of lists and objects inside each other. */
export const JSON_MAX_DEPTH = 200;

/** True when lists and objects in `value` are nested more than `max` levels. Iterative: it never overflows. */
export function deeperThan(value: unknown, max: number = JSON_MAX_DEPTH): boolean {
    if (value === null || typeof value !== 'object') return false;
    let level: object[] = [value];
    for (let depth = 1; level.length > 0; depth++) {
        if (depth > max) return true;
        const next: object[] = [];
        for (const held of level) {
            const children: readonly unknown[] = Array.isArray(held) ? held : Object.values(held);
            for (const child of children) if (child !== null && typeof child === 'object') next.push(child);
        }
        level = next;
    }
    return false;
}

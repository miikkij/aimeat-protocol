/**
 * @file test/helpers/same-json.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description sameJson(a, b): whether two values have the same JSON, with every object's keys in
 *   sorted order. Tests compare with it instead of `JSON.stringify(a) === JSON.stringify(b)`.
 *
 *   WHY. PostgreSQL stores a JSONB value with its object keys reordered (shorter keys first), and
 *   SQLite keeps them as written. A test that compares two values as JSON text is then green on
 *   SQLite and red on PostgreSQL while the values are equal: e2e-help test 12 (nightly 2026-12-15)
 *   and e2e-refusals-ai-3 (nightly 2026-12-16). Defect class jsonb-key-order-text-compare;
 *   `pnpm check:json-text-compare` refuses a new text comparison in test/.
 *
 *   WHAT STAYS. Everything JSON.stringify decides stays as it was: a property whose value is
 *   undefined or a function is left out, a Date becomes its ISO text (toJSON runs first), NaN is
 *   null, and an array keeps its order. Two values that had the same JSON text still have the same
 *   JSON here; only a difference in key order no longer counts.
 * @usage import { sameJson } from './helpers/same-json.js'; assert(sameJson(read, written), '...');
 * @version-history
 *   v1.0.0 -- 2026-12-16 -- Initial (wish-tarkistus-luokalle-jsonb-key-order-text-compare).
 */

/** A value's JSON with every object's keys sorted; undefined where JSON.stringify answers undefined. */
export function canonicalJson(value: unknown): string | undefined {
    return JSON.stringify(value, (_key, v: unknown) => {
        if (v === null || typeof v !== 'object' || Array.isArray(v)) return v;
        const o = v as Record<string, unknown>;
        return Object.fromEntries(Object.keys(o).sort().map(k => [k, o[k]]));
    });
}

/** Whether a and b have the same JSON, whatever the order of their object keys. */
export function sameJson(a: unknown, b: unknown): boolean {
    return canonicalJson(a) === canonicalJson(b);
}

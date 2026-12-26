/**
 * @file src/services/memory-versions/internal/diff.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What changed between two JSON values, as a short list a person or an AI can read:
 *   one line per added, removed or changed path. Storage keeps whole versions (memory_history); the
 *   difference is computed when it is read, so nothing about the stored shape depends on it.
 *
 *   ARRAYS OF RECORDS ARE MATCHED BY IDENTITY, not by position, when every element on both sides is
 *   an object with the same identity field (`@id`, `id`, `key`, `ref`, `term`, `slug`) and the values
 *   are unique. A concept inserted at the top of a list then shows as one addition, not as every
 *   later element changed. Other arrays are compared by index.
 *
 *   BOUNDED. At most `maxChanges` lines, every shown value is cut to `maxValueChars` and every path to
 *   MAX_PATH_CHARS, so a rewrite of a 30 kB record answers in a few kilobytes. The two values are read
 *   once, whatever their shape: a level is not compared as a whole before its fields are, and what lies
 *   below MAX_DEPTH is compared in one step and named as one change.
 * @structure JsonChange · JsonDiff · MAX_DEPTH · MAX_PATH_CHARS · diffJson()
 * @usage
 *   const { changes, truncated } = diffJson(before, after);
 * @version-history
 *   v1.0.1 — 2026-12-26 — One pass over the values: the comparison ran again over the whole remaining value
 *     at every level, so a deep one stopped the node for seconds (security review portion 72, F-d683a8286a).
 *     A path is cut, and a field named like an object's own method is a field.
 *   v1.0.0 — 2026-11-09 — Initial: the change list of aimeat_memory_history.
 */

export interface JsonChange {
    /** Where: `core`, `concepts[term=release].means`, `@graph[@id=vocab:ctx.x/decision/y]`, `views[2]`. */
    path: string;
    op: 'added' | 'removed' | 'changed';
    before?: unknown;
    after?: unknown;
}

export interface JsonDiff {
    changes: JsonChange[];
    /** True when there were more changes than `maxChanges`. */
    truncated: boolean;
}

const IDENTITY_FIELDS = ['@id', 'id', 'key', 'ref', 'term', 'slug'] as const;

function isPlainObject(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** How deep the fields are named one by one. A record a person or an AI writes is a few levels deep. */
const MAX_DEPTH = 100;
/** The longest path shown. It keeps the longest key a memory record may have (256) with room for the fields below it. */
const MAX_PATH_CHARS = 500;

/** Whether two values are equal, in one pass with a list of its own, so a deep value needs no call stack. */
function sameJson(a: unknown, b: unknown): boolean {
    const pairs: Array<[unknown, unknown]> = [[a, b]];
    for (let pair = pairs.pop(); pair; pair = pairs.pop()) {
        const [x, y] = pair;
        if (x === y) continue;
        if (Array.isArray(x) && Array.isArray(y)) {
            if (x.length !== y.length) return false;
            for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) pairs.push([x[i], y[i]]);
        } else if (isPlainObject(x) && isPlainObject(y)) {
            const keys = Object.keys(x);
            if (keys.length !== Object.keys(y).length) return false;
            for (const k of keys) {
                if (!Object.hasOwn(y, k)) return false;
                pairs.push([x[k], y[k]]);
            }
        } else return false;
    }
    return true;
}

/** The identity field every element of both arrays carries, unique per side, or null. */
function identityField(a: unknown[], b: unknown[]): string | null {
    const all = [...a, ...b];
    if (all.length === 0 || !all.every(isPlainObject)) return null;
    for (const f of IDENTITY_FIELDS) {
        const sides = [a, b] as Array<Array<Record<string, unknown>>>;
        const ok = sides.every(side => {
            const seen = new Set<string>();
            for (const el of side) {
                const v = el[f];
                if (typeof v !== 'string' || seen.has(v)) return false;
                seen.add(v);
            }
            return true;
        });
        if (ok) return f;
    }
    return null;
}

function shown(v: unknown, max: number): unknown {
    if (typeof v === 'string') return v.length > max ? v.slice(0, max) + '…' : v;
    if (v === null || typeof v !== 'object') return v;
    const s = JSON.stringify(v);
    return s.length > max ? s.slice(0, max) + '…' : v;
}

/** The path of a change from its segments: a field's name, a place in a list, or `[id=…]`. */
function pathOf(segments: ReadonlyArray<string | number>): string {
    let path = '';
    for (const s of segments) {
        const seg = typeof s === 'number' ? `[${s}]` : s;
        path = !path || seg.startsWith('[') ? path + seg : `${path}.${seg}`;
        if (path.length > MAX_PATH_CHARS) return path.slice(0, MAX_PATH_CHARS) + '…';
    }
    return path || '(whole value)';
}

/** The changes from `before` to `after`. */
export function diffJson(before: unknown, after: unknown, opts?: { maxChanges?: number; maxValueChars?: number }): JsonDiff {
    const maxChanges = opts?.maxChanges ?? 100;
    const maxValueChars = opts?.maxValueChars ?? 200;
    const changes: JsonChange[] = [];
    let truncated = false;

    // Where the walk is. A path is put together only for a change, never for an equal field.
    const at: Array<string | number> = [];

    const push = (op: JsonChange['op'], a: unknown, b: unknown, seg?: string | number): void => {
        if (changes.length >= maxChanges) { truncated = true; return; }
        changes.push({
            path: pathOf(seg === undefined ? at : [...at, seg]), op,
            ...(op !== 'added' ? { before: shown(a, maxValueChars) } : {}),
            ...(op !== 'removed' ? { after: shown(b, maxValueChars) } : {}),
        });
    };
    const into = (seg: string | number, a: unknown, b: unknown): void => {
        if (a === b) return;
        at.push(seg);
        walk(a, b);
        at.pop();
    };

    const walk = (a: unknown, b: unknown): void => {
        if (truncated || a === b) return;
        if (at.length >= MAX_DEPTH) {
            if (!sameJson(a, b)) push('changed', a, b);
            return;
        }
        if (isPlainObject(a) && isPlainObject(b)) {
            const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
            for (const k of keys) {
                if (truncated) return;
                if (!Object.hasOwn(a, k)) push('added', undefined, b[k], k);
                else if (!Object.hasOwn(b, k)) push('removed', a[k], undefined, k);
                else into(k, a[k], b[k]);
            }
            return;
        }
        if (Array.isArray(a) && Array.isArray(b)) {
            const f = identityField(a, b);
            if (f) {
                const left = new Map(a.map(el => [(el as Record<string, unknown>)[f] as string, el]));
                const right = new Map(b.map(el => [(el as Record<string, unknown>)[f] as string, el]));
                for (const [id, el] of left) {
                    if (truncated) return;
                    if (!right.has(id)) push('removed', el, undefined, `[${f}=${id}]`);
                    else into(`[${f}=${id}]`, el, right.get(id));
                }
                for (const [id, el] of right) {
                    if (truncated) return;
                    if (!left.has(id)) push('added', undefined, el, `[${f}=${id}]`);
                }
                return;
            }
            const n = Math.max(a.length, b.length);
            for (let i = 0; i < n; i++) {
                if (truncated) return;
                if (i >= a.length) push('added', undefined, b[i], i);
                else if (i >= b.length) push('removed', a[i], undefined, i);
                else into(i, a[i], b[i]);
            }
            return;
        }
        push('changed', a, b);
    };

    walk(before, after);
    return { changes, truncated };
}

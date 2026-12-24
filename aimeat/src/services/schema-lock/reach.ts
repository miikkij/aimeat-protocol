/**
 * @file src/services/schema-lock/reach.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which keys a structure lock's pattern reaches, as the lock lookup reads patterns
 *   (storage/pattern-utils.ts): whether two patterns share a key, and whether a lock governs a key
 *   below a prefix. Pure functions with no import, so the lock rule and the organism's rule on
 *   structure changes both use them without an import cycle.
 * @structure WILDCARD · PatternShape · shapeOf() · shapesMeet() · lockReachesUnder()
 * @usage if (lockReachesUnder(pattern, applyTo, `organism.${orgId}.w.${wsId}`)) { … }
 * @version-history
 *   v1.0.0 — 2026-12-24 — Moved here from schema-lock-rule.ts unchanged; lockReachesUnder is new, for
 *     the rule of each workspace a pattern reaches (services/organism/agent-policy-set.ts).
 */

/** A key-pattern segment that matches more than one value (storage/pattern-utils.ts). */
export const WILDCARD = /\*/;

/**
 * A key pattern as the lock lookup reads it (storage/pattern-utils.ts matchWildcardPattern): the
 * trailing-star form is a text prefix, every other pattern a list of dot-segments in which `*` is
 * one segment and `**` one or more to the end.
 */
export type PatternShape = { glued: string } | { parts: string[] };

export function shapeOf(pattern: string): PatternShape {
    const star = pattern.indexOf('*');
    if (star > 0 && star === pattern.length - 1 && pattern[star - 1] !== '.') return { glued: pattern.slice(0, -1) };
    return { parts: pattern.split('.') };
}

/** Whether some key matches both segment lists. */
function partsMeet(a: string[], b: string[], i = 0, j = 0): boolean {
    if (i < a.length && a[i] === '**') return j < b.length;
    if (j < b.length && b[j] === '**') return i < a.length;
    if (i === a.length || j === b.length) return i === a.length && j === b.length;
    if (a[i] === '*' || b[j] === '*' || a[i] === b[j]) return partsMeet(a, b, i + 1, j + 1);
    return false;
}

/** The text every key of a segment pattern starts with, and whether the key goes on past it. */
function leadOf(parts: string[]): { lead: string; more: boolean } {
    const i = parts.findIndex(p => p === '*' || p === '**');
    if (i < 0) return { lead: parts.join('.'), more: false };
    return { lead: i > 0 ? `${parts.slice(0, i).join('.')}.` : '', more: true };
}

/** Whether some key matches both patterns. Errs towards yes on the trailing-star form. */
export function shapesMeet(a: PatternShape, b: PatternShape): boolean {
    if ('glued' in a && 'glued' in b) return a.glued.startsWith(b.glued) || b.glued.startsWith(a.glued);
    if ('glued' in a || 'glued' in b) {
        const glued = 'glued' in a ? a.glued : (b as { glued: string }).glued;
        const { lead, more } = leadOf('parts' in a ? a.parts : (b as { parts: string[] }).parts);
        return more ? lead.startsWith(glued) || glued.startsWith(lead) : lead.startsWith(glued);
    }
    return partsMeet(a.parts, b.parts);
}

/** Whether a lock on `pattern` governs some key below `root` (a key prefix without its final dot). */
export function lockReachesUnder(pattern: string, applyTo: string, root: string): boolean {
    const below = (prefix: string): PatternShape => ({ parts: [...prefix.split('.'), '**'] });
    const reach = applyTo === 'prefix' && !WILDCARD.test(pattern) ? below(pattern) : shapeOf(pattern);
    return shapesMeet(reach, below(root));
}

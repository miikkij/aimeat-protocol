/**
 * @file src/utils/value-text.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The words of a stored JSON value as one text, for a snippet, a description or a match:
 *   its texts, numbers and flags in the order they are stored, with one space between. An object that
 *   holds a `markdown` text is that text.
 *
 *   A record may be large and nested deeply, and a list reads many of them, so each word is taken once:
 *   the leaves go into one list that is joined at the end. Joining on every level copied the same words
 *   once per level, and recursion ran out of call stack. Below JSON_MAX_DEPTH levels, which no record
 *   written since the limit has, nothing is read.
 * @structure textOfValue(value)
 * @usage const description = clip(textOfValue(record.value), 240);
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial; it replaces flatten (services/discovery/librarian.ts) and flattenText
 *     (services/discovery/internal/sources/memory-source.ts) (security review portion 98).
 */
import { JSON_MAX_DEPTH } from './json-depth.js';

interface Pending { value: unknown; depth: number }

/** The words of a value; an empty text for null and for what JSON does not hold. */
export function textOfValue(value: unknown): string {
    const words: string[] = [];
    const pending: Pending[] = [{ value, depth: 0 }];
    for (let at = pending.pop(); at; at = pending.pop()) {
        const v = at.value;
        if (typeof v === 'string') words.push(v);
        else if (typeof v === 'number' || typeof v === 'boolean') words.push(String(v));
        else if (v === null || typeof v !== 'object' || at.depth >= JSON_MAX_DEPTH) words.push('');
        else if (!Array.isArray(v) && typeof (v as { markdown?: unknown }).markdown === 'string') words.push((v as { markdown: string }).markdown);
        else {
            const children: unknown[] = Array.isArray(v) ? v : Object.values(v);
            // An empty list is an empty word, so the spaces between the words around it stay as they were.
            if (!children.length) words.push('');
            for (let i = children.length - 1; i >= 0; i--) pending.push({ value: children[i], depth: at.depth + 1 });
        }
    }
    return words.join(' ');
}

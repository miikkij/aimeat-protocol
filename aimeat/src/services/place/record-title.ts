/**
 * @file src/services/place/record-title.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The words a workspace record is named by in a list: the search of an organism, the check
 *   of broken references and the team's weekly report. A record in a space without a schema holds
 *   whatever its writer put there, so only a text or a finite number is a title; String() on an object
 *   answers "[object Object]" or throws, and one record then ended the whole list.
 *
 *   discovery/librarian.ts titleOf is another rule on purpose: it names any memory record and reads the
 *   document's first heading and the key too.
 * @structure firstWords(value, fields) · recordTitle(value, id)
 * @usage const title = recordTitle(row.value, instanceId);
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V1-8).
 */
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { cutText, objectValue } from '../../utils/stored-value.js';

/** The first of `fields` that is a text with something in it or a finite number, as a title's length of text. */
export function firstWords(value: unknown, fields: readonly string[]): string | undefined {
    const v = objectValue(value);
    if (!v) return undefined;
    for (const field of fields) {
        const words = v[field];
        if (typeof words === 'string' && words.trim()) return cutText(words, INPUT_LIMITS.title);
        if (typeof words === 'number' && Number.isFinite(words)) return String(words);
    }
    return undefined;
}

/** A record's title: its title, name, label or summary, else its id. */
export function recordTitle(value: unknown, id: string): string {
    return firstWords(value, ['title', 'name', 'label', 'summary']) ?? id;
}

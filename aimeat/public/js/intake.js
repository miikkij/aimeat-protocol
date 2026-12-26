/**
 * @file intake.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The intake queue: things captured OUTSIDE a working session, waiting for the chat.
 *
 *   Two producers write here. The service worker stores what arrives through the OS share sheet
 *   (share_target in manifest.json — a share POST cannot carry the owner's JWT, so the bytes wait
 *   client-side until an authenticated page picks them up). The offline page stores notes a person
 *   writes while there is no connection. One consumer drains it: the chat view, which turns every
 *   queued item into composer content the person reviews and sends themselves — nothing here is
 *   submitted anywhere on its own.
 *
 *   THE DB CONTRACT (this file is its one canonical description — sw.js and offline.html carry
 *   their own small copies of the open/add code because a classic worker and an offline document
 *   cannot import an ES module):
 *     database 'aimeat-intake' v1, object store 'items' (autoIncrement).
 *     item: { at: ISO string, source: 'share' | 'offline', by?: string,
 *             title?: string, text?: string, url?: string,
 *             files?: [{ name: string, type: string, blob: Blob }] }
 *
 *   WHOSE AN ITEM IS. `by` is the GHII of its writer, and only that account's chat takes it: it waits,
 *   also over a Log out, until its writer is back (Jouni, 2026-12-26). The offline page knows the last
 *   person of this browser and writes `by`. The service worker cannot know, so a share gets its writer from
 *   the first page that does: this module when it loads, the reader, or leave-browser.js at a Log out and at
 *   a change of person. An item from before `by` goes the same way, to the account that is signed in at the
 *   first load. The code that opens the queue is in leave-browser.js, which imports nothing.
 *
 * @structure readIntake(person) — the person's queued items, oldest first · clearIntake(items) — take
 *   those out of the queue · intakeText(item) — one item's text parts joined for a composer draft
 * @usage
 *   import { readIntake, clearIntake, intakeText } from '/js/intake.js';
 *   const items = await readIntake(getGhii());  …take them over…  await clearIntake(items);
 * @version-history
 *   v1.1.0 — 2026-12-26 — Each item names its writer, and nobody else is given it (security review
 *     portion 82; Jouni, 2026-12-26).
 *   v1.0.0 — 2026-08-16 — Initial: share-target + offline-note queue, drained by the chat.
 */

import { eachIntake, nameIntake, storedPerson } from '/js/leave-browser.js';

/** What waited when the page opened is the last person's here, also when somebody else signs in on it. */
const named = nameIntake(storedPerson());

/**
 * The items of this person, oldest first, each with its `key` in the queue. An item that still has no
 * writer becomes theirs. Resolves [] for nobody, and where IndexedDB is unavailable (private mode).
 * @param {string|null|undefined} person the signed-in person's GHII
 * @returns {Promise<any[]>}
 */
export async function readIntake(person) {
    if (!person) return [];
    try {
        await named;
        await nameIntake(person);
        /** @type {any[]} */
        const items = [];
        await eachIntake((cursor) => { if (cursor.value.by === person) items.push({ ...cursor.value, key: cursor.key }); });
        return items;
    } catch {
        // No IndexedDB means nothing could have been queued on this browser either.
        // eslint-disable-next-line aimeat/no-silent-catch -- empty store and empty answer are the same thing
        return [];
    }
}

/**
 * Take these items out of the queue, called by the consumer AFTER it has taken them over. Another
 * person's items, and one that arrived meanwhile, stay.
 * @param {any[]} items as readIntake() gave them
 */
export async function clearIntake(items) {
    const taken = new Set(items.map((item) => item.key));
    await eachIntake((cursor) => { if (taken.has(cursor.key)) cursor.delete(); });
}

/** One item's text parts (title, text, url), joined for a composer draft. '' when it was files-only. */
export function intakeText(item) {
    return [item.title, item.text, item.url]
        .map((part) => (part || '').trim())
        .filter(Boolean)
        .join('\n');
}

/**
 * @file scripts/lib/unit-words.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which translations a unit test used, so a changed locale file runs only those tests again.
 *
 *   src/i18n.ts reads every locales/<tag>.json when it is loaded, and half of the unit files load it. On
 *   2026-12-23, 1,252 files read the locale files and 1,002 of them never translated a word, yet a change
 *   to one key ran them all. watchWords() hands i18n.ts the same dictionary behind a proxy that notes
 *   which keys are looked up; wordsState() is the state of those keys in the file on disk.
 *
 *   A NOTE is a path of keys as JSON. `["a","b"]` is one lookup: its text or list, or that it is absent
 *   or a group. `*["a"]` is a group whose keys were listed: everything in it counts.
 *
 *   A change to this file changes what a record means, so it is part of environmentKey() in unit-green.ts.
 * @structure watchWords() · wordsState()
 * @usage
 *   const notes = new Set<string>();
 *   const dict = watchWords(JSON.parse(text), notes);   // the test looks words up
 *   wordsState(before, notes) === wordsState(now, notes)   // what it looked up is the same
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (wish-k-nn-stiedoston-muutos-ei-aja-1200-yksikk-testi-turhaan).
 */
import { createHash } from 'node:crypto';

const isGroup = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** `value`, and into `notes` every key that is looked up in it. Texts and lists are returned as they are. */
export function watchWords(value: unknown, notes: Set<string>, at: string[] = []): unknown {
    if (!isGroup(value)) return value;
    const whole = `*${JSON.stringify(at)}`;
    return new Proxy(value, {
        get(target, key) {
            const found: unknown = Reflect.get(target, key);
            if (typeof key === 'symbol' || notes.has(whole)) return found;
            notes.add(JSON.stringify([...at, key]));
            return watchWords(found, notes, [...at, key]);
        },
        has(target, key) {
            if (typeof key === 'string') notes.add(JSON.stringify([...at, key]));
            return Reflect.has(target, key);
        },
        ownKeys(target) {
            notes.add(whole);
            return Reflect.ownKeys(target);
        },
        getOwnPropertyDescriptor(target, key) {
            // The descriptor holds the value itself, so what is read from it is not seen.
            if (typeof key === 'string' && !notes.has(whole)) notes.add(`*${JSON.stringify([...at, key])}`);
            return Reflect.getOwnPropertyDescriptor(target, key);
        },
    });
}

/** The state of the noted keys in a locale file's parsed content. */
export function wordsState(dict: unknown, notes: Iterable<string>): string {
    const hash = createHash('sha1');
    for (const note of [...notes].sort()) {
        const whole = note.startsWith('*');
        let v: unknown = dict;
        for (const key of JSON.parse(whole ? note.slice(1) : note) as string[]) v = isGroup(v) && Object.hasOwn(v, key) ? v[key] : undefined;
        hash.update(`${note} ${v === undefined ? 'absent' : !whole && isGroup(v) ? 'group' : JSON.stringify(v)}\n`);
    }
    return hash.digest('hex');
}

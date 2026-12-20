/**
 * @file scripts/lib/record-merge.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A three-way merge for the files every session writes and nobody edits by hand: the
 *   review records (security/skill-reviews.json, feature-list-reviews.json, it-adoption-reviews.json:
 *   a date and file digests per skill, section or page) and the change log (public/changelog.json).
 *   pnpm ready's candidate refused a session whose commit met another's in one of them, so the session
 *   rebased, recorded again and waited for a whole new run (2026-12-20: two such refusals in one day).
 *   pnpm ready's rebase (scripts/lib/ready-derived.ts, MERGED) uses it for the feature list's and the IT
 *   package's review records and the change log; the skill review stamps are made again there instead.
 *
 *   THE MERGE. Object by object, key by key: a value only one side changed takes that side's; a value
 *   both changed takes the replayed commit's (`theirs`, which recorded later), recursing into objects.
 *   A list changed on both sides keeps ours and adds theirs' new items. The change log's entries are
 *   matched by `id`: theirs' new entries join ours, newest first by date. The merge only puts both
 *   sides' records in one file; the checks that read them (check:skill-reviews and the rest) still
 *   compare each digest with the code and name what is stale.
 * @structure isRecordFile · mergeJsonRecords · mergeChangelog · mergeRecordFile
 * @usage const merged = mergeRecordFile(path, baseText, oursText, theirsText); // null when not mergeable
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial.
 */

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

const REVIEW_RECORD = /(^|\/)(skill|feature-list|it-adoption)-reviews\.json$/;
const CHANGELOG = /(^|\/)changelog\.json$/;

/** Whether a conflicted path is one this module merges. */
export function isRecordFile(path: string): boolean {
    const p = path.replace(/\\/g, '/');
    return REVIEW_RECORD.test(p) || CHANGELOG.test(p);
}

const same = (a: Json | undefined, b: Json | undefined): boolean => JSON.stringify(a) === JSON.stringify(b);
const isObject = (v: Json | undefined): v is { [k: string]: Json } => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Three-way merge of two JSON values that started as `base`. */
export function mergeJsonRecords(base: Json | undefined, ours: Json | undefined, theirs: Json | undefined): Json | undefined {
    if (same(ours, theirs)) return ours;
    if (same(theirs, base)) return ours;
    if (same(ours, base)) return theirs;
    if (isObject(ours) && isObject(theirs)) {
        const b = isObject(base) ? base : {};
        const out: { [k: string]: Json } = {};
        for (const k of new Set([...Object.keys(ours), ...Object.keys(theirs)])) {
            const v = mergeJsonRecords(b[k], ours[k], theirs[k]);
            if (v !== undefined) out[k] = v;
        }
        return out;
    }
    if (Array.isArray(ours) && Array.isArray(theirs)) {
        const seen = new Set(ours.map(x => JSON.stringify(x)));
        return [...ours, ...theirs.filter(x => !seen.has(JSON.stringify(x)))];
    }
    // Both sides changed a plain value: the replayed commit recorded later.
    return theirs;
}

interface Entry { id?: string; date?: string; [k: string]: Json | undefined }

/** The change log: theirs' new and changed entries joined to ours, newest first by date. */
export function mergeChangelog(base: Json, ours: Json, theirs: Json): Json | null {
    if (!isObject(ours) || !isObject(theirs) || !Array.isArray(ours.entries) || !Array.isArray(theirs.entries)) return null;
    const baseEntries = (isObject(base) && Array.isArray(base.entries) ? base.entries : []) as Entry[];
    const byId = (list: Entry[]): Map<string, Entry> => new Map(list.filter(e => typeof e.id === 'string').map(e => [e.id as string, e]));
    const b = byId(baseEntries);
    const t = byId(theirs.entries as Entry[]);
    const merged: Entry[] = (ours.entries as Entry[]).map((e) => {
        const theirsE = typeof e.id === 'string' ? t.get(e.id) : undefined;
        // An entry theirs changed and ours did not: theirs.
        if (theirsE && typeof e.id === 'string' && same(e as Json, b.get(e.id) as Json) && !same(theirsE as Json, e as Json)) return theirsE;
        return e;
    });
    const have = new Set(merged.map(e => e.id));
    const added = (theirs.entries as Entry[]).filter(e => typeof e.id === 'string' && !have.has(e.id) && !b.has(e.id));
    const all = [...added, ...merged];
    // Newest first by date; equal dates keep the order above (theirs' new ones first).
    const sorted = all.map((e, i) => ({ e, i })).sort((x, y) => (String(y.e.date ?? '')).localeCompare(String(x.e.date ?? '')) || x.i - y.i).map(x => x.e);
    const rest = mergeJsonRecords(base, { ...ours, entries: [] }, { ...theirs, entries: [] });
    return { ...(isObject(rest) ? rest : ours), entries: sorted as Json[] };
}

/** The merged text of one record file, or null when a side does not parse or the shape is not known. */
export function mergeRecordFile(path: string, baseText: string, oursText: string, theirsText: string): string | null {
    let base: Json; let ours: Json; let theirs: Json;
    try {
        base = baseText.trim() ? JSON.parse(baseText) as Json : {};
        ours = JSON.parse(oursText) as Json;
        theirs = JSON.parse(theirsText) as Json;
    } catch (e) {
        // A side that does not parse is a conflict a person resolves: the caller refuses as before.
        console.warn(`record-merge: ${path} does not parse on one side, so it is left to the session: ${e instanceof Error ? e.message : String(e)}`);
        return null;
    }
    const merged = CHANGELOG.test(path.replace(/\\/g, '/')) ? mergeChangelog(base, ours, theirs) : mergeJsonRecords(base, ours, theirs);
    if (merged === null || merged === undefined) return null;
    // The record scripts write two spaces and a closing line break; git's show output arrives trimmed.
    return JSON.stringify(merged, null, 2) + '\n';
}

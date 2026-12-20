/**
 * @file test/unit/record-merge.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The three-way merge pnpm ready uses for a conflict in the review records and the change
 *   log (scripts/lib/record-merge.ts): each side's own change is kept, a value both changed takes the
 *   replayed commit's, the change log keeps both sides' new entries newest first, and a file that does
 *   not parse is left to the session.
 * @usage cd aimeat && pnpm exec vitest run test/unit/record-merge.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial.
 */
import { describe, expect, it } from 'vitest';
import { isRecordFile, mergeRecordFile } from '../../scripts/lib/record-merge.js';

const j = (v: unknown): string => JSON.stringify(v, null, 2) + '\n';

describe('the record merge', () => {
    it('knows the files it merges', () => {
        expect(isRecordFile('aimeat/security/skill-reviews.json')).toBe(true);
        expect(isRecordFile('aimeat/security/it-adoption-reviews.json')).toBe(true);
        expect(isRecordFile('aimeat/public/changelog.json')).toBe(true);
        expect(isRecordFile('aimeat/security/route-scope-exemptions.json')).toBe(false);
        expect(isRecordFile('aimeat/src/app.ts')).toBe(false);
    });

    it('keeps each side\'s change, and the replayed commit\'s where both changed one value', () => {
        const base = j({ about: 'x', skills: { a: { reviewedOn: '1' }, b: { reviewedOn: '1' } }, fileDigests: { a: { 'f.ts': 'aa' } } });
        const ours = j({ about: 'x', skills: { a: { reviewedOn: '2' }, b: { reviewedOn: '1' }, c: { reviewedOn: '2' } }, fileDigests: { a: { 'f.ts': 'bb' } } });
        const theirs = j({ about: 'x', skills: { a: { reviewedOn: '3' }, b: { reviewedOn: '3' } }, fileDigests: { a: { 'f.ts': 'cc' } } });
        const out = JSON.parse(mergeRecordFile('security/skill-reviews.json', base, ours, theirs)!);
        expect(out.skills).toEqual({ a: { reviewedOn: '3' }, b: { reviewedOn: '3' }, c: { reviewedOn: '2' } });
        expect(out.fileDigests).toEqual({ a: { 'f.ts': 'cc' } });
    });

    it('keeps both sides\' new change log entries, newest first, and theirs\' change to an old one', () => {
        const old = { id: 'old', date: '2026-12-01', title: 'old' };
        const base = j({ _format: 'f', entries: [old] });
        const ours = j({ _format: 'f', entries: [{ id: 'ours', date: '2026-12-20', title: 'ours' }, old] });
        const theirs = j({ _format: 'f', entries: [{ id: 'theirs', date: '2026-12-19', title: 'theirs' }, { ...old, title: 'old, corrected' }] });
        const out = JSON.parse(mergeRecordFile('public/changelog.json', base, ours, theirs)!);
        expect(out.entries.map((e: { id: string }) => e.id)).toEqual(['ours', 'theirs', 'old']);
        expect(out.entries[2].title).toBe('old, corrected');
    });

    it('leaves a file that does not parse to the session', () => {
        expect(mergeRecordFile('security/skill-reviews.json', '{}', '{"a":', '{}')).toBeNull();
    });
});

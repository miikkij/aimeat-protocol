/**
 * @file test/unit/person-data-declaration.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an extension may declare about a person's data (manifest `person_data`,
 *   services/extension/person-data-declaration.ts), and the keys of its own space in a person's memory
 *   (person-space-key.ts). An extension without the block declares nothing, which is every extension
 *   installed before the block existed.
 * @usage pnpm exec vitest run test/unit/person-data-declaration.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (Jouni, 2026-12-25).
 */
import { describe, expect, it } from 'vitest';
import { areaCovers, areasOf, mayReadKey, parsePersonData, personDataOf } from '../../src/services/extension/person-data-declaration.js';
import { AGENT_KEY_PREFIXES, SECRET_RECORD_KEYS } from '../../src/services/secret/records.js';
import { parseSpaceKey,spacePart, spaceRoot } from '../../src/services/extension-record/person-space-key.js';

const reads = (kind: 'memory' | 'file', pattern: string) => parsePersonData({ reads: [{ kind, pattern, purpose: 'Reads it' }] });

describe('person_data in a manifest', () => {
    it('is absent for every extension that does not declare it', () => {
        expect(parsePersonData(undefined)).toEqual({ ok: true, decl: null });
        expect(personDataOf({})).toBeNull();
        expect(personDataOf(undefined)).toBeNull();
        expect(areasOf(null)).toEqual([]);
    });

    it.each(['**', '*', '*.notes', '**.notes'])('refuses %s, which covers everything', pattern => {
        const r = reads('memory', pattern);
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.message).toMatch(/covers everything/);
    });

    it.each(['ext.**', 'ext.space.other.**', 'organism.**', [...SECRET_RECORD_KEYS][0]!, `${AGENT_KEY_PREFIXES[0]}*`, 'decide.**'])('refuses %s, which covers keys no extension reads', pattern => {
        expect(reads('memory', pattern).ok).toBe(false);
    });

    it('refuses a file pattern that would miss every file with a dot in its name', () => {
        expect(reads('file', 'receipts/*').ok).toBe(false);
        const all = reads('file', 'receipts/**');
        expect(all.ok).toBe(true);
        if (all.ok) {
            const [area] = areasOf(all.decl);
            expect(areaCovers(area!, 'file', 'receipts/2026/coffee.txt')).toBe(true);
            expect(areaCovers(area!, 'file', 'receipts-old/coffee.txt')).toBe(false);
            expect(areaCovers(area!, 'memory', 'receipts/coffee.txt')).toBe(false);
        }
    });

    it('reads one part with * and never a key beside it', () => {
        const r = reads('memory', 'trip.*');
        if (!r.ok) throw new Error(r.message);
        const [area] = areasOf(r.decl);
        expect(areaCovers(area!, 'memory', 'trip.rome')).toBe(true);
        expect(areaCovers(area!, 'memory', 'trip.rome.costs')).toBe(false);
        expect(areaCovers(area!, 'memory', 'trips.rome')).toBe(false);
    });

    it('never reads another extension\'s space, whatever was declared', () => {
        expect(mayReadKey(`${spaceRoot('weather', spacePart('alice', '2026-01-01'))}city`)).toBe(false);
        expect(mayReadKey('trip.rome')).toBe(true);
    });
});

describe('the keys of an extension\'s space', () => {
    it('give another part to another installer, and to a later account of the same name', () => {
        const first = spacePart('carol', '2026-01-01T00:00:00.000Z');
        expect(spacePart('carol', '2026-01-01T00:00:00Z')).toBe(first);
        expect(spacePart('dave', '2026-01-01T00:00:00.000Z')).not.toBe(first);
        expect(spacePart('carol', '2026-06-01T00:00:00.000Z')).not.toBe(first);
    });

    it('keep a name with a slash apart from every other name, and read back', () => {
        const part = spacePart('alice', '2026-01-01');
        const key = `${spaceRoot('alice/weather', part)}home.city`;
        expect(key).toBe(`ext.space.alice~weather.${part}.home.city`);
        expect(parseSpaceKey(key)).toEqual({ extension: 'alice/weather', part, key: 'home.city' });
        expect(parseSpaceKey('ext.space.weather.city')).toBeNull();
    });
});

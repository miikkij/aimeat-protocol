/**
 * @file test/unit/app-places.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where an app keeps its data (services/data-map-record/app-places.ts): the organism and workspace
 *   ids a map row names in its free text, the workspaces an install recorded, and the overview's cut to
 *   the places its reader is in.
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, expect, it } from 'vitest';
import { appPlaces, familyMatches, namesExtension, placesOfMap, statedPlaces } from '../../src/services/data-map-record/app-places.js';
import type { Storage } from '../../src/storage/interface.js';

const ORG = '11111111-2222-3333-4444-555555555555';
const OTHER = '99999999-2222-3333-4444-555555555555';
const map = (...exact: string[]) => ({ spec: 'aimeat.datamap/2', held: exact.map(whereExactly => ({ what: 'x', where: 'organism-workspace', whereExactly })) });

describe('placesOfMap', () => {
    it('reads the organism and the workspace in either order', () => {
        const want = [{ organismId: ORG, workspaceId: 'ws-abc1' }];
        expect(placesOfMap(map(`${ORG} / ws-abc1`))).toEqual(want);
        expect(placesOfMap(map(`workspace ws-abc1 in ${ORG.toUpperCase()}, space finding`))).toEqual(want);
    });
    it('reads every workspace of a row, each under the organism named before it', () => {
        expect(placesOfMap(map(`${ORG}: ws-a1, ws-b2; ${OTHER}: ws-c3`))).toEqual([
            { organismId: ORG, workspaceId: 'ws-a1' }, { organismId: ORG, workspaceId: 'ws-b2' }, { organismId: OTHER, workspaceId: 'ws-c3' },
        ]);
    });
    it('keeps an organism with no workspace, names a place once, and has none without an organism', () => {
        expect(placesOfMap(map(ORG, ORG))).toEqual([{ organismId: ORG, workspaceId: null }]);
        expect(placesOfMap(map('ws-a1, space finding'))).toEqual([]);
    });
    it('reads no row placed outside an organism, and survives a malformed map', () => {
        expect(placesOfMap({ held: [{ where: 'owner-memory-private', whereExactly: `${ORG} ws-a1` }, null, { where: 'organism-workspace' }] })).toEqual([]);
        expect(placesOfMap({ held: 'none' })).toEqual([]);
        expect(placesOfMap(null)).toEqual([]);
    });
});

describe('a row stored before the write kept its words as text', () => {
    it('matches no key and names no extension', () => {
        for (const what of [123, null, undefined, { a: 1 }]) {
            expect(familyMatches(what, '123')).toBe(false);
            expect(namesExtension({ held: [{ what, where: 'owner-memory-private' }] } as never, 'news')).toBe(false);
        }
        expect(familyMatches('news.*', 'news.a')).toBe(true);
    });
});

/** A store that answers the two tagged reads the module makes. */
const storeOf = (maps: Record<string, unknown>, installs: Record<string, unknown>) => ({
    listMemory: async (_owner: string, opts: { tags?: string[] }) => (opts.tags?.includes('datamap')
        ? Object.entries(maps).map(([id, value]) => ({ key: `apps.${id}.datamap`, value }))
        : Object.entries(installs).map(([file, value]) => ({ key: `apps.${file}.workspaces`, value }))),
}) as unknown as Storage;

describe('statedPlaces and appPlaces', () => {
    const store = storeOf({ board: map(`${ORG} ws-a1`) }, {
        'board.html': { links: { main: { organism_id: ORG, workspace_id: 'ws-a1' } } },
        'fresh.html': { links: { main: { organism_id: ORG, workspace_id: 'ws-b2' }, broken: { organism_id: ORG } } },
    });
    it('counts a workspace an install recorded, for an app with no map too', async () => {
        const got = await statedPlaces(store, 'alice@n', new Map([['board', map(`${ORG} ws-a1`) as never]]));
        expect(got.get('board')).toEqual([{ organismId: ORG, workspaceId: 'ws-a1' }]);
        expect(got.get('fresh')).toEqual([{ organismId: ORG, workspaceId: 'ws-b2' }]);
    });
    it('gives the overview only the places its reader is in', async () => {
        const got = await appPlaces(store, 'alice@n', { organisms: new Set([ORG]), workspaces: new Set([`${ORG}/ws-a1`]) });
        expect(got.get('board.html')).toEqual([{ organismId: ORG, workspaceId: 'ws-a1' }]);
        expect(got.get('fresh.html')).toEqual([{ organismId: ORG, workspaceId: null }]);
        expect((await appPlaces(store, 'alice@n', { organisms: new Set(), workspaces: new Set() })).size).toBe(0);
    });
});

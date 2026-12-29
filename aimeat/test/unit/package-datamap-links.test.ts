/**
 * @file test/unit/package-datamap-links.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The data packages an app's data map says it reads, when the app travels in a package
 *   (services/packages/compose/internal/package-compose.ts, services/packages/catalogue/catalogue-listing.ts):
 *   the package and the public catalogue name the public ones only, the composer is told how many were left
 *   out, and the owner's own map keeps every row.
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-datamap-links.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 90, A-2).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { people, twoProviders, now, NODE, type People, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { composePackageFromApps } from '../../src/services/packages/compose/internal/package-compose.js';
import { createPackageGroup } from '../../src/services/packages/compose/package-create.js';
import { catalogueListing } from '../../src/services/packages/catalogue/catalogue-listing.js';
import { hereEntries } from '../../src/services/packages/catalogue/internal/catalogue-here.js';
import { publishPackage } from '../../src/services/datapackage/store.js';
import { appDataMapKey, DATA_MAP_SPEC, type DataMap } from '../../src/services/data-map-record/data-map-types.js';
import { recordDatapackageAudiencesOnce } from '../../src/services/datapackage-record/audience-record.js';

const { storageOf } = twoProviders(['sqlite']);
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', encryptionKey: 'ab'.repeat(32), packageCreateRole: 'owner' } as unknown as AimeatConfig;
const HTML = '<!doctype html><html><head><title>Notes</title></head><body><h1>Notes</h1></body></html>';
const PUBLIC_ROW = { package: 'towns', fields: ['town'], what: 'the towns' };
const PRIVATE_ROW = { package: 'findings', fields: ['severity', 'ward'], what: 'the findings by ward' };
const UNNAMED_ROW = { what: 'a table of the hospital' };
const mapWith = (reads: unknown[]) => ({
    spec: DATA_MAP_SPEC, what: 'Notes.', usedFor: 'Keeping notes.', form: 'one-person', arrangement: 'c', source: 'stated',
    machinery: [], leaves: [], held: [], elsewhere: [], reads,
}) as unknown as DataMap;
const must = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => { if (!r.ok) throw new Error(JSON.stringify(r)); return r as Extract<T, { ok: true }>; };
const mapOf = (components: Array<{ meta?: unknown }>) => (components.map(c => (c.meta as { app?: { datamap?: DataMap } } | undefined)?.app?.datamap).find(Boolean));

let s: TestStorage; let p: People;
const saveMap = (key: string, value: unknown) => s.setMemory({
    key, ownerGaii: p.aliceGhii, value, visibility: 'private', tags: ['datamap'], ttlHours: null, version: 1, createdAt: now(), updatedAt: now(),
} as never);
const compose = (over: Record<string, unknown> = {}) => composePackageFromApps({ storage: s, config }, { owner: p.alice, ownerGhii: p.aliceGhii },
    { name: 'notes', apps: ['notes.html'], description: 'Notes', visibility: 'public', status: 'published', ...over } as never);
/** The same package with catalogue fields and the component meta an earlier compose stored. */
const storedEarlier = async (name: string, reads: unknown[]) => must(await createPackageGroup({ storage: s, config }, { owner: p.alice }, {
    name, visibility: 'public', status: 'published', category: 'utility', description: 'Notes',
    components: [{ id: 'notes.html', type: 'app', label: 'Notes', dependencies: [], content: HTML, meta: { app: { name: 'Notes', datamap: mapWith(reads) } } }],
    manifest: JSON.stringify({ catalog: { name: { en: 'Notes' }, summary: { en: 'Keeps notes.' }, audience: ['person'] } }),
} as never));

beforeEach(async () => {
    setThisNodeId(NODE);
    s = storageOf('sqlite'); p = await people(s);
    await recordDatapackageAudiencesOnce(s, { nodeId: NODE } as never);
    for (const [name, visibility] of [['towns', 'public'], ['findings', 'private']] as const) {
        must(await publishPackage({ storage: s, config }, p.aliceGhii, {
            name, changes: 'First.', resources: [{ name: 'rows', rows: [{ town: 'Oulu', severity: 1, ward: 'A' }], schema: 'infer' }], visibility,
        } as never, { gaii: p.aliceGhii, kind: 'manual' } as never));
    }
    await s.createApp({
        ownerGaii: p.aliceGhii, ownerName: p.alice, filename: 'notes.html', versionNumber: 1,
        manifest: { name: 'Notes', description: 'Notes', version: '1.0.0', category: 'utility', tags: [], authorDisplay: p.alice, usesCortex: [] },
        mimeType: 'text/html', size: HTML.length, data: Buffer.from(HTML), createdAt: now(),
    } as never);
});

describe('a package made from an app that reads data packages', () => {
    it('names the public ones only, and tells the composer how many it left out', async () => {
        await saveMap(appDataMapKey('notes'), mapWith([PUBLIC_ROW, PRIVATE_ROW, UNNAMED_ROW]));
        const made = must(await compose());
        const stored = (await s.getLatestPublished(made.package.packageGroupId))!;
        expect(mapOf(stored.components)).toMatchObject({ what: 'Notes.', reads: [PUBLIC_ROW] });
        expect(JSON.stringify(stored)).not.toMatch(/findings|severity|ward|hospital/);
        expect(made.notes.filter(n => /not public/.test(n))).toEqual([expect.stringContaining('2 ')]);
        // The owner's own map still has every row.
        expect(((await s.getMemory(p.aliceGhii, appDataMapKey('notes')))!.value as DataMap).reads).toEqual([PUBLIC_ROW, PRIVATE_ROW, UNNAMED_ROW]);
    });

    it('says nothing of it when every package is public, or the map has no such rows', async () => {
        await saveMap(appDataMapKey('notes'), mapWith([PUBLIC_ROW]));
        const made = must(await compose());
        expect(mapOf(made.package.components)?.reads).toEqual([PUBLIC_ROW]);
        const { reads, ...without } = mapWith([]);
        void reads;
        await saveMap(appDataMapKey('notes'), without);
        const again = must(await compose());
        expect(mapOf(again.package.components)).toEqual(without);
        expect([...made.notes, ...again.notes].filter(n => /not public/.test(n))).toEqual([]);
    });
});

describe('the catalogue over a package stored earlier', () => {
    const shown = (entries: Array<{ group_id: string; parts: Array<{ app?: { datamap?: unknown } }> }>, id: string) =>
        entries.find(e => e.group_id === id)!.parts[0]!.app!.datamap as DataMap;

    it('names the public data packages only, to anyone and to another account here', async () => {
        const { package: pkg } = await storedEarlier('older', [PUBLIC_ROW, PRIVATE_ROW]);
        const map = shown(await catalogueListing(s, new Map(), config), pkg.packageGroupId);
        expect(map).toMatchObject({ what: 'Notes.', usedFor: 'Keeping notes.', reads: [PUBLIC_ROW] });
        expect(shown(await hereEntries({ storage: s, config }, p.bob), pkg.packageGroupId).reads).toEqual([PUBLIC_ROW]);
    });

    it('shows a map of another node\'s package as that node gave it', async () => {
        const { package: pkg } = await storedEarlier('pulled', [PRIVATE_ROW]);
        const upstream = { ...(await s.getLatestPublished(pkg.packageGroupId))!, upstream: { node: 'other-node' } };
        const from = { listPackages: async (o: { visibility?: string }) => ({ packages: o.visibility === 'public' ? [upstream] : [], total: 1 }), getMemory: s.getMemory.bind(s) } as unknown as TestStorage;
        expect(shown(await catalogueListing(from, new Map(), config), pkg.packageGroupId).reads).toEqual([PRIVATE_ROW]);
    });
});

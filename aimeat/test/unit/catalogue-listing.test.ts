/**
 * @file test/unit/catalogue-listing.test.ts
 * @description The public catalogue (services/packages/catalogue/catalogue-listing.ts): only a package
 *   with catalogue fields is listed (a node's reference packages are not); a package that carries an
 *   install bundle names the packages it installs (`includes`), so the app page of Get apps can say
 *   which packages an app is part of; an app part carries its icon and its descriptions.
 * @usage pnpm exec vitest run test/unit/catalogue-listing.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-04 — Initial.
 */
import { describe, it, expect } from 'vitest';
import type { Storage, PackageRecord } from '../../src/storage/interface.js';
import { catalogueListing } from '../../src/services/packages/catalogue/catalogue-listing.js';

const catalog = { name: { en: 'X' }, summary: { en: 'What it does.' }, audience: ['person'] };
const pkg = (groupId: string, components: Array<{ id: string; type: string; content: string; meta?: unknown }>, withCatalog = true): PackageRecord => ({
    packageGroupId: groupId, name: groupId.split('::')[0], version: 'v1', createdAt: '2026-12-04T00:00:00Z',
    changelog: '', description: 'd', category: 'business', manifest: JSON.stringify(withCatalog ? { catalog } : {}),
    components: components.map(c => ({ ...c, label: c.id })),
} as unknown as PackageRecord);

const bundle = JSON.stringify({
    spec: 'aimeat.install-bundle/1', name: 'Starter',
    packages: [{ group_id: 'lattice::alice' }, { group_id: 'cadence::alice' }],
    organisms: [], agents: [],
});

const storage = {
    listPackages: async () => ({
        packages: [
            pkg('starter::alice', [{ id: 'bundle', type: 'memory', content: bundle }]),
            pkg('lattice::alice', [{
                id: 'lattice.html', type: 'app', content: '<!doctype html>',
                meta: { app: { name: 'Lattice', icon: '▦', description: 'Sheets.', descriptions: { fi: 'Taulukot.', xx1: 'no' } } },
            }]),
            pkg('company-brain::system', [{ id: 'csm', type: 'csm', content: '{}' }], false),
        ],
        total: 3,
    }),
    getMemory: async () => null,
} as unknown as Storage;

describe('catalogue listing', () => {
    it('lists only the packages with catalogue fields', async () => {
        const ids = (await catalogueListing(storage)).map(e => e.group_id);
        expect(ids).toEqual(['starter::alice', 'lattice::alice']);
    });

    it('names the packages an install bundle installs, and nothing for an ordinary package', async () => {
        const entries = await catalogueListing(storage);
        expect(entries.find(e => e.group_id === 'starter::alice')?.includes).toEqual(['lattice::alice', 'cadence::alice']);
        expect(entries.find(e => e.group_id === 'lattice::alice')).not.toHaveProperty('includes');
    });

    it('gives an app part its icon and its descriptions per language', async () => {
        const app = (await catalogueListing(storage)).find(e => e.group_id === 'lattice::alice')?.parts[0]?.app;
        expect(app).toMatchObject({ name: 'Lattice', icon: '▦', description: 'Sheets.', descriptions: { fi: 'Taulukot.' } });
        expect(app?.descriptions).not.toHaveProperty('xx1');
    });
});

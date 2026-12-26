/**
 * @file test/unit/reuse-import-refused-take-catalogue.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A dataset of an open data catalogue brought into a project (services/reuse/import.ts), with a
 *   take refused after the table was copied: the catalogue changed the licence between the copy and the take.
 *   The import left the data product and its package on the importer's account (security review U5,
 *   decision 7, hint u008). Now it removes what it made new, and keeps what an earlier import made. The
 *   world is the one of test/unit/reuse-import.test.ts.
 * @usage AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/reuse-import-refused-take-catalogue.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review U5, decision 7).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { OrganismMembershipRecord, OrganismRecord } from '../../src/storage/interface.js';

const files = new Map<string, () => Response>();
vi.mock('../../src/utils/url-validator.js', async (original) => ({
    ...(await original<Record<string, unknown>>()),
    safeFetch: async (url: string) => {
        const hit = files.get(String(url)) ?? (String(url).includes('avoindata.suomi.fi') ? files.get('catalogue') : undefined);
        return hit ? hit() : new Response('gone', { status: 404 });
    },
}));
const { SqliteStorage } = await import('../../src/storage/providers/sqlite/index.js');
const { loadConfig } = await import('../../src/config.js');
const { callerFromAuth } = await import('../../src/services/caller-context.js');
const { listReceipts } = await import('../../src/services/reuse/receipts.js');
const { setThisNodeId } = await import('../../src/utils/gaii.js');
const { forgetCatalogueAnswers } = await import('../../src/services/reuse/internal/catalogues.js');
const { importMaterial } = await import('../../src/services/reuse/import.js');

const CSV = 'https://files.example.org/rent.csv';
const dataset = (licence: string) => () => {
    const one = { name: 'rent-index', title: 'Rent index', title_translated: { en: 'Rent index' }, notes_translated: { en: 'Rents by city' },
    license_id: licence, metadata_modified: '2026-12-01T08:00:00', organization: { title: 'Statistics office' }, resources: [{ name: 'Rents', format: 'CSV', url: CSV }] };
    return new Response(JSON.stringify({ result: { ...one, results: [one] } }), { status: 200 });
};
/** The table; with `change`, the catalogue's licence turns to one without commercial use once the table is read. */
const table = (change: boolean) => () => {
    if (change) { files.set('catalogue', dataset('CC-BY-NC-4.0')); forgetCatalogueAnswers(); }
    return new Response('city,rent\nTurku,1\n');
};

const N = 'reuse-take-catalogue-test';
const ORG = 'org-letter';
const WS = 'ws-letter';
const ALICE = `alice@${N}`;
const now = '2026-12-24T12:00:00.000Z';

async function makeWorld() {
    setThisNodeId(N);
    const storage = new SqliteStorage(':memory:');
    const config = { ...loadConfig().config, nodeId: N, baseUrl: 'http://localhost:40050', reuseCatalogues: ['avoindata'] };
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: now });
    await storage.createGHII({ ghii: ALICE, username: 'alice', nodeId: N, ownerName: 'alice', displayName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now });
    await storage.createOrganism({
        id: ORG, name: 'Letter', description: 'x', type: 'project', interests: [], creatorGhii: 'alice', createdBy: 'alice', owners: ['alice'],
        admins: [], members: ['alice'], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
        moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${ORG}`, createdAt: now, updatedAt: now,
    } as OrganismRecord);
    await storage.createMembership({ id: 'm-alice', organismId: ORG, ghii: 'alice', role: 'creator', status: 'active', joinedAt: now } as OrganismMembershipRecord);
    const put = (key: string, value: unknown) => storage.setMemory({ key, ownerGaii: ALICE, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now });
    await put(`organism.${ORG}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Letter', createdAt: now, createdBy: 'alice' }] });
    await put(`organism.${ORG}.w.${WS}.meta.manifest`, { manifestVersion: '1', name: 'Letter', kind: 'project', objectTypes: [] });
    return { storage, deps: { storage, config }, alice: callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }, N, storage) };
}

let w: Awaited<ReturnType<typeof makeWorld>>;
beforeEach(async () => { files.clear(); forgetCatalogueAnswers(); w = await makeWorld(); files.set('catalogue', dataset('CC-BY-4.0')); });
afterEach(() => { w.storage.close(); });

const bring = () => importMaterial(w.deps, w.alice, { id: 'avoindata:rent-index', organism_id: ORG, ws: WS, purpose: 'City newsletter', uses: ['commercial'] });
/** Everything alice's account holds, but the workspace's list of spaces, which the import adds to before it reads the terms. */
const held = async () => ({
    memory: (await w.storage.listMemoryMeta(ALICE)).map(m => m.key).filter(k => k !== `organism.${ORG}.meta.structure`).sort(),
    files: (await w.storage.listStorageFiles(ALICE)).map(f => f.key).sort(),
    receipts: (await listReceipts(w.storage, ALICE)).length,
});

describe('a catalogue\'s table whose take is refused after the copy', () => {
    it('leaves no product, no package and no receipt', async () => {
        const before = await held();
        files.set(CSV, table(true));
        expect(await bring()).toMatchObject({ ok: false, code: 'LICENCE_FORBIDS' });
        expect(await held()).toEqual(before);
    });

    it('keeps the product and the package an earlier import made', async () => {
        files.set(CSV, table(false));
        expect(await bring()).toMatchObject({ ok: true, data: { rows: 1 } });
        const earlier = await held();
        files.set(CSV, table(true));
        expect(await bring()).toMatchObject({ ok: false, code: 'LICENCE_FORBIDS' });
        const after = await held();
        expect(after.memory.filter(k => k.startsWith('dataproducts.'))).toEqual(earlier.memory.filter(k => k.startsWith('dataproducts.')));
        expect(after.files.filter(k => k.endsWith('/latest.json'))).toEqual(earlier.files.filter(k => k.endsWith('/latest.json')));
        expect(after.receipts).toBe(1);
    });
});

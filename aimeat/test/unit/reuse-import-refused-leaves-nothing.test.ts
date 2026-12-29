/**
 * @file test/unit/reuse-import-refused-leaves-nothing.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An import of material that is refused (services/reuse/import.ts) adds no space to the
 *   workspace and asks nobody to approve one: the item, its audience, its terms and its list of files are
 *   read first. A run that ends in an error leaves no data product either. An import that goes on still
 *   makes the space, or asks for it, in the same call. The catalogue and the publisher's server are
 *   stand-ins; the storage is a real SQLite one.
 * @usage cd aimeat && pnpm exec vitest run test/unit/reuse-import-refused-leaves-nothing.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 90).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
const { setThisNodeId } = await import('../../src/utils/gaii.js');
const { grantWorkspaceRole } = await import('../../src/services/place/roles.js');
const { listSuggestions } = await import('../../src/services/workspace/operations/suggestions.js');
const { forgetCatalogueAnswers } = await import('../../src/services/reuse/internal/catalogues.js');
const { importMaterial } = await import('../../src/services/reuse/import.js');

const CSV = 'https://files.example.org/rent.csv';
const N = 'reuse-refused-import-test';
const ORG = 'org-letter';
const WS = 'ws-letter';
const MANIFEST = `organism.${ORG}.w.${WS}.meta.manifest`;
const now = '2026-12-24T12:00:00.000Z';
const dataset = (licence: string, resources: unknown[]) => () => new Response(JSON.stringify({ result: { name: 'rent-index', title: 'Rent index', license_id: licence, metadata_modified: '2026-12-01T08:00:00', organization: { title: 'Statistics office' }, resources } }));
const csvResource = { name: 'Rents', format: 'CSV', url: CSV };

/** Alice made the organism and its workspace; Bob is a contributor, whose new spaces wait for approval. */
async function makeWorld() {
    setThisNodeId(N);
    const storage = new SqliteStorage(':memory:');
    const config = { ...loadConfig().config, nodeId: N, baseUrl: 'http://localhost:40050', reuseCatalogues: ['avoindata'] };
    for (const name of ['alice', 'bob']) {
        await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now });
        await storage.createGHII({ ghii: `${name}@${N}`, username: name, nodeId: N, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now });
    }
    await storage.createOrganism({
        id: ORG, name: 'Letter', description: 'x', type: 'project', interests: [], creatorGhii: 'alice', createdBy: 'alice', owners: ['alice'],
        admins: [], members: ['alice', 'bob'], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
        moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${ORG}`, createdAt: now, updatedAt: now,
    } as OrganismRecord);
    await storage.createMembership({ id: 'm-alice', organismId: ORG, ghii: 'alice', role: 'creator', status: 'active', joinedAt: now } as OrganismMembershipRecord);
    await storage.createMembership({ id: 'm-bob', organismId: ORG, ghii: 'bob', role: 'member', status: 'active', joinedAt: now } as OrganismMembershipRecord);
    const put = (key: string, value: unknown) => storage.setMemory({ key, ownerGaii: `alice@${N}`, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now });
    await put(`organism.${ORG}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Letter', createdAt: now, createdBy: 'alice' }] });
    await put(MANIFEST, { manifestVersion: '1', name: 'Letter', kind: 'project', objectTypes: [] });
    await grantWorkspaceRole(storage, config, { creatorGhii: `alice@${N}`, orgId: ORG, ws: WS, grantee: `bob@${N}`, role: 'contributor', source: 'grant', grantedBy: `alice@${N}` });
    const deps = { storage, config };
    return {
        storage, deps,
        bring: (who: string, over: Record<string, unknown> = {}) => importMaterial(deps, callerFromAuth({ sub: who, owner: who, roles: ['owner'], scopes: [] }, N, storage),
            { id: 'avoindata:rent-index', organism_id: ORG, ws: WS, purpose: 'City newsletter', uses: ['publish'], ...over }),
        spaces: async () => ((await storage.getMemory(`alice@${N}`, MANIFEST))!.value as { objectTypes: unknown[] }).objectTypes,
        waiting: async () => {
            const out = await listSuggestions(deps, { principal: `alice@${N}`, owner: 'alice', roles: ['owner'], scopes: [] }, { orgId: ORG, ws: WS });
            if (!('suggestions' in out)) throw new Error(JSON.stringify(out));
            return out.suggestions.length;
        },
        products: async (who: string) => (await storage.listAllMemory({ ownerPrefix: who, limit: 1000 })).items.filter(r => r.key.startsWith('dataproducts.')).length,
    };
}

let w: Awaited<ReturnType<typeof makeWorld>>;
beforeEach(async () => {
    files.clear(); forgetCatalogueAnswers();
    files.set('catalogue', dataset('CC-BY-4.0', [csvResource]));
    files.set(CSV, () => new Response('city,rent\nTurku,1\n'));
    w = await makeWorld();
});
afterEach(() => { vi.restoreAllMocks(); w.storage.close(); });

const REFUSED: Array<[string, () => void, Record<string, unknown>, string]> = [
    ['a package that is not there', () => undefined, { id: 'pkg:bob/nothing' }, 'NOT_FOUND'],
    ['a dataset that is not there', () => { files.set('catalogue', () => new Response('', { status: 404 })); }, {}, 'NOT_FOUND'],
    ['a licence that does not give the use', () => { files.set('catalogue', dataset('CC-BY-NC-4.0', [csvResource])); }, { uses: ['commercial'] }, 'LICENCE_FORBIDS'],
    ['a dataset with no table', () => { files.set('catalogue', dataset('CC-BY-4.0', [{ name: 'Guide', format: 'PDF', url: 'https://files.example.org/guide.pdf' }])); }, {}, 'NO_TABLE'],
];

describe('an import that is refused', () => {
    it.each(REFUSED)('%s: no space is made', async (_what, arrange, over, code) => {
        arrange();
        expect(await w.bring('alice', over)).toMatchObject({ ok: false, code });
        expect(await w.spaces()).toEqual([]);
    });

    it.each(REFUSED)('%s: nobody is asked to approve a space, and the caller hears the reason', async (_what, arrange, over, code) => {
        arrange();
        expect(await w.bring('bob', over)).toMatchObject({ ok: false, code });
        expect(await w.waiting()).toBe(0);
    });

    it('for a file that is no table makes no space', async () => {
        files.set(CSV, () => new Response('<!doctype html><p>Moved</p>'));
        expect(await w.bring('alice')).toMatchObject({ ok: false, code: 'NO_TABLE' });
        expect(await w.spaces()).toEqual([]);
    });

    it('by an error of this node leaves no data product', async () => {
        vi.spyOn(w.storage, 'createStorageFile').mockRejectedValue(new Error('the disk is full'));
        await expect(w.bring('alice')).rejects.toThrow('the disk is full');
        expect(await w.products('alice')).toBe(0);
        expect(await w.spaces()).toEqual([]);
    });
});

describe('an import that goes on', () => {
    it('makes the space in the same call, and uses it the next time', async () => {
        expect(await w.bring('alice', { space: 'Sources' })).toMatchObject({ ok: true, data: { rows: 1, document: { space: 'Sources', published: true } } });
        expect(await w.spaces()).toMatchObject([{ name: 'Sources', namespace: 'shared.materials' }]);
        expect(await w.bring('alice')).toMatchObject({ ok: true, data: { document: { space: 'Sources' } } });
        expect(await w.spaces()).toHaveLength(1);
    });

    it('asks for the space first when somebody has to approve it, and imports nothing yet', async () => {
        expect(await w.bring('bob')).toMatchObject({ ok: false, code: 'SPACE_WAITS_FOR_APPROVAL' });
        expect(await w.waiting()).toBe(1);
        expect(await w.products('bob')).toBe(0);
    });
});

/**
 * @file test/unit/prover-r92-import-draft-waits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A page imported from a package with fewer readers while each publish waits for a person's
 *   approval. The workspace is opened to anyone while the page waits, and the approval publishes it after
 *   that: the page has no rows then, or the person who opened the workspace was told of it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-r92-import-draft-waits.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (change-prover, security review portion 92).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrganismMembershipRecord, OrganismRecord } from '../../src/storage/interface.js';

const CSV = 'https://files.example.org/rent.csv';
vi.mock('../../src/utils/url-validator.js', async (original) => ({
    ...(await original<Record<string, unknown>>()),
    safeFetch: async (url: string) => {
        if (String(url) === CSV) return new Response('city,rent\nOPENCELL,1\n');
        if (!String(url).includes('avoindata.suomi.fi')) return new Response('gone', { status: 404 });
        return new Response(JSON.stringify({ result: { name: 'rent-index', title: 'Rent index', license_id: 'CC-BY-4.0', metadata_modified: '2026-12-01T08:00:00', organization: { title: 'Statistics office' }, resources: [{ name: 'Rents', format: 'CSV', url: CSV }] } }));
    },
}));
const { SqliteStorage } = await import('../../src/storage/providers/sqlite/index.js');
const { loadConfig } = await import('../../src/config.js');
const { callerFromAuth } = await import('../../src/services/caller-context.js');
const { readerFor } = await import('../../src/services/classification/reader.js');
const { publishPackage } = await import('../../src/services/datapackage/store.js');
const { reuseImport } = await import('../../src/services/reuse/service.js');
const { readShareMetaOf, setWorkspaceShareOp } = await import('../../src/services/workspace/share.js');
const { createPublicCollectors } = await import('../../src/services/workspace/operations/public-collectors.js');
const { setThisNodeId } = await import('../../src/utils/gaii.js');

const N = 'reuse-open-share-test';
const ORG = 'org-letter';
const WS = 'ws-letter';
const now = '2026-12-24T12:00:00.000Z';
const MATERIALS = 'Materials';
/** What the share's answer says of the imported pages. */
interface Told { imported_items?: Array<{ space: string; id: string }>; imported_count?: number; imported_note?: string }

let storage: InstanceType<typeof SqliteStorage>;
const config = { ...loadConfig().config, nodeId: N, baseUrl: 'http://localhost:40050', reuseCatalogues: ['avoindata'] as never };
const person = (name: string) => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, N, storage);
const offer = async (visibility: string, name = 'prices') => {
    const rows = [{ city: 'SECRETCELL', price: 7 }, { city: 'Yhteensä', price: 7 }];
    const out = await publishPackage({ storage, config }, `carol@${N}`, { name, title: `The ${name}`, description: 'SECRETWORDS', changes: 'first', visibility, resources: [{ name: 'items', rows, schema: 'infer' }], provenance: { license: 'CC-BY-4.0' } }, { gaii: `carol@${N}`, kind: 'manual' });
    expect(out, JSON.stringify(out)).toMatchObject({ ok: true });
};
const share = async (body: Record<string, unknown>): Promise<Told> => {
    const out = await setWorkspaceShareOp({ storage, config }, { sub: `alice@${N}`, owner: 'alice' }, { orgId: ORG, ws: WS, body });
    expect(out, JSON.stringify(out)).toMatchObject({ ok: true });
    return out.ok ? out.data as Told : {};
};
/** The page as the public viewer hands it to a visitor with no account. */
const asVisitor = async (): Promise<string> => {
    const found = await createPublicCollectors(storage, config).collectPublicDocs(ORG, WS, await readShareMetaOf(storage, config, ORG, WS));
    return JSON.stringify(await found.release(readerFor({ storage, config }, undefined)));
};

beforeEach(async () => {
    setThisNodeId(N);
    storage = new SqliteStorage(':memory:');
    for (const name of ['alice', 'carol']) {
        await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now });
        await storage.createGHII({ ghii: `${name}@${N}`, username: name, nodeId: N, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now });
    }
    await storage.createOrganism({
        id: ORG, name: 'Letter', description: 'x', type: 'project', interests: [], creatorGhii: 'alice', createdBy: 'alice', owners: ['alice'],
        admins: [], members: ['alice', 'carol'], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
        moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${ORG}`, createdAt: now, updatedAt: now,
    } as OrganismRecord);
    for (const name of ['alice', 'carol']) await storage.createMembership({ id: `m-${name}`, organismId: ORG, ghii: name, role: name === 'alice' ? 'creator' : 'member', status: 'active', joinedAt: now } as OrganismMembershipRecord);
    const put = (key: string, value: unknown) => storage.setMemory({ key, ownerGaii: `alice@${N}`, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now });
    await put(`organism.${ORG}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Letter', createdAt: now, createdBy: 'alice' }] });
    await put(`organism.${ORG}.w.${WS}.meta.manifest`, { manifestVersion: '1', name: 'Letter', kind: 'project', objectTypes: [{ name: MATERIALS, namespace: 'shared.materials', mode: 'document' }] });
});
afterEach(() => { storage.close(); });

const { createOrganismGate } = await import('../../src/services/workspace/operations/gate.js');

describe('an imported page that waits for an approval while the workspace is opened', () => {
    it('shows no rows to a visitor, or the opening named it', async () => {
        await storage.setMemory({ key: `organism.${ORG}.meta.config`, ownerGaii: `alice@${N}`, value: { gates: { publish: { enabled: true, approverRole: 'owner' } } }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now });
        await offer('members');
        const out = await reuseImport({ storage, config }, person('alice'), { id: 'pkg:carol/prices', organism_id: ORG, ws: WS, purpose: 'City newsletter' });
        expect(out, JSON.stringify(out)).toMatchObject({ ok: true, data: { document: { published: false } } });
        const id = out.ok ? out.data.document!.id : '';
        const told = await share({ public: true, access: 'open' });
        // What the approval does (routes/organisms/gates.ts): the waiting draft is published.
        const published = await createOrganismGate(config, storage).publishDraft(ORG, WS, 'shared.materials', id, `alice@${N}`, null);
        expect(published).toMatchObject({ ok: true });
        expect({ named: (told.imported_items ?? []).some(p => p.id === id), visitorReadsRows: (await asVisitor()).includes('SECRETCELL') })
            .not.toEqual({ named: false, visitorReadsRows: true });
    });
});

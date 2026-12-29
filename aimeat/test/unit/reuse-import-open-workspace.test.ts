/**
 * @file test/unit/reuse-import-open-workspace.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A data package with a limited audience, imported into a workspace (services/reuse/): the
 *   page keeps its rows, its totals and its description out when the workspace's share opens the page to
 *   anyone with the link, and has them everywhere else. Open data has them in both. A share that opens
 *   pages imported from a package with fewer readers names those pages in its answer and is not refused.
 *   The pages are read as an anonymous visitor's request reads them; the storage is a real SQLite one.
 * @usage cd aimeat && pnpm exec vitest run test/unit/reuse-import-open-workspace.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 92, B-3).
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
const { readShareMetaOf, setWorkspaceShareOp, shareOpensSomething } = await import('../../src/services/workspace/share.js');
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
const bring = async (id: string) => {
    const out = await reuseImport({ storage, config }, person('alice'), { id, organism_id: ORG, ws: WS, purpose: 'City newsletter' });
    expect(out, JSON.stringify(out)).toMatchObject({ ok: true, data: { document: { published: true } } });
    return out.ok ? out.data.document! : null!;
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
const stored = async (id: string): Promise<string> => JSON.stringify((await storage.getMemoryByKeysAnyOwner([`organism.${ORG}.w.${WS}.shared.materials.${id}.latest`]))[0]?.value);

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

describe('an import of a package with a limited audience into an open workspace', () => {
    it.each([
        ['the space is open, the package is for an organism', { spaces: { [MATERIALS]: true }, access: 'open' }, `organism:${ORG}`],
        ['the workspace is open, the package is for the members', { public: true, access: 'open' }, 'members'],
    ])('%s: the page has no rows, no totals and no description', async (_what, body, visibility) => {
        await offer(visibility);
        await share(body);
        const doc = await bring('pkg:carol/prices');
        const page = await asVisitor();
        // The page is there, with its source and its licence.
        for (const part of ['The prices', 'CC-BY-4.0', 'pkg:carol/prices', 'The rows are not shown here']) expect(page).toContain(part);
        for (const part of ['SECRETCELL', 'SECRETWORDS', 'Yhteens']) expect(page).not.toContain(part);
        expect(await stored(doc.id)).not.toContain('SECRETCELL');
    });

    it.each([
        ['is not shared', null],
        ['is shared with every account', { spaces: { [MATERIALS]: true }, access: 'account' }],
        ['is shared, and its own setting keeps this space closed', { public: true, spaces: { [MATERIALS]: false }, access: 'open' }],
    ])('the page has its rows and its description when the workspace %s', async (_what, body) => {
        await offer(`organism:${ORG}`);
        if (body) await share(body);
        const doc = await bring('pkg:carol/prices');
        for (const part of ['SECRETCELL', 'SECRETWORDS']) expect(await stored(doc.id)).toContain(part);
    });

    it('a public package and an open dataset are shown whole in an open workspace', async () => {
        await offer('public');
        await share({ public: true, access: 'open' });
        await bring('pkg:carol/prices');
        await bring('avoindata:rent-index');
        const page = await asVisitor();
        for (const part of ['SECRETCELL', 'SECRETWORDS', 'OPENCELL']) expect(page).toContain(part);
    });

    it('the rows come back with the next import after the sharing ended', async () => {
        await offer('members');
        await share({ public: true, access: 'open' });
        const doc = await bring('pkg:carol/prices');
        await share({ public: false });
        expect((await bring('pkg:carol/prices')).id).toBe(doc.id);
        expect(await stored(doc.id)).toContain('SECRETCELL');
    });
});

describe('a space or a workspace that is opened after the import', () => {
    it.each([
        ['the space', { spaces: { [MATERIALS]: true }, access: 'open' }],
        ['the workspace', { public: true, access: 'open' }],
    ])('%s: the answer names the pages whose package has fewer readers, and the share is on', async (_what, body) => {
        await offer('members');
        await offer('public', 'rents');
        const doc = await bring('pkg:carol/prices');
        await bring('pkg:carol/rents');
        await bring('avoindata:rent-index');
        const told = await share(body);
        expect(told).toMatchObject({ imported_items: [{ space: MATERIALS, id: doc.id }], imported_count: 1, imported_note: expect.stringMatching(/fewer people/) });
        expect(await asVisitor()).toContain('SECRETCELL');
    });

    it('nothing is said of a share that is not open to anyone, of one that closes, or of a page without the rows', async () => {
        await offer('members');
        await share({ public: true, access: 'open' });
        // Written without its rows, because the workspace was open already.
        await bring('pkg:carol/prices');
        expect(await share({ spaces: { [MATERIALS]: true } })).not.toHaveProperty('imported_items');
        await share({ public: false, spaces: { [MATERIALS]: false } });
        await bring('pkg:carol/prices');
        expect(await share({ spaces: { [MATERIALS]: true }, access: 'account' })).not.toHaveProperty('imported_items');
        // The same share, now for anyone with the link.
        expect(await share({ access: 'open' })).toMatchObject({ imported_count: 1 });
        expect(await share({ spaces: { [MATERIALS]: false } })).not.toHaveProperty('imported_items');
    });

    it.each([
        ['the workspace is not shared yet', null, { public: true, access: 'open' }],
        ['the workspace is shared with every account', { public: true, access: 'account' }, { access: 'open' }],
    ])('an agent whose opening waits for its owner is told what the approval opens, when %s', async (_what, before, body) => {
        await offer('members');
        const doc = await bring('pkg:carol/prices');
        if (before) await share(before);
        const asking = { ...config, publishGate: 'agents' as const };
        const agent = `helper#alice@${N}`;
        const caller = callerFromAuth({ sub: agent, owner: 'alice', roles: ['agent'], scopes: ['organism:write'] }, N, storage);
        const out = await setWorkspaceShareOp({ storage, config: asking }, { sub: agent, owner: 'alice' }, { orgId: ORG, ws: WS, body }, { caller });
        expect(out, JSON.stringify(out)).toMatchObject({ ok: true, asked: true, data: { imported_items: [{ space: MATERIALS, id: doc.id }], imported_count: 1 } });
        // Nothing is open to anyone until the owner approves.
        expect(shareOpensSomething(await readShareMetaOf(storage, config, ORG, WS))).toBe(false);
    });

    it('a package its maker opened to everyone meanwhile is not named', async () => {
        await offer('members');
        await bring('pkg:carol/prices');
        await offer('public');
        expect(await share({ public: true, access: 'open' })).not.toHaveProperty('imported_items');
    });

    it('names at most fifty pages and says how many there are', async () => {
        await offer('members');
        const doc = await bring('pkg:carol/prices');
        const key = `organism.${ORG}.w.${WS}.shared.materials.${doc.id}.latest`;
        const page = (await storage.getMemoryByKeysAnyOwner([key]))[0]!;
        for (let n = 0; n < 60; n++) await storage.setMemory({ ...page, key: `organism.${ORG}.w.${WS}.shared.materials.copy-${n}.latest` });
        const told = await share({ public: true, access: 'open' });
        expect(told.imported_items).toHaveLength(50);
        expect(told.imported_count).toBe(61);
    });
});

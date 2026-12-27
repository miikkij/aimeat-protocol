/**
 * @file test/unit/datapackage-trusted-facts.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a data package's sheet, listings and descriptor say, decided on the service's own
 *   records and the labels its readers ask (secaudit m11), against SqliteStorage(':memory:') with
 *   classification on and one label hidden from AI (classification-fixtures.ts):
 *     F-7f4db2e4d4  the ODPS sheet and the schema.org document state the recorded audience, not a
 *                   rewritten pointer's.
 *     F-2dbd677541  the catalogue listing takes the version, the addresses and the table sizes from the
 *                   audience record, not from a manifest a memory write rewrote; the owner's title stays.
 *     C1            a reader the version's source labels keep out of the descriptor at GET /v1/pub opens
 *                   no descriptor and lists no such version; the owner opens both, and an unlabelled
 *                   package opens to the same reader.
 *     C2            the MCP resource list leaves out a package whose catalogue entry a label hides from
 *                   the session, and still lists the others.
 *     C6            the public dataset page gives no head, and IndexNow hears nothing, for a public
 *                   package whose catalogue entry a label hides from a reader with no account.
 *   Each was seen red on the source before the change.
 * @usage cd aimeat && pnpm exec vitest run test/unit/datapackage-trusted-facts.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (secaudit m11).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/server';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { publishPackage, openPackage, listVersions, type ProducedBy } from '../../src/services/datapackage/store.js';
import { recordDatapackageAudiencesOnce } from '../../src/services/datapackage-record/audience-record.js';
import { versionAudienceOf } from '../../src/services/datapackage/odps-read.js';
import { allDatasetFacts, invalidateDatasetFacts } from '../../src/services/datapackage/catalogue-facts.js';
import { catalogueKeyRoot } from '../../src/utils/package-catalogue-key.js';
import { datasetPageOf } from '../../src/services/datapackage/landing-page.js';
import { latestKey, type LatestPointer } from '../../src/services/datapackage-record/contract.js';
import { registerDatapackageResource } from '../../src/mcp/datapackage-resource.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { setLabel, memoryTarget, type LabelActor } from '../../src/services/classification/labels.js';
import { hideFromAiOnNode, HIDDEN_LABEL } from './classification-fixtures.js';

const indexNow = vi.hoisted(() => ({ urls: [] as string[] }));
vi.mock('../../src/services/search-announce/indexnow.js', async (orig) => ({
    ...(await orig() as object),
    submitToIndexNow: async (_c: unknown, _s: unknown, urls: string[]) => { indexNow.urls.push(...urls); return { ok: true }; },
}));

const N = 'dp-m11-facts';
const ALICE = `alice@${N}`;
const AGENT = `claude#alice@${N}`;
const person: LabelActor = { principal: ALICE, ownerGhii: ALICE, ownerName: 'alice', kind: 'human' };
const ownerReader = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] };
const agentReader = { sub: AGENT, owner: 'alice', roles: ['agent'], scopes: ['storage:read'] };
let storage: SqliteStorage;
let config: AimeatConfig;
let deps: { storage: SqliteStorage; config: AimeatConfig };
const byOwner: ProducedBy = { gaii: ALICE, kind: 'manual' };

async function publish(name: string, rows: Array<Record<string, unknown>>, visibility: string, labelSource?: ReturnType<typeof memoryTarget>[]) {
    const out = await publishPackage(deps, ALICE, { name, title: `Title of ${name}`, changes: 'v', visibility, resources: [{ name: 'rows', rows, schema: 'infer' }] },
        byOwner, labelSource ? { labelSource } : {});
    if (!out.ok) throw new Error(`${out.code}: ${out.message}`);
    return out;
}
const manifestKeyOf = (name: string) => `${catalogueKeyRoot(`pkg:alice/${name}`)}/manifest`;
async function hideManifest(name: string): Promise<void> {
    await setLabel(deps, person, memoryTarget(ALICE, manifestKeyOf(name)), { label: HIDDEN_LABEL });
    invalidateDatasetFacts();
}

beforeAll(async () => {
    setThisNodeId(N);
    storage = new SqliteStorage(':memory:');
    config = { ...loadConfig().config, nodeId: N, baseUrl: 'http://localhost', classificationMode: 'all', aiProvenance: false } as AimeatConfig;
    deps = { storage, config };
    const stamp = new Date().toISOString();
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: stamp } as never);
    await hideFromAiOnNode(storage, N);
    await recordDatapackageAudiencesOnce(storage, { nodeId: N });
});
afterAll(() => { setThisNodeId(null); storage.close(); });

describe('the sheet states the recorded audience (F-7f4db2e4d4)', () => {
    it('a pointer rewritten to say public does not make a members version read public', async () => {
        const out = await publish('sheet', [{ a: 1 }], 'members');
        const forged = { ...(JSON.parse((await storage.getStorageFile(ALICE, latestKey('sheet')))!.data.toString('utf8')) as LatestPointer), visibility: 'public' };
        expect(await versionAudienceOf(deps, ALICE, 'sheet', out.contentHash, forged)).toBe('members');
    });
    it('kept: a public version reads public', async () => {
        const out = await publish('sheet-pub', [{ a: 1 }], 'public');
        expect(await versionAudienceOf(deps, ALICE, 'sheet-pub', out.contentHash, null)).toBe('public');
    });
});

describe('the catalogue listing takes the addresses and sizes from the record (F-2dbd677541)', () => {
    it('a manifest rewritten through memory names no other host, version or row count; the title stays the owner\'s', async () => {
        const out = await publish('listed', [{ a: 1 }, { a: 2 }], 'public');
        const key = manifestKeyOf('listed');
        const rec = (await storage.getMemory(ALICE, key))!;
        const value = rec.value as { name: string; x_aimeat_datapackage: Record<string, unknown> };
        const block = value.x_aimeat_datapackage;
        await storage.setMemory({ ...rec, version: rec.version + 1, value: { ...value, name: 'Owner words', x_aimeat_datapackage: {
            ...block, title: 'Owner words', descriptorUrl: 'https://elsewhere.example/v1/pub/x/datapackage.json', contentHash: `sha256:${'f'.repeat(64)}`,
            resources: [{ name: 'rows', rowCount: 999, fields: 9 }],
        } } });
        invalidateDatasetFacts();
        const f = (await allDatasetFacts(storage)).find(x => x.name === 'listed')!;
        expect(f.descriptorUrl).toBe(out.descriptorUrl);
        expect(f.contentHash).toBe(out.contentHash);
        expect(f.resources.map(r => [r.rowCount, r.csvUrl.startsWith('http://localhost/')])).toEqual([[2, true]]);
        expect(f.title).toBe('Owner words');
    });
});

describe('the descriptor asks the labels the version keeps (C1)', () => {
    beforeAll(async () => {
        await setLabel(deps, person, memoryTarget(ALICE, 'notes.secret'), { label: HIDDEN_LABEL });
        await publish('labelled', [{ secret_column: 1 }], 'private', [memoryTarget(ALICE, 'notes.secret')]);
        await publish('plain', [{ a: 1 }], 'private');
    });
    it('an agent the source label keeps out opens no descriptor and lists no version', async () => {
        expect(await openPackage(deps, 'pkg:alice/labelled', N, agentReader)).toBeNull();
        expect(await listVersions(deps, ALICE, 'labelled', agentReader)).toEqual([]);
    });
    it('kept: the owner opens and lists it, and the agent opens an unlabelled package', async () => {
        expect((await openPackage(deps, 'pkg:alice/labelled', N, ownerReader))?.descriptor.resources[0]?.schema.fields[0]?.name).toBe('secret_column');
        expect((await listVersions(deps, ALICE, 'labelled', ownerReader)).length).toBe(1);
        expect(await openPackage(deps, 'pkg:alice/plain', N, agentReader)).not.toBeNull();
    });
});

describe('the MCP resource list asks the catalogue entry\'s label (C2)', () => {
    it('leaves out a package whose catalogue entry is hidden from the agent, and lists the rest', async () => {
        await publish('mcp-hidden', [{ a: 1 }], 'members');
        await publish('mcp-shown', [{ a: 1 }], 'members');
        await hideManifest('mcp-hidden');
        let template: { listCallback?: (extra: unknown) => Promise<{ resources: Array<{ uri: string }> }> } | undefined;
        const mcp = { registerResource: (_n: string, t: never) => { template = t; } } as unknown as McpServer;
        registerDatapackageResource(mcp, storage, config, () => callerFromAuth(agentReader, N, storage));
        const uris = (await template!.listCallback!({})).resources.map(r => r.uri);
        expect(uris).toContain('aimeat://datapackage/alice/mcp-shown');
        expect(uris).not.toContain('aimeat://datapackage/alice/mcp-hidden');
    });
});

describe('the public dataset page and IndexNow ask the catalogue entry\'s label (C6)', () => {
    it('a public package whose catalogue entry is hidden from a reader with no account gets no head and no notice', async () => {
        await publish('page-hidden', [{ a: 1 }], 'public');
        await hideManifest('page-hidden');
        expect(await datasetPageOf(deps, 'alice', 'page-hidden')).toBeNull();
        indexNow.urls.length = 0;
        await publish('page-hidden', [{ a: 2 }], 'public');
        await vi.waitFor(async () => { await new Promise(r => setTimeout(r, 20)); });
        expect(indexNow.urls.some(u => u.endsWith('/page-hidden'))).toBe(false);
    });
    it('kept: an unlabelled public package has its head, and its publish goes to IndexNow', async () => {
        indexNow.urls.length = 0;
        await publish('page-shown', [{ a: 1 }], 'public');
        await vi.waitFor(() => { expect(indexNow.urls.some(u => u.endsWith('/page-shown'))).toBe(true); });
        expect((await datasetPageOf(deps, 'alice', 'page-shown'))?.title).toMatch(/Title of page-shown/);
    });
});

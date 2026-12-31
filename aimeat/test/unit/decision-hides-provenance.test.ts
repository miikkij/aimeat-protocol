/**
 * @file test/unit/decision-hides-provenance.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The provenance record of content is public while something anybody may open points at it. A
 *   decision that hides the content takes that away for every kind a provenance record can be of (security
 *   review portion 85, H-6). LINKED names those kinds and NOT_LINKED the others with the reason, and the two
 *   together are every kind a report can name: a new kind turns this file red until somebody says which it is.
 *
 *   USE KEPT: the owner reads the record of their hidden content, a record that another open item also
 *   carries stays public, and a name that only begins like the decided one stays.
 *
 *   A run without DATABASE_URL checks SQLite alone.
 * @usage cd aimeat && pnpm exec vitest run test/unit/decision-hides-provenance.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 85, H-6).
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { twoProviders, type TestStorage } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { FLAG_TARGET_TYPES } from '../../src/models/tool-input-vocabulary.js';
import type { AiProvenance } from '../../src/models/ai-provenance-schemas.js';
import { aiProvenanceRouter } from '../../src/routes/ai-provenance.js';
import { startWithheldSync, stopWithheldSync } from '../../src/services/moderation/withheld.js';
import { servedPageProvenanceIds } from '../../src/services/page-provenance/served-page.js';
import { mergePortfolioConfig } from '../../src/services/portfolio-record/config.js';
import type { FlagRecord, MemoryRecord } from '../../src/storage/interface.js';
import { setWithheldState } from '../../src/storage/withheld-state.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { catalogueKeyRoot } from '../../src/utils/package-catalogue-key.js';
import { decide } from '../helpers/decided.js';
import { ghiiOf, provenanceUnitNode, type ProvenanceUnitNode } from '../helpers/provenance-unit-node.js';

requirePostgresWhenAsked('decision-hides-provenance');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const NODE = 'hidden-provenance';

/** What each kind's decision hides: the items of alice's that carry a record, `file:` for a stored file. */
type Linked = { target: (alice: string, x: string) => string; hides: (alice: string, x: string) => string[]; stays: (x: string) => string[] };
const LINKED: Partial<Record<(typeof FLAG_TARGET_TYPES)[number], Linked[]>> = {
    memory: [{ target: (a, x) => `${a}::notes.${x}`, hides: (_a, x) => [`notes.${x}`], stays: x => [`notes.${x}b`] }],
    file: [{ target: (a, x) => `${a}::docs/${x}.txt`, hides: (_a, x) => [`file:docs/${x}.txt`], stays: x => [`file:docs/${x}.txt.old`] }],
    skill: [{ target: (a, x) => `${a}::s-${x}`, hides: (_a, x) => [`skills.s-${x}.manifest`, `skills.s-${x}.body`], stays: x => [`skills.s-${x}b.body`] }],
    knowledge: [
        { target: (a, x) => `${a}::k-${x}`, hides: (_a, x) => [`packages/k-${x}/manifest`, `packages/k-${x}/data`], stays: x => [`packages/k-${x}b/data`] },
        // A report stored before ids had one form names the package alone.
        { target: (_a, x) => `k-${x}`, hides: (_a, x) => [`packages/k-${x}/data`], stays: x => [`packages/k-${x}b/data`] },
    ],
    data_package: [{
        target: (a, x) => `${a}::d-${x}`,
        hides: (a, x) => [`file:datapkg/d-${x}/latest.json`, `${catalogueKeyRoot(`pkg:${a.split('@')[0]}/d-${x}`)}/manifest`],
        stays: x => [`file:datapkg/d-${x}b/latest.json`],
    }],
    organism: [{ target: (_a, x) => `o-${x}`, hides: (_a, x) => [`organism.o-${x}.ws.w1.about`], stays: x => [`organism.o-${x}b.ws.w1.about`] }],
};
/** Held by another test, or a kind no item with a provenance record is of. */
const NOT_LINKED: Partial<Record<(typeof FLAG_TARGET_TYPES)[number], string>> = {
    app: 'storage-conformance-provenance.test.ts',
    board_post: 'storage-conformance-provenance.test.ts',
    ai_provenance: 'storage-conformance-provenance.test.ts',
    account: 'the refresh closes the account, storage-conformance-provenance.test.ts',
    portfolio: 'the page is an owner-only file that a page address serves; the last test here',
    action: 'an action carries no record',
    agent: 'an agent carries no record; its public memory is decided by its records',
    message: 'a message is never public',
    extension: 'its public memory goes with it as an account of its own (closed-extension-memory.test.ts)',
    cortex: 'a cortex carries no record',
    link: 'an address outside this node',
};

describe('every kind a report can name', () => {
    it('either has its provenance records hidden here, or says why it has none', () => {
        expect([...Object.keys(LINKED), ...Object.keys(NOT_LINKED)].sort()).toEqual([...FLAG_TARGET_TYPES].sort());
    });
});

describe.each(names)('%s', which => {
    let s: TestStorage, config: AimeatConfig, x = '', alice = '', bob = '';
    const at = new Date().toISOString();

    beforeEach(async () => {
        setThisNodeId(NODE);
        s = storageOf(which);
        config = { ...loadConfig().config, nodeId: NODE, hideClosedContent: true } as AimeatConfig;
        x = randomUUID().slice(0, 8);
        [alice, bob] = [`alice${x}@${NODE}`, `bob${x}@${NODE}`];
        for (const ghii of [alice, bob]) {
            const name = ghii.split('@')[0]!;
            await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
            await s.createGHII({ ghii, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
        }
    });
    afterEach(() => { stopWithheldSync(); setWithheldState([], [], [], false); setThisNodeId(null); });

    const statement = async (owner: string): Promise<string> => {
        const id = `p-${randomUUID()}`;
        await s.createAiProvenance({
            id, ownerGhii: owner, principal: owner, contentHash: null, generatedAt: at, createdAt: at,
            record: { spec: 'aimeat.provenance/v1', level: 'ai-generated', humanInvolvement: 'none', generatedAt: at, attestation: { stampedBy: 'node', observed: true } } as unknown as AiProvenance,
        });
        return id;
    };
    /** One public item, `file:<key>` or a memory key, that carries `id`. */
    const item = async (owner: string, name: string, id: string, visibility = 'public'): Promise<void> => {
        if (name.startsWith('file:')) {
            await s.createStorageFile({ key: name.slice(5), ownerGaii: owner, visibility, mimeType: 'text/plain', size: 1, data: Buffer.from('x'), createdAt: at, aiProvenanceId: id } as never);
            return;
        }
        await s.setMemory({ key: name, ownerGaii: owner, value: {}, visibility, tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at, aiProvenanceId: id } as MemoryRecord);
    };
    const open = async (id: string): Promise<boolean> => (await s.publiclyLinkedProvenanceIds([id])).includes(id);

    const cases = Object.entries(LINKED).flatMap(([type, list]) => list!.map((c, i) => [type, i, c] as const));
    it.each(cases)('a decision against a %s (form %i) hides the provenance records of what it hides, and no other', async (type, _i, c) => {
        const hidden = new Map<string, string>(), kept = new Map<string, string>();
        for (const name of c.hides(alice, x)) { hidden.set(name, await statement(alice)); await item(alice, name, hidden.get(name)!); }
        for (const name of c.stays(x)) { kept.set(name, await statement(alice)); await item(alice, name, kept.get(name)!); }
        for (const id of [...hidden.values(), ...kept.values()]) expect(await open(id)).toBe(true);

        const flag = await decide(s, type as FlagRecord['targetType'], c.target(alice, x));
        await startWithheldSync(s, config);
        for (const [name, id] of hidden) expect(await open(id), name).toBe(false);
        for (const [name, id] of kept) expect(await open(id), name).toBe(true);

        // Another person's open item carries the same record: the record is read through that one.
        for (const id of hidden.values()) await item(bob, `quote.${id}`, id);
        for (const [name, id] of hidden) expect(await open(id), `${name}, quoted by bob`).toBe(true);
        await s.updateFlag(flag, { status: 'dismissed' });
    });

    it('a decision against a portfolio hides the provenance record of the page', async () => {
        const id = await statement(alice);
        await item(alice, 'file:portfolio/index.html', id, 'owner');
        await mergePortfolioConfig(s, alice, { enabled: true });
        await startWithheldSync(s, config);
        expect([...await servedPageProvenanceIds(s, config, [id])]).toEqual([id]);
        const flag = await decide(s, 'portfolio', alice);
        await startWithheldSync(s, config);
        expect([...await servedPageProvenanceIds(s, config, [id])]).toEqual([]);
        await s.updateFlag(flag, { status: 'dismissed' });
    });
});

describe('GET /v1/provenance/:id of a public file a moderator decided against', () => {
    let node: ProvenanceUnitNode;
    beforeEach(async () => { node = await provenanceUnitNode((config, storage) => [aiProvenanceRouter(config, storage)], { hideClosedContent: true }); });
    afterEach(async () => { stopWithheldSync(); setWithheldState([], [], [], false); await node.close(); });

    it('answers 404 to a stranger and 200 to the owner', async () => {
        const alice = await node.owner('alice'), at = new Date().toISOString(), id = `p-${randomUUID()}`;
        await node.storage.createAiProvenance({
            id, ownerGhii: ghiiOf('alice'), principal: ghiiOf('alice'), contentHash: null, generatedAt: at, createdAt: at,
            record: { spec: 'aimeat.provenance/v1', level: 'ai-generated', humanInvolvement: 'none', generatedAt: at, attestation: { stampedBy: 'node', observed: true } } as unknown as AiProvenance,
        });
        await node.storage.createStorageFile({ key: 'docs/tea.txt', ownerGaii: ghiiOf('alice'), visibility: 'public', mimeType: 'text/plain', size: 1, data: Buffer.from('x'), createdAt: at, aiProvenanceId: id } as never);
        await startWithheldSync(node.storage, node.config);
        expect((await node.call(`/v1/provenance/${id}`)).status).toBe(200);
        await decide(node.storage, 'file', `${ghiiOf('alice')}::docs/tea.txt`);
        await startWithheldSync(node.storage, node.config);
        const stranger = await node.call(`/v1/provenance/${id}`);
        expect(stranger.status).toBe(404);
        expect(stranger.body.error.code).toBe('NOT_FOUND');
        expect((await node.call(`/v1/provenance/${id}`, { token: alice })).status).toBe(200);
    });
});

/**
 * @file test/unit/provenance-copies.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A copy says about AI what its source says, on every path that copies stored content
 *   (services/ai/provenance-copy.ts; security review portion 38, coherence C3 and remark 5, and the
 *   lead on the marked copy of a file), with the real routes on a real SQLite store:
 *   - POST /v1/memory/copy dropped the statement, so an AI-made public record lost its label the moment
 *     somebody copied it;
 *   - a package clone was silent for a person, and named an agent as the writer of what it cloned;
 *   - an app fork kept the level and lost who ran the model and the medium;
 *   - the file marked with its provenance carried no record on the node, and an app stored a public
 *     copy past the owner's publish question.
 *   KEPT: a copy of content that says nothing says nothing, and a person's copy inside their own
 *   account keeps the record it had.
 * @usage cd aimeat && pnpm exec vitest run test/unit/provenance-copies.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { deflateSync, crc32 } from 'node:zlib';
import type { MemoryRecord } from '../../src/storage/interface.js';
import { memoryRouter } from '../../src/routes/memory.js';
import { knowledgeRouter } from '../../src/routes/knowledge.js';
import { aiProvenanceRouter } from '../../src/routes/ai-provenance.js';
import { forkApp } from '../../src/services/app/lifecycle.js';
import { provenanceUnitNode, ghiiOf, gaiiOf, type ProvenanceUnitNode } from '../helpers/provenance-unit-node.js';

const ALICE = ghiiOf('alice');
const BOB = ghiiOf('bob');
const BOBS_AGENT = gaiiOf('helper', 'bob');

let node: ProvenanceUnitNode;
let alice = '';
let bob = '';
let bobsAgent = '';

const memory = (ownerGaii: string, key: string, value: unknown, over: Partial<MemoryRecord> = {}): Promise<unknown> => {
    const at = new Date().toISOString();
    return node.storage.setMemory({ key, ownerGaii, value, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at, ...over } as MemoryRecord);
};

beforeAll(async () => {
    node = await provenanceUnitNode(
        (config, storage) => [aiProvenanceRouter(config, storage), memoryRouter(config, storage), knowledgeRouter(config, storage)],
        { publishGate: 'off' },
    );
    alice = await node.owner('alice');
    bob = await node.owner('bob');
    bobsAgent = await node.agent('helper', 'bob', ['memory:read', 'memory:write']);
}, 60_000);
afterAll(async () => { await node.close(); });

describe('POST /v1/memory/copy', () => {
    const copy = (token: string, key: string, over: Record<string, unknown> = {}) =>
        node.call('/v1/memory/copy', { method: 'POST', token, body: { source_gaii: ALICE, key, visibility: 'public', ...over } });

    it('keeps the level, the model and the source of an AI-made record, for a person and for an agent', async () => {
        const source = await node.record('alice', { content: 'Made by a model.', generator: { model: 'stub/model', provider: 'Stub' }, mediaKind: 'text' });
        await memory(ALICE, 'story.ai', 'Made by a model.', { aiProvenanceId: source.id });
        for (const [token, holder] of [[bob, BOB], [bobsAgent, BOBS_AGENT]] as const) {
            expect((await copy(token, 'story.ai')).status).toBe(200);
            expect((await node.storage.getMemory(holder, 'story.ai'))?.value).toBe('Made by a model.');
            const row = await node.recordOnKey(holder, 'story.ai');
            expect(row?.ownerGhii).toBe(BOB);
            expect(row?.record).toMatchObject({
                level: 'ai-generated', humanInvolvement: 'none', mediaKind: 'text', derivedFrom: [source.id],
                generator: { model: 'stub/model', provider: 'Stub' }, attestation: { stampedBy: 'node', observed: false },
            });
            // The label anyone reading the copy is owed, as on the source.
            const read = await node.call(`/v1/provenance/${row!.id}`);
            expect(read.status).toBe(200);
            expect(read.body.data.provenance.disclosure.required).toBe(true);
        }
    });

    it('of a record that says nothing says nothing, and names nobody as the writer', async () => {
        await memory(ALICE, 'story.plain', 'No statement.');
        for (const [token, holder] of [[bob, BOB], [bobsAgent, BOBS_AGENT]] as const) {
            expect((await copy(token, 'story.plain')).status).toBe(200);
            expect((await node.storage.getMemory(holder, 'story.plain'))?.value).toBe('No statement.');
            expect(await node.recordOnKey(holder, 'story.plain')).toBeNull();
        }
    });
});

describe('POST /v1/knowledge/:id/clone', () => {
    const publish = async (id: string, entry: Partial<MemoryRecord>, manifest: Partial<MemoryRecord>): Promise<void> => {
        await memory(ALICE, `packages/${id}/e1`, { t: 'open' }, entry);
        await memory(ALICE, `packages/${id}/manifest`, {
            type: 'knowledge-package', name: 'Field notes', version: '1.0.0', author: 'alice', content_type: 'research', tags: ['notes'], language: 'en',
            synthesis: { level: 'original', description: 'notes' }, sharing: { catalog_listed: true, allow_clone: true, toll_morsels: 0 },
            entries: [{ key: `packages/${id}/e1`, title: 'e1', visibility: 'public' }],
        }, { tags: ['knowledge-package'], ...manifest });
    };

    it('keeps on the entry and the manifest what the source says, and does not name the cloning agent as the writer', async () => {
        const source = await node.record('alice', { level: 'synthesized', content: '{"t":"open"}', generator: { model: 'stub/model' } });
        await publish('p-ai', { aiProvenanceId: source.id }, { aiProvenanceId: source.id });
        const cl = await node.call('/v1/knowledge/p-ai/clone', { method: 'POST', token: bobsAgent, body: {} });
        expect(cl.status).toBe(201);
        const cloned = await node.storage.listMemory(BOBS_AGENT, { prefix: `packages/${cl.body.data.cloned_package_id}/` });
        expect(cloned).toHaveLength(2);
        for (const r of cloned) {
            expect((await node.storage.getAiProvenance(r.aiProvenanceId!))?.record, r.key).toMatchObject({ level: 'synthesized', generator: { model: 'stub/model' }, derivedFrom: [source.id] });
        }
    });

    it('of a package that says nothing says nothing', async () => {
        await publish('p-plain', {}, {});
        const cl = await node.call('/v1/knowledge/p-plain/clone', { method: 'POST', token: bobsAgent, body: {} });
        expect(cl.status).toBe(201);
        const cloned = await node.storage.listMemory(BOBS_AGENT, { prefix: `packages/${cl.body.data.cloned_package_id}/` });
        expect(cloned.map(r => r.aiProvenanceId ?? null)).toEqual([null, null]);
    });
});

describe('the fork of a private app', () => {
    it('keeps who ran the model and what the content is', async () => {
        const html = '<html><head><title>x</title></head><body>Hello</body></html>';
        const source = await node.record('alice', { content: html, generator: { model: 'stub/model', provider: 'Stub' }, mediaKind: 'text', mediaType: 'text/html' });
        await node.storage.createApp({
            ownerGaii: ALICE, ownerName: 'alice', filename: 'hello.html', versionNumber: 1,
            manifest: { name: 'hello', description: 'd', version: '1.0.0', author: 'alice', category: 'tool', tags: [] } as never,
            mimeType: 'text/html', size: html.length, data: Buffer.from(html), createdAt: new Date().toISOString(), aiProvenanceId: source.id, parked: true,
        } as never);
        const app = (await node.storage.getApp(ALICE, 'hello.html'))!;
        const out = await forkApp(node.storage, node.config, { source: app, callerOwner: 'bob', callerGhii: BOB, callerGaii: BOB, newFilename: 'hello-bob.html' } as never);
        expect(out).not.toHaveProperty('refusal');
        const fork = (await node.storage.getApp(BOB, 'hello-bob.html'))!;
        expect((await node.storage.getAiProvenance(fork.aiProvenanceId!))!.record).toMatchObject({
            level: 'ai-generated', mediaKind: 'text', mediaType: 'text/html', generator: { model: 'stub/model', provider: 'Stub' }, derivedFrom: [source.id],
        });
    });
});

/** A real 1x1 grey PNG. */
function png(): Buffer {
    const chunk = (type: string, data: Buffer): Buffer => {
        const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
        const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
        const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
        return Buffer.concat([len, td, crc]);
    };
    const head = Buffer.alloc(13); head.writeUInt32BE(1, 0); head.writeUInt32BE(1, 4); head[8] = 8;
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.from([0, 7]))), chunk('IEND', Buffer.alloc(0))]);
}

describe('POST /v1/provenance/embed', () => {
    const file = (key: string, visibility: string) => node.storage.createStorageFile({
        key, ownerGaii: ALICE, visibility, mimeType: 'image/png', size: png().length, data: png(), createdAt: new Date().toISOString(),
    } as never);
    const embed = (token: string, body: Record<string, unknown>) => node.call('/v1/provenance/embed', { method: 'POST', token, body });

    it('gives the marked file a record that states the strongest of what it was made from', async () => {
        const picture = await node.record('alice', { content: png(), mediaKind: 'image' });
        const caption = await node.record('alice', { level: 'assisted', humanInvolvement: 'light-review', content: 'A caption.' });
        await file('art/one.png', 'private');
        const r = await embed(alice, { storage_key: 'art/one.png', provenance_ids: [caption.id, picture.id] });
        expect(r.status).toBe(200);
        const marked = (await node.storage.getStorageFile(ALICE, r.body.data.storage_key))!;
        expect(marked.aiProvenanceId).toBe(r.body.data.ai_provenance_id);
        const row = (await node.storage.getAiProvenance(marked.aiProvenanceId!))!;
        expect(row.record.level).toBe('ai-generated');
        expect([...(row.record.derivedFrom ?? [])].sort()).toEqual([caption.id, picture.id].sort());
        expect(row.record.attestation?.contentHash).toBe(row.contentHash);
    });

    it('asks the owner before an app\'s marked copy is public, as an upload of it would, and the person needs no question', async () => {
        const gated = await provenanceUnitNode((config, storage) => [aiProvenanceRouter(config, storage)], { publishGate: 'agents-and-apps' });
        try {
            const person = await gated.owner('alice');
            const app = await gated.app('alice', 'studio.html', ['storage:write', 'storage:read']);
            const picture = await gated.record('alice', { content: png(), mediaKind: 'image' });
            await gated.storage.createStorageFile({ key: 'art/open.png', ownerGaii: ALICE, visibility: 'public', mimeType: 'image/png', size: png().length, data: png(), createdAt: new Date().toISOString() } as never);
            const body = { storage_key: 'art/open.png', provenance_ids: [picture.id] };
            const asked = await gated.call('/v1/provenance/embed', { method: 'POST', token: app, body: { ...body, output_key: 'art/by-app.png' } });
            expect(asked.status).toBe(200);
            expect(asked.body.data.visibility).not.toBe('public');
            expect(asked.body.data.publish_request).toBeTruthy();
            expect((await gated.storage.getStorageFile(ALICE, 'art/by-app.png'))!.visibility).toBe(asked.body.data.visibility);
            const own = await gated.call('/v1/provenance/embed', { method: 'POST', token: person, body: { ...body, output_key: 'art/by-alice.png' } });
            expect(own.status).toBe(200);
            expect((await gated.storage.getStorageFile(ALICE, 'art/by-alice.png'))!.visibility).toBe('public');
        } finally { await gated.close(); }
    });
});

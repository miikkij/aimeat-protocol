/**
 * @file test/unit/provenance-other-writes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The provenance rules on the write paths beside the memory write, with the real routes on
 *   a real SQLite store (security review portion 38):
 *   - a knowledge package states in its own `synthesis` that a model made it: an app without
 *     provenance:write keeps that AI statement on what it imports, and does not state that a person
 *     wrote or read it; a model name longer than the record keeps does not fail the import;
 *   - a file an app uploads through a presigned URL is held to the app's grant, although the PUT carries
 *     no token of its own;
 *   - a welcome page that opens for anyone is public content: it carries the label its record owes, is
 *     found by its hash and is counted (coherence C1, remark 9), and stops being so when it is switched
 *     off.
 * @usage cd aimeat && pnpm exec vitest run test/unit/provenance-other-writes.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { knowledgeRouter } from '../../src/routes/knowledge.js';
import { storageFilesRouter } from '../../src/routes/storage-files.js';
import { uploadRouter } from '../../src/routes/upload.js';
import { portfolioRouter } from '../../src/routes/portfolio.js';
import { aiProvenanceRouter } from '../../src/routes/ai-provenance.js';
import { buildAiTransparencyReport } from '../../src/services/transparency/transparency-report.js';
import { provenanceUnitNode, ghiiOf, gaiiOf, type ProvenanceUnitNode } from '../helpers/provenance-unit-node.js';

const ALICE = ghiiOf('alice');
let node: ProvenanceUnitNode;
let person = '';
let app = '';
let agent = '';

beforeAll(async () => {
    node = await provenanceUnitNode((config, storage) => [
        aiProvenanceRouter(config, storage), knowledgeRouter(config, storage), storageFilesRouter(config, storage), portfolioRouter(config, storage),
        uploadRouter(config, storage),
    ], { publishGate: 'off', aiLabelPublic: 'light' });
    person = await node.owner('alice');
    app = await node.app('alice', 'studio.html', ['memory:write', 'memory:read', 'storage:write', 'storage:read']);
    agent = await node.agent('writer', 'alice', ['memory:write', 'memory:read', 'storage:write', 'storage:read']);
}, 60_000);
afterAll(async () => { await node.close(); });

describe('a knowledge package', () => {
    const importPackage = (token: string, synthesis: Record<string, unknown>, extra: Record<string, unknown> = {}) => node.call('/v1/knowledge/import', {
        method: 'POST', token, body: {
            package: {
                type: 'knowledge-package', name: 'Field notes', version: '1.0.0', author: 'alice', content_type: 'research', tags: ['notes'], language: 'en',
                synthesis, sharing: { catalog_listed: false, allow_clone: false, toll_morsels: 0 }, entries: [{ key: 'e1', title: 'e1', visibility: 'private' }],
            },
            entry_data: { e1: { t: 'text' } }, ...extra,
        },
    });
    const recordOf = async (id: string) => (await node.recordOnKey(ALICE, `packages/${id}/manifest`))?.record;

    it('keeps the AI statement of its own synthesis when an app imports it', async () => {
        const r = await importPackage(app, { level: 'synthesized', description: 'Made from five sources.', model: 'stub/model' });
        expect(r.status).toBe(201);
        expect(await recordOf(r.body.data.package_id)).toMatchObject({ level: 'synthesized', humanInvolvement: 'none', generator: { model: 'stub/model' } });
        expect((await node.recordOnKey(ALICE, `packages/${r.body.data.package_id}/e1`))?.record.level).toBe('synthesized');
    });

    it('refuses an app\'s own statement that a person wrote it, and stores nothing', async () => {
        const before = (await node.storage.listMemory(ALICE, { prefix: 'packages/' })).length;
        const r = await importPackage(app, { level: 'synthesized', description: 'x' }, { ai_provenance: { level: 'original', human_involvement: 'full-human' } });
        expect(r.status).toBe(403);
        expect(r.body.error.code).toBe('SCOPE_DENIED');
        expect((await node.storage.listMemory(ALICE, { prefix: 'packages/' })).length).toBe(before);
        expect((await importPackage(person, { level: 'synthesized', description: 'x' }, { ai_provenance: { level: 'original', human_involvement: 'full-human' } })).status).toBe(201);
    });

    it('with a very long model name or a blank one is imported', async () => {
        const long = await importPackage(person, { level: 'ai-generated', description: 'x', model: 'm'.repeat(900) });
        expect(long.status).toBe(201);
        expect((await recordOf(long.body.data.package_id))?.generator?.model).toBe('m'.repeat(400));
        const blank = await importPackage(person, { level: 'ai-generated', description: ' ', model: '  ' });
        expect(blank.status).toBe(201);
        expect((await recordOf(blank.body.data.package_id))?.generator?.model).toBeUndefined();
    });
});

describe('a file through a presigned URL', () => {
    const bytes = Buffer.from('a text file');
    const mint = (token: string, key: string, over: Record<string, unknown> = {}) => node.call('/v1/storage', {
        method: 'POST', token, body: { key, mode: 'presigned', mime_type: 'text/plain', visibility: 'private', ...over },
    });

    it('that an app asked for does not state that a person wrote it; without the statement it is stored', async () => {
        const refused = await mint(app, 'docs/claim.txt', { ai_provenance: { level: 'original', human_involvement: 'full-human' } });
        expect(refused.status).toBe(403);
        expect(refused.body.error.code).toBe('SCOPE_DENIED');
        expect(await node.storage.getStorageFile(ALICE, 'docs/claim.txt')).toBeNull();

        const minted = await mint(app, 'docs/plain.txt');
        expect(minted.status).toBe(200);
        const url = new URL(minted.body.data.upload_url);
        const put = await node.put(url.pathname + url.search, bytes, 'text/plain');
        expect(put.status).toBe(200);
        expect((await node.storage.getStorageFile(ALICE, 'docs/plain.txt'))?.data.toString()).toBe('a text file');
    });

    it('that an app asked for with the permission is held to it when the bytes arrive', async () => {
        const holder = await node.app('alice', 'press.html', ['storage:write', 'provenance:write']);
        const statement = { ai_provenance: { level: 'original', human_involvement: 'full-human' } };
        const send = async (key: string, between?: () => Promise<unknown>) => {
            const minted = await mint(holder, key, statement);
            expect(minted.status).toBe(200);
            await between?.();
            const url = new URL(minted.body.data.upload_url);
            return node.put(url.pathname + url.search, bytes, 'text/plain');
        };
        expect((await send('docs/kept.txt')).status).toBe(200);
        const kept = await node.storage.getStorageFile(ALICE, 'docs/kept.txt');
        expect((await node.storage.getAiProvenance(kept!.aiProvenanceId!))?.record.level).toBe('original');

        // The person takes the permission away between the address and the bytes.
        const grant = (await node.storage.listAppGrantsByOwner('alice')).find(g => g.app === 'alice/press.html')!;
        const late = await send('docs/late.txt', () => node.storage.updateAppGrant(grant.grantId, { scopes: ['storage:write'] }));
        expect(late.status).toBe(403);
        expect(late.body.error).toBe('SCOPE_DENIED'); // PUT /v1/upload answers { success, error, message }
        expect(await node.storage.getStorageFile(ALICE, 'docs/late.txt')).toBeNull();
    });

    it('a record that names no bytes is not put on a file by an app, and its own AI call is', async () => {
        const reviewed = await node.record('alice', { stampedBy: 'principal', level: 'original', humanInvolvement: 'full-human', content: undefined });
        const upload = (key: string, id: string) => node.call('/v1/storage', { method: 'POST', token: app, body: { key, data: bytes.toString('base64'), mime_type: 'text/plain', visibility: 'private', ai_provenance_id: id } });
        const r = await upload('docs/reviewed.txt', reviewed.id);
        expect(r.status).toBe(403);
        expect(r.body.error.code).toBe('SCOPE_DENIED');
        expect(await node.storage.getStorageFile(ALICE, 'docs/reviewed.txt')).toBeNull();
        const own = await node.record('alice', { content: bytes });
        expect((await upload('docs/own.txt', own.id)).status).toBe(201);
        expect((await node.storage.getStorageFile(ALICE, 'docs/own.txt'))?.aiProvenanceId).toBe(own.id);
    });
});

describe('a welcome page', () => {
    it('that opens for anyone carries its label, is found by its hash and is counted; switched off it is not', async () => {
        const up = await node.call('/v1/portfolio/upload', { method: 'PUT', token: agent, body: { html: '<!doctype html><html><body><h1>Made by an agent</h1></body></html>', enable: true } });
        expect(up.status).toBe(200);
        const shown = (await node.call('/v1/portfolio/data/alice')).body.data.ai_provenance;
        expect(shown.record.disclosure.required).toBe(true);
        const hash = shown.record.attestation.contentHash as string;
        const byHash = async () => (await node.call(`/v1/provenance/by-hash/${hash.replace('sha256:', '')}`)).body.data.records.map((r: { id: string }) => r.id);
        const report = () => buildAiTransparencyReport(node.storage, { ownerGhii: ALICE, labelPolicy: 'light', config: node.config });
        expect(await byHash()).toEqual([shown.id]);
        const open = await report();
        expect({ public: open.public_total, labelled: open.labelled }).toEqual({ public: 1, labelled: 1 });

        expect((await node.call('/v1/portfolio/config', { method: 'PUT', token: person, body: { enabled: false } })).status).toBe(200);
        expect(await byHash()).toEqual([]);
        expect((await report()).public_total).toBe(0);
        expect((await node.storage.getStorageFile(gaiiOf('writer', 'alice'), 'portfolio/index.html') ?? await node.storage.getStorageFile(ALICE, 'portfolio/index.html'))?.aiProvenanceId).toBe(shown.id);
    });
});

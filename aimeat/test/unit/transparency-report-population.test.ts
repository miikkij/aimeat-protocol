/**
 * @file test/unit/transparency-report-population.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the AI transparency report counts, lists and tells an owner, on a real SQLite store
 *   (security review portion 38):
 *   - what a program or a person made is not unlabelled AI content, in the count, the list and the
 *     sweep's notice (F-043f310389);
 *   - the report and the list beside it hold the same window for any `since_days` (F-d516b3e088);
 *   - an app with a disclosure gap is listed on a node with more than 1000 apps (F-696576e5ff);
 *   - one account with many unlabelled items does not keep another from its notice (F-a1a99faa04);
 *   - an app or an agent with wallet:read gets the counts, and the newest records with memory:read
 *     (F-f1f53f73bf); a row's `disclosure_required` is decided for the item as it is now (coherence C8).
 * @usage cd aimeat && pnpm exec vitest run test/unit/transparency-report-population.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { MemoryRecord } from '../../src/storage/interface.js';
import type { AiProvenance } from '../../src/models/ai-provenance-schemas.js';
import { aiTransparencyRouter } from '../../src/routes/ai-transparency.js';
import { buildAiTransparencyReport, listUnlabelledPublic } from '../../src/services/transparency/transparency-report.js';
import { sweepUndisclosedPublicContent } from '../../src/services/transparency/disclosure-sweep.js';
import { provenanceUnitNode, ghiiOf, type ProvenanceUnitNode } from '../helpers/provenance-unit-node.js';

let node: ProvenanceUnitNode;
const NOW = Date.now();
const ago = (seconds: number): string => new Date(NOW - seconds * 1000).toISOString();

/** A memory record with its provenance record. `policy: 'off'` content the node decided needs no label. */
async function item(owner: string, id: string, over: { level?: string; at?: string; visibility?: string; unlabelled?: boolean } = {}): Promise<void> {
    const at = over.at ?? ago(60);
    const record = {
        spec: 'aimeat.provenance/v1', level: over.level ?? 'ai-generated', humanInvolvement: 'none', generatedAt: at,
        // Under the `light` policy a public text owes a label unless its record says the policy decided it.
        ...(over.unlabelled === false ? {} : { disclosure: { required: false, reason: 'policy', short: { en: '-' } } }),
    } as unknown as AiProvenance;
    await node.storage.createAiProvenance({ id, ownerGhii: ghiiOf(owner), principal: ghiiOf(owner), contentHash: null, generatedAt: at, createdAt: at, record });
    await node.storage.setMemory({
        key: `notes.${id}`, ownerGaii: ghiiOf(owner), value: { id }, visibility: over.visibility ?? 'public', tags: [], ttlHours: null,
        version: 1, createdAt: at, updatedAt: at, aiProvenanceId: id,
    } as MemoryRecord);
}
/** Everything stored for the account, notices included, as text. */
const storedFor = async (owner: string): Promise<string> => JSON.stringify(await node.storage.listMemory(ghiiOf(owner), {}));

beforeEach(async () => { node = await provenanceUnitNode((config, storage) => [aiTransparencyRouter(config, storage)], { aiLabelPublic: 'light' }); }, 60_000);
afterEach(async () => { await node.close(); });

describe('unlabelled AI content', () => {
    it('is content a model had a part in, in the count and in the list', async () => {
        await item('alice', 'sensor-reading', { level: 'machine' });
        await item('alice', 'own-poem', { level: 'original' });
        await item('alice', 'summary', { level: 'synthesized' });
        const report = await buildAiTransparencyReport(node.storage, { labelPolicy: 'light' });
        expect(report.public_by_level).toEqual({ machine: 1, original: 1, synthesized: 1 });
        expect(report.unlabelled).toBe(1);
        const list = await listUnlabelledPublic(node.storage, { labelPolicy: 'light' });
        expect(list.total).toBe(1);
        expect(list.items.map(r => r.id)).toEqual(['summary']);
    });

    it('the sweep does not tell an owner that a program\'s reading was made by a model', async () => {
        await node.owner('alice');
        await item('alice', 'sensor-reading', { level: 'machine' });
        expect(await sweepUndisclosedPublicContent(node.storage, node.config)).toEqual({ scanned: 0, owners: 0, notified: 0 });
    });

    it('of one account does not keep another account from its notice', async () => {
        await node.owner('alice');
        await node.owner('bob');
        for (let i = 0; i < 230; i++) await item('bob', `bob-${i}`, { at: ago(i + 1) });
        await item('alice', 'alice-one', { at: ago(3600) });
        const swept = await sweepUndisclosedPublicContent(node.storage, node.config);
        expect(swept).toEqual({ scanned: 231, owners: 2, notified: 2 });
        expect(await storedFor('alice')).toContain('ai_disclosure_gap');
    });
});

describe('the window of the report and of the list beside it', () => {
    it('is the same for any since_days, and no number answers a server error', async () => {
        const op = await node.owner('alice');
        await item('alice', 'fresh', { at: ago(600) });
        await item('alice', 'old', { at: ago(20 * 86_400) });
        for (const [days, expected] of [['0', 1], ['-5', 1], ['99999999999', 2], ['30', 2]] as const) {
            const r = await node.call(`/v1/ai-transparency/mine?since_days=${days}`, { token: op });
            expect(r.status, `since_days=${days}`).toBe(200);
            const d = r.body.data;
            expect([days, d.unlabelled, d.unlabelled_detail.total, d.unlabelled_detail.shown]).toEqual([days, expected, expected, expected]);
        }
        // No window named: every record, as before.
        expect((await listUnlabelledPublic(node.storage, { labelPolicy: 'light' })).total).toBe(2);
    });
});

describe('the apps with a disclosure gap', () => {
    it('are all listed on a node with more than a thousand apps', async () => {
        const app = (i: number, gap: boolean) => node.storage.createApp({
            ownerGaii: ghiiOf('alice'), ownerName: 'alice', filename: `app-${i}.html`, versionNumber: 1,
            manifest: { name: `app-${i}`, description: 'd', version: '1.0.0', author: 'alice', category: 'tool', tags: [], ...(gap ? { aiPosture: { usesAi: true, generates: ['text'], gap: { code: 'NO_LABEL' } } } : {}) } as never,
            mimeType: 'text/html', size: 1, data: Buffer.from('x'), createdAt: ago(100_000 - i),
        });
        // The oldest app is the one with the gap, so a page of the newest thousand misses it.
        for (let i = 0; i < 1005; i++) await app(i, i === 0);
        const report = await buildAiTransparencyReport(node.storage, { labelPolicy: 'light' });
        expect(report.apps_declaring_generation_with_gap).toEqual([{ owner: 'alice', filename: 'app-0.html', gap: 'NO_LABEL' }]);
    }, 60_000);
});

describe('GET /v1/ai-transparency/mine', () => {
    it('gives the counts on wallet:read, the newest records with memory:read or in person', async () => {
        const person = await node.owner('alice');
        await item('alice', 'private-one', { visibility: 'private' });
        const counts = await node.agent('counter', 'alice', ['wallet:read']);
        const reader = await node.agent('reader', 'alice', ['wallet:read', 'memory:read']);
        const app = await node.app('alice', 'stats.html', ['wallet:read']);

        for (const token of [counts, app]) {
            const r = await node.call('/v1/ai-transparency/mine', { token });
            expect(r.status).toBe(200);
            expect(r.body.data.total).toBe(1);
            expect(r.body.data.recent).toMatchObject({ total: 1, shown: 0, items: [] });
            expect(r.body.data.recent.withheld.reason).toContain('memory:read');
            expect(JSON.stringify(r.body)).not.toContain('private-one');
        }
        // An agent is given the address where its person allows the word with one press.
        const asked = await node.call('/v1/ai-transparency/mine', { token: counts });
        expect(asked.body.data.recent.withheld.allow_url).toContain('memory');

        for (const token of [person, reader]) {
            const r = await node.call('/v1/ai-transparency/mine', { token });
            expect(r.body.data.recent.items.map((x: { id: string }) => x.id)).toEqual(['private-one']);
            expect(r.body.data.recent.withheld).toBeUndefined();
        }
    });

    it('says for each row what the count beside it says, after a private item was made public', async () => {
        const person = await node.owner('alice');
        const row = await node.record('alice', { content: 'Now anyone may read it.', surface: { visibility: 'private', humanAudience: true } });
        expect(row.record.disclosure?.required).toBe(false);
        const at = new Date().toISOString();
        const save = (visibility: string, version: number) => node.storage.setMemory({
            key: 'notes.opened', ownerGaii: ghiiOf('alice'), value: 'Now anyone may read it.', visibility, tags: [], ttlHours: null, version, createdAt: at, updatedAt: at, aiProvenanceId: row.id,
        } as MemoryRecord);
        const read = async () => (await node.call('/v1/ai-transparency/mine', { token: person })).body.data;
        await save('private', 1);
        expect((await read()).recent.items[0]).toMatchObject({ id: row.id, disclosure_required: false });
        await save('public', 2);
        const after = await read();
        expect(after.labelled).toBe(1);
        expect(after.recent.items[0]).toMatchObject({ id: row.id, disclosure_required: true });
    });
});

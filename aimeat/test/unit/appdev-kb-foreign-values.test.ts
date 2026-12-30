/**
 * @file test/unit/appdev-kb-foreign-values.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A learned pitfall is an ordinary memory record, so another client may have written it.
 *   One such record does not stop the lists or the reports of other accounts, a long text is compared
 *   in a short time, another owner's entry is critical only from an operator, and a report that updates
 *   a public entry through `supersedes` is read for this node's names. Every ordinary entry reads as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/appdev-kb-foreign-values.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord } from '../../src/storage/interface.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { pitfallIndex, queryLearnedPitfalls } from '../../src/services/appdev/kb.js';
import { reportLearnedPitfall } from '../../src/services/appdev/kb-report.js';
import { similarityTo, sourcePaths } from '../../src/services/appdev/internal/kb-quality.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { cpuNow } from '../helpers/cpu-time.js';

const NODE = 'test-node';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const CAROL = `carol@${NODE}`;
const P = 'packages/appdev-pitfalls/';
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'http://localhost:40050', aiProvenance: false } as AimeatConfig;
const NOW = '2026-12-01T00:00:00.000Z';
let storage: SqliteStorage;

const reader = () => readerFor({ storage, config }, { sub: 'alice', owner: 'alice', roles: ['owner'] } as never);
const VIEW = { principal: ALICE, readsAll: true };

beforeEach(async () => {
    setThisNodeId(NODE);
    storage = new SqliteStorage(':memory:');
    for (const [name, roles] of [['alice', ['owner']], ['bob', ['owner']], ['carol', ['owner', 'operator']]] as const) {
        await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: [...roles], createdAt: NOW });
    }
});

async function plant(ownerGaii: string, ref: string, over: Record<string, unknown> = {}, visibility: MemoryRecord['visibility'] = 'public'): Promise<void> {
    const [category, slug] = ref.split('/');
    await storage.setMemory({
        key: `${P}${ref}`, ownerGaii, visibility, tags: ['knowledge-entry', 'pitfall'], ttlHours: null, version: 1, createdAt: NOW, updatedAt: NOW,
        value: {
            title: `Entry ${slug}`, symptom: 'what is seen', resolution: 'what to do', model: 'm', category, slug,
            applies_to: ['app'], severity: 'warn', status: 'active', reported_by: ownerGaii, created: NOW, updated: NOW, verified_version: '99.0.0', ...over,
        },
    } as MemoryRecord);
}
const index = async () => (await pitfallIndex(storage, config, reader(), { limit: 100, enforced: true }, VIEW)).pitfalls as Array<Record<string, any>>;
const report = (over: object = {}) => reportLearnedPitfall(
    storage, config, { principal: ALICE, scopes: ['*'], roles: ['owner'] },
    { model: 'm', category: 'data', title: 'Quarterly totals drift', symptom: 'sums differ', resolution: 'round once', ...over }, '5.0.0',
    { reader: reader(), view: VIEW },
);

describe('a shared record with fields of another type', () => {
    const odd = { toString: 1, valueOf: 1 };
    it.each(['title', 'symptom', 'resolution', 'evidence', 'updated', 'created', 'verified_version', 'applies_to', 'severity', 'status', 'category', 'model', 'way_out', 'tags', 'retired_by'])(
        '%s: the lists and a report answer and hold the good entry', async (field) => {
            await plant(BOB, 'data/odd', { [field]: odd });
            await plant(BOB, 'data/good');
            expect((await index()).map(e => e.key)).toEqual(expect.arrayContaining([`${P}data/good`, `${P}data/odd`]));
            const learned = await queryLearnedPitfalls(storage, config, reader(), { includeShared: true, limit: 100, sort: 'severity', areas: ['app', 'data'], q: 'entry' }, VIEW);
            expect(learned.pitfalls.map(e => e.key)).toContain(`${P}data/good`);
            expect((await report()).ok).toBe(true);
        });

    it('an entry of an older client with fields missing is still listed', async () => {
        await storage.setMemory({ key: `${P}data/bare`, ownerGaii: BOB, visibility: 'public', tags: ['pitfall'], ttlHours: null, version: 1, createdAt: NOW, updatedAt: NOW, value: { title: 'Bare' } } as MemoryRecord);
        expect((await index()).find(e => e.key === `${P}data/bare`)).toMatchObject({ title: 'Bare', severity: 'warn', status: 'active' });
    });

    it('an index row carries no way out of another shape, and keeps the ones a report writes', async () => {
        await plant(BOB, 'data/long', { way_out: { kind: 'skill', ref: 'x'.repeat(100_000) } });
        await plant(BOB, 'data/pending', { way_out: { pending: true } });
        await plant(BOB, 'data/fix', { way_out: { kind: 'fix', pending: true } });
        const rows = await index();
        expect(rows.find(e => e.key === `${P}data/long`)!.way_out).toBeUndefined();
        expect(rows.find(e => e.key === `${P}data/pending`)!.way_out).toEqual({ pending: true });
        expect(rows.find(e => e.key === `${P}data/fix`)!.way_out).toEqual({ kind: 'fix', pending: true });
    });
});

describe('critical in another owner\'s entry', () => {
    it('counts from an operator\'s account and is a warning from any other', async () => {
        await plant(BOB, 'data/bobs', { severity: 'critical', severity_raised_by: CAROL });
        await plant(CAROL, 'data/carols', { severity: 'critical', severity_raised_by: CAROL });
        const rows = await index();
        expect(rows.find(e => e.key === `${P}data/bobs`)!.severity).toBe('warn');
        expect(rows.find(e => e.key === `${P}data/carols`)!.severity).toBe('critical');
        const learned = await queryLearnedPitfalls(storage, config, reader(), { includeShared: true }, VIEW);
        expect(learned.pitfalls.find(e => e.key === `${P}data/bobs`)!.severity).toBe('warn');
    });
});

describe('a long text in the comparison', () => {
    it.each(['a', 'a/', 'a.', 'a/a.ts'])('of %j is read in a short time', (unit) => {
        const text = unit.repeat(400_000 / unit.length);
        const started = cpuNow();
        sourcePaths(text);
        similarityTo({ title: 't', symptom: 's', resolution: 'r' })({ title: 't', symptom: text, resolution: text, evidence: text });
        // The old expression took a minute on this length; a loaded machine stays far under this bound.
        expect(cpuNow() - started).toBeLessThan(3_000);
    });

    it('finds the paths the earlier expression found', () => {
        const old = /[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)+\.(?:ts|js|mjs|cjs|css|html|json|md|py|yaml|yml)\b/gi;
        const before = (t: string) => new Set([...t.matchAll(old)].map(m => m[0].toLowerCase().replace(/^(?:aimeat\/)?(?:src\/)?/, '')));
        const parts = ['a', 'src', 'aimeat', '/', '/', '/', '.', '.ts', '.js', '.json', '.tsx', '-', '_', ':12', ' ', 'B', 'ä', '.md'];
        let seed = 7;
        const next = () => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648;
        for (let i = 0; i < 20_000; i++) {
            const text = Array.from({ length: 1 + Math.floor(next() * 14) }, () => parts[Math.floor(next() * parts.length)]).join('');
            expect([...sourcePaths(text)], text).toEqual([...before(text)]);
        }
        expect([...sourcePaths('see aimeat/src/services/app/x.ts:12 and services/app/x.ts')]).toEqual(['services/app/x.ts']);
    });
});

describe('a report that updates a public entry through supersedes', () => {
    it('keeps an entry that names an account of this node with its owner', async () => {
        await plant(ALICE, 'data/mine');
        const r = await report({ supersedes: 'data/mine', symptom: `it fails for bob@${NODE}` });
        expect(r).toMatchObject({ ok: true, key: `${P}data/mine`, visibility: 'owner' });
    });
    it('keeps an entry that names nobody public', async () => {
        await plant(ALICE, 'data/mine');
        expect(await report({ supersedes: 'data/mine' })).toMatchObject({ ok: true, visibility: 'public' });
    });
});

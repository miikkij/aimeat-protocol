/**
 * @file test/unit/appdev-kb-way-out.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The way out of a learned appdev pitfall (services/appdev/kb-report.ts, internal/kb-quality.ts
 *   readWayOut) and the merged index that leaves out what is already said (services/appdev/kb.ts
 *   pitfallIndex, G0): a report without a way out is stored pending and the answer asks for it, a
 *   wrong shape is refused, an entry keeps the way out it had, the flags set one, and the index names
 *   the enforced curated entries and the covered learned ones apart unless asked for them all.
 *
 *   WHY. On 2026-12-29 25 of the 30 learned entries reported after the cleanup of 2026-11-22 were still
 *   active: nothing said what would retire them, and 1 of 8 platform defects had got its wish.
 * @usage cd aimeat && pnpm exec vitest run test/unit/appdev-kb-way-out.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-29 — The G0 test lists every active curated entry no check names, with no floor of twenty
 *     (decision-the-appdev-pitfall-research-list-has-no-floor-of-twenty-cura).
 *   v1.0.0 — 2026-12-29 — Initial (pitfall registry round, E1 and G0).
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../src/services/message/send.js', async (original) => ({
    ...await original<object>(),
    sendDirectMessage: async () => ({ ok: true }),
}));

import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { getAppdevPitfalls } from '../../src/data/appdev-pitfalls.js';
import { readWayOut, WAY_OUT_ASK, WAY_OUT_KINDS } from '../../src/services/appdev/internal/kb-quality.js';
import { pitfallIndex, setPitfallFlags } from '../../src/services/appdev/kb.js';
import type { LearnedPitfallValue } from '../../src/services/appdev/internal/learned-value.js';
import { reportLearnedPitfall, type PitfallReportInput } from '../../src/services/appdev/kb-report.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const NODE = 'test-node';
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'http://localhost:40050', aiProvenance: false } as AimeatConfig;
setThisNodeId(NODE);
const ALICE = `alice@${NODE}`;

async function node(): Promise<SqliteStorage> {
    const storage = new SqliteStorage(':memory:');
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: '2026-01-01T00:00:00.000Z' });
    return storage;
}

const reader = (storage: SqliteStorage) => readerFor({ storage, config }, { sub: 'alice', owner: 'alice', roles: ['owner'] } as never);
const view = { principal: ALICE, readsAll: true };

const report = (over: Partial<PitfallReportInput> = {}): PitfallReportInput => ({
    model: 'model-x', category: 'data', title: 'Zebra quilting halts', symptom: 'The quilting zebra halts midway',
    resolution: 'Feed the zebra first', evidence: 'src/zebra.ts:1', seen_version: '4.3.1', confirm_new: true, ...over,
});

const send = (storage: SqliteStorage, input: PitfallReportInput) => reportLearnedPitfall(
    storage, config, { principal: ALICE, scopes: [], roles: ['owner'] }, input, '4.3.1', { reader: reader(storage), view },
);

const stored = async (storage: SqliteStorage, slug: string) =>
    (await storage.getMemory(ALICE, `packages/appdev-pitfalls/data/${slug}`))?.value as LearnedPitfallValue | undefined;

describe('readWayOut', () => {
    it('takes each of the five kinds with its ref', () => {
        expect(WAY_OUT_KINDS).toEqual(['fix', 'kit', 'check', 'skill', 'keep']);
        expect(readWayOut({ kind: 'fix', ref: 'wish-a-check-for-x' })).toEqual({ ok: true, value: { kind: 'fix', ref: 'wish-a-check-for-x' } });
        expect(readWayOut({ kind: 'check', ref: 'ui/own-trap' })).toEqual({ ok: true, value: { kind: 'check', ref: 'ui/own-trap' } });
        expect(readWayOut({ kind: 'skill', ref: 'node:aimeat-extension-builder#7' })).toEqual({ ok: true, value: { kind: 'skill', ref: 'node:aimeat-extension-builder#7' } });
        expect(readWayOut({ kind: 'keep', ref: 'Nothing at publish can tell team data from personal data.' }).ok).toBe(true);
        expect(readWayOut(undefined)).toEqual({ ok: true });
    });

    it('stores a fix or a kit without its wish id as pending', () => {
        expect(readWayOut({ kind: 'kit' })).toEqual({ ok: true, value: { kind: 'kit', pending: true } });
        expect(readWayOut({ kind: 'fix', ref: '  ' })).toEqual({ ok: true, value: { kind: 'fix', pending: true } });
    });

    it.each([
        ['a string', 'fix'],
        ['an array', [{ kind: 'fix' }]],
        ['an unknown kind', { kind: 'wontfix' }],
        ['a fix whose ref is no wish id', { kind: 'fix', ref: 'https://example.com/issue/1' }],
        ['a check without its finding id', { kind: 'check' }],
        ['a skill without its section', { kind: 'skill', ref: '' }],
        ['a keep without its reason', { kind: 'keep' }],
        ['a keep of a few words', { kind: 'keep', ref: 'cannot' }],
        ['a ref that is too long', { kind: 'skill', ref: 'x'.repeat(301) }],
    ])('refuses %s, naming what it takes', (_name, raw) => {
        const r = readWayOut(raw);
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.message).toMatch(/way_out/);
    });
});

describe('a report and its way out', () => {
    it('stores a new entry without a way out as pending, and the answer asks for one (never refused)', async () => {
        const storage = await node();
        const r = await send(storage, report({ slug: 'no-way-out' }));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.way_out).toEqual({ pending: true });
        expect(r.warnings).toContain(WAY_OUT_ASK);
        expect((await stored(storage, 'no-way-out'))?.way_out).toEqual({ pending: true });
    });

    it('stores a platform defect without a way out as a pending fix', async () => {
        const storage = await node();
        const r = await send(storage, report({ slug: 'a-defect', kind: 'platform-defect' }));
        expect(r.ok && r.way_out).toEqual({ kind: 'fix', pending: true });
        expect(r.ok && r.platform_defect?.wish_text).toContain('Platform defect');
    });

    it('stores the way out it is given and asks for nothing', async () => {
        const storage = await node();
        const r = await send(storage, report({ slug: 'with-way-out', way_out: { kind: 'skill', ref: 'node:aimeat-app-space#gotchas' } }));
        expect(r.ok && r.way_out).toEqual({ kind: 'skill', ref: 'node:aimeat-app-space#gotchas' });
        expect(r.ok && r.warnings.some(w => /way out/i.test(w))).toBe(false);
    });

    it('keeps the way out an entry had when a re-report names none', async () => {
        const storage = await node();
        await send(storage, report({ slug: 'kept', way_out: { kind: 'fix', ref: 'wish-zebra-feeder' } }));
        const again = await send(storage, report({ slug: 'kept', resolution: 'Feed the zebra before it starts' }));
        expect(again.ok && again.updated).toBe(true);
        expect(again.ok && again.way_out).toEqual({ kind: 'fix', ref: 'wish-zebra-feeder' });
        expect(again.ok && again.warnings.includes(WAY_OUT_ASK)).toBe(false);
    });

    it('refuses a wrong shape with 400 and writes nothing', async () => {
        const storage = await node();
        const r = await send(storage, report({ slug: 'bad-shape', way_out: { kind: 'maybe' } }));
        expect(r.ok).toBe(false);
        if (!r.ok) expect([r.status, r.code]).toEqual([400, 'INVALID_INPUT']);
        expect(await stored(storage, 'bad-shape')).toBeUndefined();
    });

    it('asks a retired entry for no way out (edge)', async () => {
        const storage = await node();
        const r = await send(storage, report({ slug: 'retired', status: 'outdated', retired_by: 'aimeat-zebra 1.2.0' }));
        expect(r.ok && r.way_out).toBeUndefined();
        expect(r.ok && r.warnings.includes(WAY_OUT_ASK)).toBe(false);
    });

    it('takes a wish id on a pending entry through the flags', async () => {
        const storage = await node();
        await send(storage, report({ slug: 'pending-then-wish' }));
        const r = await setPitfallFlags(storage, config, reader(storage), view, 'data', 'pending-then-wish', { way_out: { kind: 'fix', ref: 'wish-zebra-feeder' } });
        expect(r.ok && r.entry.way_out).toEqual({ kind: 'fix', ref: 'wish-zebra-feeder' });
        expect((await stored(storage, 'pending-then-wish'))?.way_out).toEqual({ kind: 'fix', ref: 'wish-zebra-feeder' });
    });
});

describe('the merged index names what is said elsewhere apart (G0)', () => {
    const enforced = getAppdevPitfalls().filter(p => p.enforcedBy);

    it('leaves every enforced curated entry out of pitfalls and names it under enforced', async () => {
        const storage = await node();
        const out = await pitfallIndex(storage, config, reader(storage), { scope: 'platform', limit: 100 }, view) as {
            pitfalls: Array<{ id?: string; source: string; enforced_by?: string }>; enforced: Array<{ ref: string; enforced_by: string; open: string }>; held_back: number;
        };
        expect(enforced.length).toBeGreaterThan(20);
        expect(out.pitfalls.some(p => p.enforced_by)).toBe(false);
        expect(out.enforced.map(e => e.ref).sort()).toEqual(enforced.map(p => p.id).sort());
        expect(out.enforced.every(e => /\/v1\/appdev\/pitfalls\//.test(e.open))).toBe(true);
        expect(out.held_back).toBe(enforced.length);
        // decision-the-appdev-pitfall-research-list-has-no-floor-of-twenty-cura (2026-12-29): no floor on the
        // visible count; every active curated entry no check names is listed, however few they are.
        expect(out.pitfalls.filter(p => p.source === 'curated').map(p => p.id).sort())
            .toEqual(getAppdevPitfalls().filter(p => !p.enforcedBy).map(p => p.id).sort());
    });

    it('lists them again with enforced: true', async () => {
        const storage = await node();
        const out = await pitfallIndex(storage, config, reader(storage), { scope: 'platform', limit: 100, enforced: true }, view) as {
            pitfalls: Array<{ id?: string }>; enforced?: unknown;
        };
        const ids = new Set(out.pitfalls.map(p => p.id));
        for (const p of enforced) expect(ids.has(p.id), p.id).toBe(true);
        expect(out.enforced).toBeUndefined();
    });

    it('holds back an own entry a skill covers, names the skill, and lists one it does not', async () => {
        const storage = await node();
        await reportLearnedPitfall(storage, config, { principal: ALICE, scopes: [], roles: ['owner'] }, {
            ...report(), category: 'ext', slug: 'extension-schedule-installer-only', title: 'A reminder schedule for every user',
        }, '4.3.1', { reader: reader(storage), view });
        await send(storage, report({ slug: 'not-covered' }));
        const out = await pitfallIndex(storage, config, reader(storage), { scope: 'own' }, view) as {
            pitfalls: Array<{ key: string }>; covered: Array<{ ref: string; covered_by: string; open: string }>;
        };
        expect(out.pitfalls.map(p => p.key)).toEqual(['packages/appdev-pitfalls/data/not-covered']);
        expect(out.covered).toEqual([expect.objectContaining({ ref: 'ext/extension-schedule-installer-only', covered_by: 'node:aimeat-extension-builder#7' })]);
        expect(out.covered[0].open).toMatch(/^aimeat_memory_read /);
    });
});

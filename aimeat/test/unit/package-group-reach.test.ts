/**
 * @file test/unit/package-group-reach.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Group-wide acts reach every row, and the cheap ceilings come first, on real SQLite
 *   storage (security review portion 29):
 *   - F-8ae9d5a119: a visibility change reaches every version of the group, past the newest 1000.
 *   - F-909a4fedca: a withdrawal acts on an install of the withdrawn version that sits past the first
 *     1000 installs of the group.
 *   - F-1f2fccef5f: the daily upstream check reaches an install past the first 1000 of the node.
 *   - F-1396f820f7: two versions withdrawn at the same moment are both in the withdrawal record.
 *   - F-08c2ce89b0: create and a new version answer the component ceiling before the content checks;
 *     a dry run lists it; a package within the ceilings is checked and written as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-group-reach.test.ts
 * @version-history
 *   2026-12-26 — withdrawnVersions is imported from package-withdrawal-record.ts; no assertion changed.
 *   2026-12-25 — The setup makes alice's account; no assertion changed.
 *   2026-12-21 — Initial (security review portion 29).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage, PackageRecord } from '../../src/storage/interface.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { standingAccount } from '../helpers/standing-account.js';

vi.mock('../../src/services/packages/peer/package-pull.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../src/services/packages/peer/package-pull.js')>()),
    pullPackage: vi.fn(async () => ({ ok: false, status: 502, code: 'PEER_UNREACHABLE', message: 'not in this test' })),
    listRepositoryPackages: vi.fn(async () => ({ ok: false, status: 502, code: 'PEER_UNREACHABLE', message: 'not in this test' })),
}));

const { updatePackageGroup, createPackageGroup, addPackageVersion } = await import('../../src/services/packages/compose/package-create.js');
const { withdrawVersion } = await import('../../src/services/packages/compose/package-withdrawals.js');
const { withdrawnVersions } = await import('../../src/services/packages/compose/internal/package-withdrawal-record.js');
const { refreshInstalledPackages } = await import('../../src/services/packages/peer/package-upstream-refresh.js');

type TestStorage = Storage & { close(): void | Promise<void> };
const config = {
    nodeId: 'test-node', baseUrl: 'http://localhost:40050',
    packageMaxComponents: 2, packageMaxSizeMb: 1, packageMaxPerAuthor: 100,
} as unknown as AimeatConfig;
let storage: TestStorage;

const iso = (ms: number) => new Date(ms).toISOString();

async function version(groupId: string, v: string, at: number, extra: Partial<PackageRecord> = {}): Promise<PackageRecord> {
    const [name, author] = groupId.split('::');
    return storage.createPackage({
        id: randomUUID(), packageGroupId: groupId, name, author, authorGhii: `${author}@test-node`, version: v, changelog: '',
        description: '', category: 'other', tags: [], visibility: 'public', status: 'published', components: [], manifest: '',
        createdAt: iso(at), updatedAt: iso(at), ...extra,
    });
}

async function installs(p: PackageRecord, count: number, at: number): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
        const id = randomUUID();
        await storage.createInstance({
            id, packageGroupId: p.packageGroupId, packageVersion: p.version, packageRecordId: p.id, owner: `dave${i % 7}`,
            ownerGhii: `dave${i % 7}@test-node`, label: p.name, installedComponents: [], status: 'installed', installedAt: iso(at + i), updatedAt: iso(at + i),
        });
        ids.push(id);
    }
    return ids;
}

beforeEach(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as TestStorage; await standingAccount(storage, 'alice'); });
afterEach(async () => { await storage.close(); });

describe('F-8ae9d5a119: a visibility change reaches every version', () => {
    it('1001 versions: the oldest is private after the change too', async () => {
        const base = Date.parse('2026-01-01T00:00:00Z');
        const oldest = await version('notes::alice', 'v0000', base);
        for (let i = 1; i <= 1000; i++) await version('notes::alice', `v${String(i).padStart(4, '0')}`, base + i);
        const out = await updatePackageGroup({ storage, config }, { owner: 'alice' }, { groupId: 'notes::alice', visibility: 'private' });
        expect(out.ok).toBe(true);
        // Failed on the old code: the 1001st newest stayed public.
        expect((await storage.getPackage(oldest.id))?.visibility).toBe('private');
    });
});

describe('F-909a4fedca / F-1396f820f7: a withdrawal', () => {
    it('acts on an install of the withdrawn version past the first 1000 installs of the group', async () => {
        const base = Date.parse('2026-01-01T00:00:00Z');
        const v1 = await version('notes::alice', 'v1', base);
        const v2 = await version('notes::alice', 'v2', base + 1);
        await installs(v1, 1, base);              // the oldest install
        await installs(v2, 1000, base + 10_000);  // a thousand newer ones of another version
        const out = await withdrawVersion({ storage, config }, { owner: 'alice', isOperator: false }, { groupId: 'notes::alice', version: 'v1', reason: 'It loses data on save.' });
        // Failed on the old code: 0, the v1 install sat past the first page.
        expect(out.ok && out.copies_here).toBe(1);
    });

    it('two versions withdrawn at the same moment both stay in the record', async () => {
        const base = Date.parse('2026-01-01T00:00:00Z');
        await version('notes::alice', 'v1', base);
        await version('notes::alice', 'v2', base + 1);
        const [a, b] = await Promise.all([
            withdrawVersion({ storage, config }, { owner: 'alice', isOperator: false }, { groupId: 'notes::alice', version: 'v1', reason: 'It loses data on save.' }),
            withdrawVersion({ storage, config }, { owner: 'alice', isOperator: false }, { groupId: 'notes::alice', version: 'v2', reason: 'It shows the wrong totals.' }),
        ]);
        expect(a.ok && b.ok).toBe(true);
        // Failed on the old code: the second write put back the copy it read, without v1 or v2.
        expect(Object.keys(await withdrawnVersions(storage, 'notes::alice')).sort()).toEqual(['v1', 'v2']);
    });
});

describe('F-1f2fccef5f: the daily upstream check reads every install', () => {
    it('an install from a repository past the first 1000 of the node is checked', async () => {
        const base = Date.parse('2026-01-01T00:00:00Z');
        const copy = await version('shop::erin', 'v1', base, { upstream: { node: 'repo-node', url: 'https://repo.example', groupId: 'shop::carol', version: 'v1', publishedAt: iso(base), authorGhii: 'carol@repo-node', publicKey: '', verifiedAt: null } });
        const [oldest] = await installs(copy, 1, base);
        const local = await version('notes::alice', 'v1', base);
        await installs(local, 1000, base + 10_000);
        const outcomes = await refreshInstalledPackages({ storage, config, peers: new Map() }, {}, { notify: false });
        // Failed on the old code: the copy's install was never read, so it had no outcome.
        expect(outcomes.map(o => o.instance_id)).toContain(oldest);
    });
});

describe('F-08c2ce89b0: the ceilings before the content checks', () => {
    const bad = (id: string) => ({ id, type: 'no-such-type', label: id, content: 'x' });
    const good = (id: string) => ({ id, type: 'memory', label: id, content: '{"a":1}' });

    it('three components with a ceiling of two: 413 before any content check, on create and a new version', async () => {
        const created = await createPackageGroup({ storage, config }, { owner: 'alice' }, { name: 'kit', components: [bad('a'), bad('b'), bad('c')] as never });
        // Failed on the old code: 400 PACKAGE_INVALID, every component checked first.
        expect(!created.ok && [created.status, created.code]).toEqual([413, 'COMPONENT_LIMIT_EXCEEDED']);
        const dry = await createPackageGroup({ storage, config }, { owner: 'alice' }, { name: 'kit', components: [bad('a'), bad('b'), bad('c')] as never, dryRun: true });
        expect(dry.ok && 'problems' in dry && dry.problems.some(p => p.startsWith('COMPONENT_LIMIT_EXCEEDED'))).toBe(true);

        await version('kit::alice', 'v1', Date.parse('2026-01-01T00:00:00Z'));
        const next = await addPackageVersion({ storage, config }, { owner: 'alice' }, { groupId: 'kit::alice', components: [bad('a'), bad('b'), bad('c')] as never });
        expect(!next.ok && [next.status, next.code]).toEqual([413, 'COMPONENT_LIMIT_EXCEEDED']);
    });

    it('use kept: within the ceilings the content checks still refuse a bad part, and a good package is written', async () => {
        const refused = await createPackageGroup({ storage, config }, { owner: 'alice' }, { name: 'kit', components: [bad('a')] as never });
        expect(!refused.ok && refused.code).toBe('PACKAGE_INVALID');
        const written = await createPackageGroup({ storage, config }, { owner: 'alice' }, { name: 'kit', components: [good('a'), good('b')] as never });
        expect(written.ok && written.package.packageGroupId).toBe('kit::alice');
        expect(await storage.getLatestPublished('kit::alice')).not.toBeNull();
    });
});

/**
 * @file test/unit/package-version-order.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The version an author publishes last is the one an install and an update take. The version
 *   is a minute-stamped string and storage takes the highest one as text, so the string of a new version
 *   must sort after every one the package has: also the tenth in one minute, and one published after the
 *   clock went back an hour. On SQLite and, when DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-version-order.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-26 — The author has an account.
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 61b, D6).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';
import { loadConfig } from '../../src/config.js';
import { addPackageVersion, createPackageGroup } from '../../src/services/packages/compose/package-create.js';

requirePostgresWhenAsked('package-version-order');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: 'version-order' };
const NOON = new Date(2026, 9, 25, 12, 30, 5).getTime();

describe.each(names)('%s: the version published last is the latest', which => {
    afterEach(() => { vi.useRealTimers(); });

    async function group() {
        const deps = { storage: storageOf(which), config };
        const caller = { owner: `alice${randomUUID().slice(0, 8)}` };
        // A version is stored only for an author who has an account.
        await deps.storage.createOwner({ name: caller.owner, displayName: caller.owner, publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() });
        const made = await createPackageGroup(deps, caller, { name: 'kit', components: [{ id: 'a', type: 'memory', label: 'a', content: '{"a":0}' }] });
        if (!made.ok) throw new Error(made.message);
        const groupId = made.package.packageGroupId;
        const publish = async (changelog: string) => {
            const out = await addPackageVersion(deps, caller, { groupId, changelog, status: 'published' });
            if (!out.ok) throw new Error(out.message);
            return out.package.version;
        };
        return { groupId, publish, first: made.package.version, latest: async () => (await deps.storage.getLatestPublished(groupId))?.changelog };
    }

    it('twelve versions in one minute', async () => {
        vi.useFakeTimers({ toFake: ['Date'], now: NOON });
        const g = await group();
        const seen = new Set([g.first]);
        for (let i = 1; i <= 12; i++) {
            seen.add(await g.publish(`change ${i}`));
            expect(await g.latest()).toBe(`change ${i}`);
        }
        expect(seen.size).toBe(13);
        const list = await storageOf(which).listPackages({ author: g.groupId.split('::')[1], status: 'published', latestPerGroup: true });
        expect(list.packages.map(p => p.changelog)).toEqual(['change 12']);
    });

    it('a version published after the clock went back an hour, and the next minutes', async () => {
        vi.useFakeTimers({ toFake: ['Date'], now: NOON });
        const g = await group();
        vi.setSystemTime(NOON - 55 * 60_000);
        await g.publish('after the clock change');
        expect(await g.latest()).toBe('after the clock change');
        vi.setSystemTime(NOON - 54 * 60_000);
        await g.publish('a minute later');
        expect(await g.latest()).toBe('a minute later');
        vi.setSystemTime(NOON + 60_000);
        expect(await g.publish('past it')).toBe('v2026-10-25-1231');
        expect(await g.latest()).toBe('past it');
    });
});

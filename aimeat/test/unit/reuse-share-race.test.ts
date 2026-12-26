/**
 * @file test/unit/reuse-share-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A share that meets others' shares between two of its own reads. It read the version of the
 *   collection first and the works of the newest version after that, so a work of a version published in
 *   between had no file in the version it was building on, and the share was refused with NOT_READABLE.
 *   The meeting is made here on purpose: the other shares run at the second read of the pointer.
 * @usage cd aimeat && pnpm exec vitest run test/unit/reuse-share-race.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import { describe, it, expect } from 'vitest';
import { loadConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { readRows } from '../../src/services/datapackage/search.js';
import { WORKS_RESOURCE } from '../../src/services/reuse/internal/find.js';
import { shareWorks } from '../../src/services/reuse/share.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const N = 'reuse-share-race';
const now = '2026-12-24T12:00:00.000Z';

describe('a share between the reads of another', () => {
    // One earlier version is kept, so after three shares the version the reader began with is gone.
    for (const between of [1, 3]) {
        it(`keeps every work when ${between} other share(s) come between its reads`, async () => {
            setThisNodeId(N);
            const storage = new SqliteStorage(':memory:');
            const config = { ...loadConfig().config, nodeId: N, baseUrl: 'http://localhost' };
            await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: now });
            await storage.createGHII({ ghii: `alice@${N}`, username: 'alice', nodeId: N, ownerName: 'alice', displayName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now });
            const alice = callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }, N, storage);
            const deps = { storage, config };
            const add = (d: typeof deps, title: string) => shareWorks(d, alice, { name: 'poems', license: 'CC-BY-4.0', visibility: 'private', works: [{ title, text: `The text of ${title}` }] });
            expect(await add(deps, 'Base')).toMatchObject({ ok: true });

            let reads = 0;
            const others: string[] = [];
            const meeting = new Proxy(storage, {
                get(target, prop) {
                    const own = Reflect.get(target, prop, target) as unknown;
                    if (typeof own !== 'function') return own;
                    if (prop !== 'getStorageFile') return own.bind(target) as unknown;
                    return async (owner: string, key: string) => {
                        if (key.endsWith('/latest.json') && ++reads === 2) {
                            for (let i = 0; i < between; i++) {
                                others.push(`Other ${i}`);
                                expect(await add(deps, `Other ${i}`)).toMatchObject({ ok: true });
                            }
                        }
                        return target.getStorageFile(owner, key);
                    };
                },
            }) as Storage as typeof storage;
            expect(await add({ storage: meeting, config }, 'Mine')).toMatchObject({ ok: true, data: { works: between + 2 } });
            expect(others).toHaveLength(between);

            const read = await readRows(deps, 'pkg:alice/poems', N, WORKS_RESOURCE, { limit: 100 }, alice.auth);
            const titles = read && 'rows' in read ? read.rows.map(r => r.title) : [];
            expect(titles.sort()).toEqual(['Base', 'Mine', ...others].sort());
            storage.close();
        });
    }
});

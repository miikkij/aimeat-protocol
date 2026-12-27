/**
 * @file test/unit/dataproduct-extension-read-exposure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a data product over an extension source hands to somebody who may not read what the
 *   action read.
 *     1. The read trail records a pinned earlier version at that version's own audience. A version
 *        published private stays private after the package opens to members, so it caps the product at
 *        private.
 *     2. A run refused because the action read a private item says so to the owner. The failure kept on
 *        the package's pointer is served to every reader of the package, so it does not name the item.
 *   The sandbox run stands in for part 2; storage, the publish and the reads are real.
 * @usage cd aimeat && pnpm exec vitest run test/unit/dataproduct-extension-read-exposure.test.ts
 * @version-history
 *   2026-12-22 — Initial.
 */
import { describe, it, expect, vi } from 'vitest';

const FILE_KEY = 'reviews/salary-review-2026.txt';
let readPrivate = false;
vi.mock('../../src/services/extension/system-run.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    runExtensionActionAsSystem: async (_deps: unknown, args: { storageOwnerGhii: string }) => ({
        result: { rows: [{ note: 'open' }] }, labelSources: [],
        readAudiences: readPrivate ? [{ kind: 'stored', visibility: 'private', address: `${args.storageOwnerGhii}/${FILE_KEY}` }] : [],
    }),
}));

const { SqliteStorage } = await import('../../src/storage/providers/sqlite/index.js');
const { loadConfig } = await import('../../src/config.js');
const { makeReadTrail } = await import('../../src/services/datapackage/read-trail.js');
const { makeExtensionDataPackage } = await import('../../src/services/datapackage/ext-capability.js');
const { openPackage, publishPackage } = await import('../../src/services/datapackage/store.js');
const { packageFreshness } = await import('../../src/services/datapackage/freshness-read.js');
const { audienceOfStored, narrowest } = await import('../../src/services/dataproduct/internal/source-common.js');
const { runStored } = await import('../../src/services/dataproduct/service.js');
const { callerFromAuth } = await import('../../src/services/caller-context.js');
const { dataProductKey } = await import('../../src/services/dataproduct-record/definition.js');

const config = loadConfig().config;
const OWNER = `alice@${config.nodeId}`;

describe('what an extension source read', () => {
    it.each([
        ['private', 'members', 'private'],
        ['organism:org-a', 'members', 'organism:org-a'],
        ['members', 'organism:org-a', 'organism:org-a'],
        ['private', 'public', 'private'],
    ])('a pinned version published %s, in a package now at %s, caps the product at %s', async (before, now, expected) => {
        const storage = new SqliteStorage(':memory:');
        const at = new Date().toISOString();
        await storage.createOrganism({
            id: 'org-a', name: 'Works', description: 'x', type: 'project', interests: [], creatorGhii: 'alice', createdBy: 'alice', owners: ['alice'],
            admins: [], members: ['alice'], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
            moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: 'organism.org-a', createdAt: at, updatedAt: at,
        } as never);
        await storage.createMembership({ id: 'm-alice', organismId: 'org-a', ghii: 'alice', role: 'creator', status: 'active', joinedAt: at } as never);
        const store = { storage: storage as never, config };
        const by = { gaii: OWNER, kind: 'manual', ref: 'test' } as never;
        const publish = (visibility: string, note: string) => publishPackage(store, OWNER, {
            name: 'figures', changes: note, visibility, resources: [{ name: 'rows', rows: [{ note }], schema: 'infer' }],
        } as never, by);
        const v1 = await publish(before, 'secret');
        if (!v1.ok) throw new Error(v1.message);
        const v2 = await publish(now, 'shared');
        if (!v2.ok) throw new Error(v2.message);

        const reads = makeReadTrail();
        const dp = makeExtensionDataPackage({ config, storage: storage as never, ownerGhii: OWNER, producedBy: by, reads });
        const got = await dp.rows(`pkg:alice/figures@${v1.contentHash}`, 'rows', {});
        expect(got?.rows).toEqual([{ note: 'secret' }]);
        const cap = narrowest(reads.list().map(r => (r.kind === 'stored' ? audienceOfStored(r.visibility) : 'private')));
        expect(cap).toBe(expected);
        storage.close();
    });

    it('a private item that stopped a run is named to the owner and not to a reader of the public package', async () => {
        const storage = new SqliteStorage(':memory:');
        const deps = { storage: storage as never, config };
        const at = new Date().toISOString();
        await storage.setMemory({
            ownerGaii: OWNER, key: dataProductKey('figures'), visibility: 'private', tags: [], version: 1, createdAt: at, updatedAt: at,
            value: {
                spec: 'aimeat.dataproduct/1', name: 'figures', visibility: 'public', combine: { mode: 'tables' }, definedBy: OWNER, createdAt: at, updatedAt: at,
                sources: [{ id: 'A', kind: 'extension', ext: 'lister', action: 'list', rows_at: 'rows' }],
            },
        } as never);
        const caller = callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] } as never, config.nodeId, storage as never);
        readPrivate = false;
        const first = await runStored({ deps, caller } as never, 'figures');
        expect(first.ok, JSON.stringify(first)).toBe(true);
        readPrivate = true;
        const refused = await runStored({ deps, caller } as never, 'figures');
        expect(refused.ok).toBe(false);
        expect(JSON.stringify(refused)).toContain(FILE_KEY);

        const anyone = await openPackage(deps, 'pkg:alice/figures', config.nodeId, null);
        expect(anyone?.latest?.lastError).toBeTruthy();
        expect(anyone?.latest?.lastError?.message).not.toContain(FILE_KEY);
        // A pointer that lost the failure: the freshness answer takes it from the definition, for the same readers.
        const fresh = await packageFreshness(deps, OWNER, 'figures', { pointer: { ...anyone!.latest!, lastError: undefined } });
        expect(fresh?.last_error?.message).toContain('AUDIENCE_WIDER_THAN_SOURCE');
        expect(JSON.stringify(fresh)).not.toContain(FILE_KEY);
        storage.close();
    });
});

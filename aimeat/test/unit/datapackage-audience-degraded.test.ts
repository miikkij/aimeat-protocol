/**
 * @file test/unit/datapackage-audience-degraded.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A start where the audience boot step failed (services/datapackage-record/audience-record.ts,
 *   secaudit m11, F-c1930019d6): the step was claimed and released, so its first-seen record stands
 *   and the step record does not. Against SqliteStorage(':memory:'):
 *     a pointer stored since the first try, with no record behind it, reads as private, and the catalogue
 *     listing does not list it public; an earlier version's tag rewritten to public opens nothing;
 *     kept: a package published since then is read on its record, and a pointer stored before the first
 *     try keeps the audience it had.
 *   Seen red on the source before the change. Its own file, because the step's state is per process.
 * @usage cd aimeat && pnpm exec vitest run test/unit/datapackage-audience-degraded.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (secaudit m11).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { publishPackage, openPackage } from '../../src/services/datapackage/store.js';
import { DATAPACKAGE_AUDIENCE_STEP_KEY, recordedAudiencesOf } from '../../src/services/datapackage-record/audience-record.js';
import { ruleSinceKey } from '../../src/services/once-only-step.js';
import { withAudienceTag } from '../../src/services/datapackage-record/audience.js';
import { descriptorKey, latestKey } from '../../src/services/datapackage-record/contract.js';

const N = 'dp-m11-degraded';
const ALICE = `alice@${N}`;
const H = (c: string) => c.repeat(64);
const bob = { sub: `bob@${N}`, owner: 'bob', roles: ['owner'], scopes: [] };
const alice = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] };
let storage: SqliteStorage;
let deps: { storage: SqliteStorage; config: AimeatConfig };

const descriptor = (name: string, hash: string) => ({
    name, profile: 'tabular-data-package', created: '2026-10-01T00:00:00.000Z', resources: [],
    aimeat: { packageId: `pkg:alice/${name}`, changes: 'v', producer: { kind: 'manual' }, producedBy: { gaii: ALICE, at: '' }, schemaSource: 'declared', contentHash: `sha256:${hash}` },
});
const pointer = (name: string, hash: string, visibility: string) => ({
    packageId: `pkg:alice/${name}`, name, contentHash: `sha256:${hash}`, descriptorUrl: '', updatedAt: '2026-10-01T00:00:00.000Z', visibility,
});
async function put(key: string, visibility: 'public' | 'members' | 'private', data: unknown, createdAt: string, tags: string[] = []): Promise<void> {
    const bytes = Buffer.from(JSON.stringify(data), 'utf8');
    await storage.createStorageFile({ key, ownerGaii: ALICE, visibility, mimeType: 'application/json', size: bytes.length, data: bytes, tags, createdAt });
}

const BEFORE = '2026-10-01T00:00:00.000Z';
const FIRST_TRY = '2026-11-01T00:00:00.000Z';

beforeAll(async () => {
    setThisNodeId(N);
    storage = new SqliteStorage(':memory:');
    deps = { storage, config: { ...loadConfig().config, nodeId: N, baseUrl: 'http://localhost', classificationMode: 'off', aiProvenance: false } as AimeatConfig };
    for (const name of ['alice', 'bob']) await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: BEFORE } as never);
    // The step was tried and failed: its first-seen record stands, and there is no step record.
    await storage.setMemory({ key: ruleSinceKey(DATAPACKAGE_AUDIENCE_STEP_KEY), ownerGaii: `system@${N}`, value: { at: FIRST_TRY },
        visibility: 'private', tags: ['migration'], ttlHours: null, version: 1, createdAt: FIRST_TRY, updatedAt: FIRST_TRY } as never);
    expect(await storage.getMemory(`system@${N}`, DATAPACKAGE_AUDIENCE_STEP_KEY)).toBeNull();
    // An existing package from before the update, public, with an earlier private version.
    await put(latestKey('legacy'), 'public', pointer('legacy', H('1'), 'public'), BEFORE);
    await put(descriptorKey('legacy', `sha256:${H('1')}`), 'public', descriptor('legacy', H('1')), BEFORE);
    await put(descriptorKey('legacy', `sha256:${H('2')}`), 'private', descriptor('legacy', H('2')), BEFORE, withAudienceTag([], 'private'));
});
afterAll(() => { setThisNodeId(null); storage.close(); });

describe('reads after a failed audience boot step (F-c1930019d6)', () => {
    it('a pointer stored since the first try, with no record behind it, opens to its owner only', async () => {
        const now = new Date().toISOString();
        await put(latestKey('forged'), 'private', pointer('forged', H('9'), 'public'), now);
        await put(descriptorKey('forged', `sha256:${H('9')}`), 'private', descriptor('forged', H('9')), now, withAudienceTag([], 'public'));
        expect(await openPackage(deps, 'pkg:alice/forged', N, null)).toBeNull();
        expect(await openPackage(deps, 'pkg:alice/forged', N, bob)).toBeNull();
        expect(await openPackage(deps, 'pkg:alice/forged', N, alice)).not.toBeNull();
        const listed = await recordedAudiencesOf(storage, N, [{ ownerGhii: ALICE, name: 'forged' }]);
        expect(listed?.get(`${ALICE}|forged`)?.visibility).toBe('private');
    });

    it('an earlier version whose tag was rewritten to public opens to nobody but the owner', async () => {
        await storage.updateFileTagsByKey(ALICE, descriptorKey('legacy', `sha256:${H('2')}`), withAudienceTag([], 'public'));
        expect(await openPackage(deps, `pkg:alice/legacy@sha256:${H('2')}`, N, null)).toBeNull();
        expect(await openPackage(deps, `pkg:alice/legacy@sha256:${H('2')}`, N, alice)).not.toBeNull();
    });

    it('kept: a pointer stored before the first try keeps its audience, and a package published since is read on its record', async () => {
        expect(await openPackage(deps, 'pkg:alice/legacy', N, null)).not.toBeNull();
        const out = await publishPackage(deps, ALICE, { name: 'fresh', changes: 'v', visibility: 'public', resources: [{ name: 'rows', rows: [{ a: 1 }], schema: 'infer' }] }, { gaii: ALICE, kind: 'manual' });
        expect(out.ok).toBe(true);
        expect(await openPackage(deps, 'pkg:alice/fresh', N, null)).not.toBeNull();
        expect(await openPackage(deps, 'pkg:alice/fresh', N, bob)).not.toBeNull();
    });
});

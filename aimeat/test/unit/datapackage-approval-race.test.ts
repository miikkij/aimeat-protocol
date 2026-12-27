/**
 * @file test/unit/datapackage-approval-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app's version of a public package made from personal data waits, stored only,
 *   while the package stays on its public version (`target.previous`); the owner's approval moves
 *   `latest` to it, and is refused as outdated when the package got a new version after the request
 *   (services/publish-decisions/internal/apply-datapackage.ts, 2026-12-15). Here the owner publishes a newer
 *   version by hand while the approval runs: after the approval's check and before it writes the
 *   pointer. Expected: the owner's newer version stays `latest`. SqliteStorage(':memory:').
 * @usage cd aimeat && pnpm exec vitest run test/unit/datapackage-approval-race.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial (change-prover).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { publishPackage, openPackage, type ProducedBy } from '../../src/services/datapackage/store.js';
import { recordDatapackageAudiencesOnce } from '../../src/services/datapackage-record/audience-record.js';
import { askAfterPublish } from '../../src/services/datapackage/publish-ask.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { listPublishRequests } from '../../src/services/publish-requests/store.js';
import { decidePublishRequest } from '../../src/services/publish-decisions/decide.js';
import { appDataMapKey, DATA_MAP_SPEC } from '../../src/services/data-map-record/data-map-types.js';
import { appDataMapId } from '../../src/services/app-record/app-ref.js';
import { descriptorKey } from '../../src/services/datapackage-record/contract.js';

const N = 'dp-race-node';
const ALICE = `alice@${N}`;
const APP = 'shop.html';
const APP_REF = `alice/${APP}`;
let storage: SqliteStorage;
let config: AimeatConfig;
let deps: { storage: SqliteStorage; config: AimeatConfig };

const byOwner: ProducedBy = { gaii: ALICE, kind: 'manual' };
const byApp: ProducedBy = { gaii: ALICE, kind: 'app', app: APP_REF };
const appRequester = { principal: `eco:shop#alice@${N}`, kind: 'app' as const, sub: ALICE };
const ownerCaller = () => callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }, N, storage);
const rows = (label: string) => [{ id: 1, label }, { id: 2, label: `${label}-2` }];
const publish = (name: string, visibility: string, producedBy: ProducedBy, confirm = false, label = name) =>
    publishPackage(deps, ALICE, { name, changes: `rows of ${label}`, visibility, resources: [{ name: 'rows', rows: rows(label), schema: 'infer' }],
        ...(confirm ? { confirmPersonalPublic: true } : {}) }, producedBy);

const row = (what: string, extra: Record<string, unknown> = {}) => ({
    what, holds: `the ${what}`, kind: 'register', usedFor: 'shown-as-a-list', where: 'owner-memory-private', owner: 'person',
    readers: 'owner-only', writers: ['the-app-for-the-person'], shape: 'one-per-thing', keptFor: 'until-deleted', lossRisk: 'only-copy',
    personalData: 'no', why: 'test', ...extra,
});

beforeAll(async () => {
    setThisNodeId(N);
    storage = new SqliteStorage(':memory:');
    config = { ...loadConfig().config, nodeId: N, baseUrl: 'http://localhost', classificationMode: 'off', aiProvenance: false } as AimeatConfig;
    deps = { storage, config };
    const at = new Date().toISOString();
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
    await recordDatapackageAudiencesOnce(storage, { nodeId: N });
    const data = Buffer.from('<!doctype html><title>shop</title>', 'utf8');
    await storage.createApp({
        ownerGaii: ALICE, ownerName: 'alice', filename: APP, versionNumber: 1,
        manifest: { name: 'shop', description: 'd', version: '1.0.0', author: 'alice', category: 'tool', tags: [] } as never,
        mimeType: 'text/html', size: data.length, data, createdAt: at,
    } as never);
    const appId = appDataMapId(APP);
    await storage.setMemory({ key: appDataMapKey(appId), ownerGaii: ALICE, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
        value: { spec: DATA_MAP_SPEC, what: 'A shop.', usedFor: 'Testing.', form: 'one-person', arrangement: 'Memory.', machinery: [], leaves: [], elsewhere: [], held: [
            row('customers.*', { personalData: 'yes', domains: ['health'] }),
        ] } } as never);
});
afterAll(() => { setThisNodeId(null); storage.close(); });

describe('the approval of a version stored beside a public one', () => {
    it('does not move latest back over a version the owner published while the approval ran', async () => {
        const v1 = await publish('race', 'public', byOwner, false, 'v1');
        if (!v1.ok) throw new Error(v1.message);
        const v2 = await publish('race', 'public', byApp, true, 'v2 by the app');
        if (!v2.ok) throw new Error(v2.message);
        expect(v2.personalAsk?.storedOnly).toBe(true);
        await askAfterPublish(deps, 'alice', ALICE, 'race', v2, { requester: null, from: 'public' }, () => appRequester);
        const [req] = (await listPublishRequests(storage, ALICE)).filter(r => r.target.name === 'race' && r.state === 'awaiting_owner');
        expect(req?.target.previous).toBe(v1.contentHash);

        // The owner publishes v3 by hand at the moment the approval re-tags v2's descriptor: after the
        // approval checked that the package still stands on v1, before it writes the pointer.
        const v2Descriptor = descriptorKey('race', v2.contentHash);
        const original = storage.updateFileTagsByKey.bind(storage);
        let armed = true;
        let v3Hash = '';
        (storage as unknown as { updateFileTagsByKey: typeof original }).updateFileTagsByKey = async (owner, key, tags) => {
            if (armed && key === v2Descriptor) {
                armed = false;
                const v3 = await publish('race', 'public', byOwner, false, 'v3 by the owner');
                if (!v3.ok) throw new Error(v3.message);
                v3Hash = v3.contentHash;
            }
            return original(owner, key, tags);
        };
        const out = await decidePublishRequest(deps, { caller: ownerCaller() }, req!.id, 'approve');
        (storage as unknown as { updateFileTagsByKey: typeof original }).updateFileTagsByKey = original;
        expect(v3Hash).not.toBe('');

        // The owner's own newer version is what a reader gets as latest.
        const latest = (await openPackage(deps, 'pkg:alice/race', N, null))?.descriptor.aimeat.contentHash;
        // Received 'v2' means the approval wrote the pointer back over the owner's v3.
        expect({ latest: latest === v3Hash ? 'v3' : latest === v2.contentHash ? 'v2' : latest, approved: out.ok })
            .toEqual({ latest: 'v3', approved: false });
    });
});

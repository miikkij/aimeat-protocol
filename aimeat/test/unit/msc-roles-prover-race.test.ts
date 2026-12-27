/**
 * @file test/unit/msc-roles-prover-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two writes of the msc-roles record at the same moment (services/app/msc-roles/service.ts).
 *   The grant reads the record and Central's catalogue before its compare-and-set; a second write that
 *   lands inside that read is not seen by the grant's mutate.
 *   1. An unlink that lands inside a grant: the grant still writes its grant, for a service no longer
 *      linked, and a later link of the same service brings the role back into the claim.
 *   2. A re-grant of a lapsed grant that lands inside another grant: the other grant's lapsed set was
 *      read before, so its mutate drops the fresh re-grant by its key.
 * @usage cd aimeat && pnpm exec vitest run test/unit/msc-roles-prover-race.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-20 — Written by the change-prover run on the msc-roles change; red on 817798d5fa, green after the fix.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage, MemoryRecord } from '../../src/storage/interface.js';

let onCatalogue: (() => Promise<void>) | null = null;
vi.mock('../../src/services/app/msc-roles/internal/catalogue.js', () => ({
    readCatalogue: vi.fn(async () => {
        const hook = onCatalogue;
        onCatalogue = null;
        if (hook) await hook();
        return { ok: true, central: 'http://localhost:1', catalogue: { version: 1, roles: { viewer: {}, editor: {} }, permissions: {} } };
    }),
}));
vi.mock('../../src/services/app-audit/audit.js', () => ({ recordAppAudit: vi.fn(async () => undefined) }));
vi.mock('../../src/services/organism-groups/groups.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../src/services/organism-groups/groups.js')>();
    return { ...actual, groupMembersNow: vi.fn(async () => []), storedGroupIds: vi.fn(async () => new Set<string>()) };
});

const { grantMscRole, unlinkMscService, linkMscService } = await import('../../src/services/app/msc-roles/service.js');
const { readMscRoles, MSC_ROLES_NS } = await import('../../src/services/app-record/msc-roles-records.js');
const { mscClaimAccess } = await import('../../src/services/app-msc-roles/claim.js');

const config = { nodeId: 'node-1', baseUrl: 'https://node.example/' } as unknown as AimeatConfig;
const APP_ID = 'app_0193f0c2-7d1e-7a00-8000-000000000002';
const KEY = `roles.${APP_ID}`;
const BEFORE = '2026-12-01T10:00:00.000Z';
const OLD_GRANT = '2026-12-05T10:00:00.000Z';
const CENTRAL = 'http://localhost:1';

let mem: Map<string, MemoryRecord>;
let memberships: Map<string, { status: string; joinedAt: string }>;

const storage = {
    getAppIdentity: async (id: string) => (id === APP_ID ? { appId: APP_ID, ownerGhii: 'alice@node-1', ownerName: 'alice', filename: 'ledger.html', organismId: 'org-1' } : null),
    getAppIdentityByApp: async (ownerGhii: string, filename: string) => (ownerGhii === 'alice@node-1' && filename === 'ledger.html'
        ? { appId: APP_ID, ownerGhii, ownerName: 'alice', filename, organismId: 'org-1' } : null),
    getOrganism: async (id: string) => (id === 'org-1' ? { id, name: 'Acme', creatorGhii: 'alice', owners: ['alice'], admins: [], members: ['bob', 'carol'] } : null),
    getMembership: async (_o: string, name: string) => { const m = memberships.get(name); return m ? { id: name, organismId: 'org-1', ghii: name, role: 'member', ...m } : null; },
    getExtension: async (name: string) => (name === 'ledger' ? { name, installedBy: 'alice', config: { app: 'alice/ledger.html', MSC_HOST: 'localhost:1', MSC_SCHEME: 'http' } } : null),
    getAgent: async () => null,
    getMemory: async (owner: string, key: string) => { const r = mem.get(`${owner}|${key}`); return r ? structuredClone(r) : null; },
    createMemoryIfAbsent: async (r: MemoryRecord) => { const k = `${r.ownerGaii}|${r.key}`; if (mem.has(k)) return false; mem.set(k, structuredClone(r)); return true; },
    setMemoryIfVersion: async (r: MemoryRecord, v: number) => { const k = `${r.ownerGaii}|${r.key}`; if (mem.get(k)?.version !== v) return false; mem.set(k, structuredClone(r)); return true; },
} as unknown as Storage;

const alice = { principal: 'alice@node-1', owner: 'alice', ownerGhii: 'alice@node-1', kind: 'owner', anonymous: false, inPerson: true, isPerson: true, visitor: false, roles: ['owner'], scopes: [], has: () => true } as never;
const deps = { storage, config };

function seed(grants: unknown[]) {
    mem.set(`${MSC_ROLES_NS}|${KEY}`, {
        key: KEY, ownerGaii: MSC_ROLES_NS, version: 1, visibility: 'private', tags: [], ttlHours: null, createdAt: BEFORE, updatedAt: BEFORE,
        value: { spec: 'aimeat.app-msc-roles/v1', appId: APP_ID, updatedAt: BEFORE,
            services: [{ service: 'prices', extension: 'ledger', linkedBy: 'alice@node-1', linkedAt: BEFORE }], grants },
    } as unknown as MemoryRecord);
}

const bobClaim = () => mscClaimAccess(deps, {
    caller: { gaii: 'bob@node-1', owner: 'bob', roles: ['owner'], scopes: [] } as never,
    kind: 'person', sub: 'bob@node-1', app: 'alice/ledger.html', extension: { name: 'ledger', owner: 'alice' }, url: `${CENTRAL}/s/prices/x`,
});

beforeEach(() => {
    mem = new Map();
    onCatalogue = null;
    memberships = new Map([['bob', { status: 'active', joinedAt: BEFORE }], ['carol', { status: 'active', joinedAt: BEFORE }]]);
});

describe('msc-roles: two writes at the same moment', () => {
    it('an unlink inside a grant: the grant does not outlive the unlink, and a later link brings no role back', async () => {
        seed([]);
        let unlinked: unknown;
        onCatalogue = async () => { unlinked = await unlinkMscService(deps, { caller: alice, appId: APP_ID, service: 'prices' }); };
        const granted = await grantMscRole(deps, { caller: alice, appId: APP_ID, service: 'prices', role: 'viewer', person: 'bob' });
        expect(unlinked).toMatchObject({ ok: true, grants_removed: 0 });
        const rec = await readMscRoles(storage, APP_ID);
        // The service is no longer linked, so no grant of it may remain ("unlink (with its grants)").
        expect({ granted, services: rec?.services.map(s => s.service), grants: rec?.grants.map(g => `${g.service}:${g.role}:${g.subject.id}`) })
            .toMatchObject({ services: [], grants: [] });
    });

    it('the leftover grant reaches the claim after the service is linked again', async () => {
        seed([]);
        onCatalogue = async () => { await unlinkMscService(deps, { caller: alice, appId: APP_ID, service: 'prices' }); };
        await grantMscRole(deps, { caller: alice, appId: APP_ID, service: 'prices', role: 'viewer', person: 'bob' });
        const relinked = await linkMscService(deps, { caller: alice, appId: APP_ID, service: 'prices', extension: 'ledger' });
        expect(relinked).toMatchObject({ ok: true });
        // Nobody gave bob a role after the unlink.
        expect(await bobClaim()).toEqual({ org: 'org-1' });
    });

    it('a re-grant of a lapsed grant inside another grant is kept', async () => {
        // bob left and came back after the old grant: it has lapsed.
        memberships.set('bob', { status: 'active', joinedAt: '2026-12-08T10:00:00.000Z' });
        seed([{ service: 'prices', role: 'viewer', subject: { kind: 'person', id: 'bob' }, by: 'alice@node-1', at: OLD_GRANT }]);
        let regrant: unknown;
        onCatalogue = async () => { regrant = await grantMscRole(deps, { caller: alice, appId: APP_ID, service: 'prices', role: 'viewer', person: 'bob' }); };
        await grantMscRole(deps, { caller: alice, appId: APP_ID, service: 'prices', role: 'editor', person: 'carol' });
        expect(regrant).toMatchObject({ ok: true, granted: true });
        const rec = await readMscRoles(storage, APP_ID);
        expect(rec?.grants.map(g => `${g.role}:${g.subject.id}`).sort()).toEqual(['editor:carol', 'viewer:bob']);
        expect(await bobClaim()).toEqual({ org: 'org-1', roles: ['prices:viewer'] });
    });
});

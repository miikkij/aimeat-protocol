/**
 * @file workspace-space-schema-locks.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A contributor who adds a space may lock a schema only on the space that change adds
 *   (services/workspace/operations/change-core.ts applySpaces), driven on SQLite (security audit 2026-12-13).
 *     - F-507363d759: a request that repeats a space's name, once with an existing namespace and once
 *       with a new one, locked the existing space, because the namespaces to lock were matched by name
 *     - F-9282ec28e8: a new space whose namespace lies inside a declared space (`shared.notes.doc-1`
 *       beside `shared.notes`) locked a schema that the longest-prefix rule then applied to records
 *       of the declared space
 *     - F-0603899583: the lock was written before the manifest write, and stayed when that write lost
 *       every attempt
 *   Each case has its use kept: a space added with its schema still gets the lock, and a nested space
 *   added without a schema is still added.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-space-schema-locks.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-13 — Initial (security audit 2026-12-13, F-507363d759, F-9282ec28e8, F-0603899583).
 */
import { describe, it, expect } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { addWorkspaceSpaces, isRefusal } from '../../src/services/workspace/member-changes.js';
import { grantWorkspaceRole } from '../../src/services/place/roles.js';
import type { OrganismRecord, OrganismMembershipRecord, GHIIRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';

const NODE = 'test-node';
const ORG = 'org-locks';
const WS = 'ws-notes';
const config = { nodeId: NODE, organismDecisionLogCap: 0, consentEnabled: true, memoryMaxValueSizeKb: 1024 } as unknown as AimeatConfig;
const now = () => new Date().toISOString();
const root = `organism.${ORG}.w.${WS}`;
const STRICT = { type: 'object', required: ['title'], properties: { title: { type: 'string' } }, additionalProperties: false };

async function put(storage: SqliteStorage, ownerGaii: string, key: string, value: unknown): Promise<void> {
    await storage.setMemory({ key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now() });
}

/** alice created WS with a document space `note` (shared.notes); bob is a plain member with the contributor role, and the rule writes his changes at once. */
async function world(): Promise<SqliteStorage> {
    const storage = new SqliteStorage(':memory:');
    await storage.createOrganism({
        id: ORG, name: 'Locks', description: 'x', type: 'project', interests: [],
        creatorGhii: `dave@${NODE}`, createdBy: `dave@${NODE}`, owners: [`dave@${NODE}`], admins: [`dave@${NODE}`], members: [], agentGaiis: [],
        boardId: 'board-locks', joinPolicy: 'open', maxMembers: 100, visibility: 'public',
        moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false },
        memoryNamespace: `organism.${ORG}`, createdAt: now(), updatedAt: now(),
    } as OrganismRecord);
    for (const [name, role] of [['alice', 'member'], ['bob', 'member'], ['dave', 'creator']] as const) {
        await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: now(), updatedAt: now() } as GHIIRecord);
        await storage.createMembership({ id: `mem-${name}`, organismId: ORG, ghii: name, role, status: 'active', joinedAt: now() } as OrganismMembershipRecord);
    }
    await put(storage, `alice@${NODE}`, `organism.${ORG}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Notes', createdBy: 'alice' }] });
    await put(storage, `alice@${NODE}`, `${root}.meta.manifest`, {
        manifestVersion: '1.0', id: ORG, name: 'Notes', kind: 'project', status: 'active',
        objectTypes: [{ name: 'note', schemaRef: 'schema:note@1', namespace: 'shared.notes', backing: 'memory', writeRole: 'member', mode: 'document' }],
    });
    await put(storage, `alice@${NODE}`, `${root}.meta.rules`, { member_changes: 'direct' });
    await grantWorkspaceRole(storage as never, config, { creatorGhii: `alice@${NODE}`, orgId: ORG, ws: WS, grantee: 'bob', role: 'contributor', source: 'grant', grantedBy: 'alice' });
    // A record bob does not own, in the space a lock would take over.
    await put(storage, `alice@${NODE}`, `${root}.shared.notes.doc-1.latest`, { markdown: '# alice', title: 'Alice' });
    return storage;
}

const bob = { principal: `bob@${NODE}`, owner: 'bob', roles: ['owner'] };
const lockAt = (storage: SqliteStorage, ns: string) => storage.getSchema(`${root}.${ns}`, 'prefix');

describe('a schema sent with an added space locks only that space', () => {
    it('F-507363d759: a repeated space name does not carry an existing namespace into the lock', async () => {
        const storage = await world();
        const r = await addWorkspaceSpaces({ storage: storage as never, config }, bob, {
            orgId: ORG, ws: WS,
            spaces: [{ name: 'X', namespace: 'shared.notes', mode: 'records' }, { name: 'X', namespace: 'shared.fresh', mode: 'records' }],
            schemas: { 'shared.notes': STRICT },
        });
        expect(isRefusal(r) ? r.code : 'applied').toBe('applied');
        expect(await lockAt(storage, 'shared.notes'), 'the existing space got a lock').toBeNull();
    });

    it('F-9282ec28e8: a schema for a namespace inside a declared space is refused, and nothing is locked', async () => {
        const storage = await world();
        const r = await addWorkspaceSpaces({ storage: storage as never, config }, bob, {
            orgId: ORG, ws: WS, spaces: [{ name: 'sub', namespace: 'shared.notes.doc-1', mode: 'records' }], schemas: { 'shared.notes.doc-1': STRICT },
        });
        expect(isRefusal(r) ? r.code : 'applied').toBe('INVALID_SPACE');
        expect(await lockAt(storage, 'shared.notes.doc-1')).toBeNull();
        expect(await storage.findApplicableSchema(`${root}.shared.notes.doc-1.latest`)).toBeNull();
    });

    it('F-9282ec28e8: a schema for a namespace that holds a declared space is refused too', async () => {
        const storage = await world();
        const r = await addWorkspaceSpaces({ storage: storage as never, config }, bob, {
            orgId: ORG, ws: WS, spaces: [{ name: 'all', namespace: 'shared', mode: 'records' }], schemas: { shared: STRICT },
        });
        expect(isRefusal(r) ? r.code : 'applied').toBe('INVALID_SPACE');
        expect(await lockAt(storage, 'shared')).toBeNull();
    });

    it('F-0603899583: a change whose manifest write never lands leaves no lock', async () => {
        const storage = await world();
        const plain = storage.setMemoryIfVersion.bind(storage);
        (storage as unknown as { setMemoryIfVersion: typeof plain }).setMemoryIfVersion = async (rec, v) =>
            rec.key === `${root}.meta.manifest` ? null : plain(rec, v);
        const r = await addWorkspaceSpaces({ storage: storage as never, config }, bob, {
            orgId: ORG, ws: WS, spaces: [{ name: 'tasks', namespace: 'shared.tasks', mode: 'records' }], schemas: { 'shared.tasks': STRICT },
        });
        expect(isRefusal(r) ? r.code : 'applied').toBe('VERSION_CONFLICT');
        expect(await lockAt(storage, 'shared.tasks'), 'a lock for a space the change never added').toBeNull();
    });

    it('use kept: a new space with its own schema is added and locked', async () => {
        const storage = await world();
        const r = await addWorkspaceSpaces({ storage: storage as never, config }, bob, {
            orgId: ORG, ws: WS, spaces: [{ name: 'tasks', namespace: 'shared.tasks', mode: 'records' }], schemas: { 'shared.tasks': STRICT },
        });
        expect(isRefusal(r) ? `${r.code} ${r.message}` : (r as { added: string[] }).added).toEqual(['tasks']);
        expect((await lockAt(storage, 'shared.tasks'))?.schemaJson).toEqual(STRICT);
    });

    it('use kept: a space nested in another is still added when it comes without a schema', async () => {
        const storage = await world();
        const r = await addWorkspaceSpaces({ storage: storage as never, config }, bob, {
            orgId: ORG, ws: WS, spaces: [{ name: 'sub', namespace: 'shared.notes.archive', mode: 'records' }],
        });
        expect(isRefusal(r) ? `${r.code} ${r.message}` : (r as { added: string[] }).added).toEqual(['sub']);
    });
});

/**
 * @file workspace-coherence.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Places in the workspace code that answered the same question two ways, driven on
 *   SQLite (coherence review of 2026-12-13, C1 to C5). Each case states the question, shows the copy
 *   that answered it wrong, and keeps the use the other copy already served.
 *     - C1 whose consents hold a workspace's role grants: the read gate looked under the owner of the
 *       manifest copy that counts, the write gate and the grant routes under the registry creator
 *     - C2 the list of an organism's workspaces: one reader took the first registry copy and left
 *       out an archived organism's registry
 *     - C3 whether a role grant is in force: the write gate asked its end date, the role listing not
 *     - C4 who created a workspace: the update read the entry's `createdBy` without its fallback
 *     - C5 workspace meta records read, merged and written back without a version: two changes at
 *       the same moment lost one of them
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-coherence.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-13 — Initial (coherence review C1 to C5).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { canReadWorkspace } from '../../src/services/place/access.js';
import { listOrganismWorkspaceEntries, updateWorkspaceMeta } from '../../src/services/workspace/meta.js';
import { listWorkspaceMemberRoles, grantWorkspaceRole } from '../../src/services/place/roles.js';
import { setWorkspaceShareOp } from '../../src/services/workspace/share.js';
import { addWorkspaceSpaces, fileDocumentInSection, isRefusal } from '../../src/services/workspace/member-changes.js';
import { markPagesOpened, readOpened } from '../../src/services/workspace/operations/opened.js';
import type { OrganismRecord, OrganismMembershipRecord, GHIIRecord, ConsentRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';

const NODE = 'test-node';
const ORG = 'org-coherence';
const WS = 'ws-notes';
const config = { nodeId: NODE, organismDecisionLogCap: 0, consentEnabled: true, memoryMaxValueSizeKb: 1024 } as unknown as AimeatConfig;
const now = () => new Date().toISOString();
const root = `organism.${ORG}.w.${WS}`;
const regKey = `organism.${ORG}.meta.workspaces`;
const pause = () => new Promise(r => setTimeout(r, 5));

async function put(storage: SqliteStorage, ownerGaii: string, key: string, value: unknown): Promise<void> {
    const prev = await storage.getMemory(ownerGaii, key);
    await storage.setMemory({
        key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null,
        version: (prev?.version ?? 0) + 1, createdAt: prev?.createdAt ?? now(), updatedAt: now(),
    });
}

function membership(name: string, role: OrganismMembershipRecord['role']): OrganismMembershipRecord {
    return { id: `mem-${name}`, organismId: ORG, ghii: name, role, status: 'active', joinedAt: now() };
}

const manifest = () => ({
    manifestVersion: '1.0', id: ORG, name: 'Notes', kind: 'project', status: 'active',
    objectTypes: [{ name: 'note', schemaRef: 'schema:note@1', namespace: 'shared.notes', backing: 'memory', writeRole: 'member', mode: 'document' }],
});

/** alice (a plain member) created WS; bob and erin are plain members, carol an admin, dave the organism's creator. */
async function world(): Promise<SqliteStorage> {
    const storage = new SqliteStorage(':memory:');
    await storage.createOrganism({
        id: ORG, name: 'Coherence', description: 'x', type: 'project', interests: [],
        creatorGhii: `dave@${NODE}`, createdBy: `dave@${NODE}`, owners: [`dave@${NODE}`], admins: [`dave@${NODE}`, `carol@${NODE}`], members: [], agentGaiis: [],
        boardId: 'board-coherence', joinPolicy: 'open', maxMembers: 100, visibility: 'public',
        moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false },
        memoryNamespace: `organism.${ORG}`, createdAt: now(), updatedAt: now(),
    } as OrganismRecord);
    for (const [name, role] of [['alice', 'member'], ['bob', 'member'], ['carol', 'admin'], ['dave', 'creator'], ['erin', 'member']] as const) {
        await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: now(), updatedAt: now() } as GHIIRecord);
        await storage.createMembership(membership(name, role));
    }
    await put(storage, `alice@${NODE}`, regKey, { workspaces: [{ id: WS, name: 'Notes', createdBy: 'alice' }] });
    await put(storage, `alice@${NODE}`, `${root}.meta.manifest`, manifest());
    await put(storage, `alice@${NODE}`, `${root}.meta.sections.note`, { sections: [{ id: 'sec-a', name: 'Drafts', parentId: null, documents: [] }] });
    return storage;
}

function roleGrant(id: string, grantee: string, role: 'viewer' | 'contributor', expires: string | null = null): ConsentRecord {
    return {
        id, ownerGaii: `alice@${NODE}`, dataPattern: `${root}.**`, recipient: `ghii:${grantee}@${NODE}`,
        purpose: role === 'contributor' ? 'workspace-contributor' : 'workspace-viewer', scope: 'local',
        expires, status: 'active', grantedAt: now(), revokedAt: null, metadata: { source: 'grant', grantedBy: 'alice', wsRole: role },
    } as ConsentRecord;
}

const alice = { principal: `alice@${NODE}`, owner: 'alice', roles: ['owner'] };

describe('C1: a viewer grant opens the workspace whichever of the creator\'s copies of the manifest counts', () => {
    let storage: SqliteStorage;
    beforeEach(async () => { storage = await world(); });

    it('bob keeps reading after the creator\'s agent stored the newest manifest copy, and erin without a grant does not read', async () => {
        // The grant as the grant routes file it (grantWorkspaceRole), under the registry creator.
        await grantWorkspaceRole(storage as never, config, { creatorGhii: `alice@${NODE}`, orgId: ORG, ws: WS, grantee: 'bob', role: 'viewer', source: 'grant', grantedBy: 'alice' });
        const organism = (await storage.getOrganism(ORG))!;
        const reads = (name: string) => canReadWorkspace(storage, config, organism, name, name, `${name}@${NODE}`, WS);
        expect(await reads('bob'), 'bob reads on alice\'s own copy').toBe(true);
        await pause();
        await put(storage, `bot#alice@${NODE}`, `${root}.meta.manifest`, { ...manifest(), name: 'Notes, by the agent' });
        expect(await reads('bob'), 'bob reads when the agent\'s copy counts').toBe(true);
        expect(await reads('erin'), 'a member without a grant').toBe(false);
    });
});

describe('C2: the list of an organism\'s workspaces takes the registry copy that counts, archived included', () => {
    let storage: SqliteStorage;
    beforeEach(async () => { storage = await world(); });

    it('names the creator from the copy that counts, not from the copy stored first', async () => {
        const fresh = new SqliteStorage(':memory:');
        for (const [name, role] of [['aaron', 'member'], ['alice', 'member'], ['dave', 'creator']] as const) await fresh.createMembership(membership(name, role));
        // aaron, an admin then and demoted since, stored a copy naming himself; dave, the organism's
        // creator, holds the copy that names alice. aaron's id sorts first and his copy was stored first.
        await put(fresh, `aaron@${NODE}`, regKey, { workspaces: [{ id: WS, name: 'Notes', createdBy: 'aaron' }] });
        await put(fresh, `dave@${NODE}`, regKey, { workspaces: [{ id: WS, name: 'Notes', createdBy: 'alice' }] });
        const entries = await listOrganismWorkspaceEntries(fresh as never, ORG);
        expect(entries.map(e => [e.id, e.createdBy])).toEqual([[WS, 'alice']]);
    });

    it('lists the workspaces of an archived organism, as GET /v1/organisms/:id/workspaces does', async () => {
        expect((await listOrganismWorkspaceEntries(storage as never, ORG)).map(e => e.id)).toEqual([WS]);
        await storage.archiveMemoryByKey(`organism.${ORG}.`, { archivedRoot: `org:${ORG}`, archivedBy: 'dave', archivedAt: now(), match: 'prefix' });
        expect((await listOrganismWorkspaceEntries(storage as never, ORG)).map(e => e.id)).toEqual([WS]);
    });
});

describe('C3: a role grant past its end date is no role, in the listing as in the write gate', () => {
    let storage: SqliteStorage;
    beforeEach(async () => { storage = await world(); });

    it('leaves out an ended contributor grant and keeps one that ends later', async () => {
        await storage.createConsent(roleGrant('grant-bob', 'bob', 'contributor', new Date(Date.now() - 60_000).toISOString()));
        await storage.createConsent(roleGrant('grant-erin', 'erin', 'contributor', new Date(Date.now() + 86_400_000).toISOString()));
        const roles = await listWorkspaceMemberRoles(storage as never, config, { creatorGhii: `alice@${NODE}`, orgId: ORG, ws: WS });
        expect(roles.has('bob'), 'the ended grant').toBe(false);
        expect(roles.get('erin')?.role, 'the grant in force').toBe('contributor');
    });
});

describe('C4: the creator a registry entry implies updates the workspace', () => {
    it('lets the account that registered an entry without createdBy update it, and refuses another member', async () => {
        const storage = await world();
        await put(storage, `alice@${NODE}`, regKey, { workspaces: [{ id: WS, name: 'Notes' }] });
        const res = await updateWorkspaceMeta(storage as never, config, {
            orgId: ORG, ws: WS, callerOwner: 'alice', isAdmin: false,
            caller: { principal: `alice@${NODE}`, roles: ['owner'], scopes: [] }, name: 'Renamed',
        });
        expect(res.updated).toContain('registry');
        expect(res.creator).toBe('alice');
        await expect(updateWorkspaceMeta(storage as never, config, {
            orgId: ORG, ws: WS, callerOwner: 'bob', isAdmin: false,
            caller: { principal: `bob@${NODE}`, roles: ['owner'], scopes: [] }, name: 'Taken',
        })).rejects.toMatchObject({ code: 'NOT_CREATOR' });
    });
});

describe('C5: two changes of one meta record at the same moment both land', () => {
    let storage: SqliteStorage;
    beforeEach(async () => { storage = await world(); });

    it('the share: two pages shared at once are both shared', async () => {
        const one = (doc: string) => setWorkspaceShareOp({ storage: storage as never, config }, { sub: `alice@${NODE}`, owner: 'alice' }, { orgId: ORG, ws: WS, body: { docs: { [doc]: true }, access: 'account' } });
        const [a, b] = await Promise.all([one('note/a'), one('note/b')]);
        expect(a.ok && b.ok).toBe(true);
        const share = (await storage.getMemory(`alice@${NODE}`, `${root}.meta.share`))?.value as { docs?: Record<string, boolean> };
        expect(share.docs).toEqual({ 'note/a': true, 'note/b': true });
    });

    it('the manifest: two spaces added at once are both added', async () => {
        const deps = { storage: storage as never, config };
        const add = (name: string) => addWorkspaceSpaces(deps, alice, { orgId: ORG, ws: WS, spaces: { name, namespace: `shared.${name}`, mode: 'document' } });
        const [a, b] = await Promise.all([add('one'), add('two')]);
        expect(isRefusal(a) || isRefusal(b)).toBe(false);
        const names = ((await storage.getMemory(`alice@${NODE}`, `${root}.meta.manifest`))?.value as { objectTypes: Array<{ name: string }> }).objectTypes.map(o => o.name);
        expect(names.sort()).toEqual(['note', 'one', 'two']);
    });

    it('the section index: two documents filed at once are both filed', async () => {
        const deps = { storage: storage as never, config };
        const file = (docId: string) => fileDocumentInSection(deps, alice, { orgId: ORG, ws: WS, space: 'note', docId, section: 'sec-a' });
        const [a, b] = await Promise.all([file('d1'), file('d2')]);
        expect(isRefusal(a) || isRefusal(b)).toBe(false);
        const sections = ((await storage.getMemory(`alice@${NODE}`, `${root}.meta.sections.note`))?.value as { sections: Array<{ documents: string[] }> }).sections;
        expect(sections[0]!.documents.sort()).toEqual(['d1', 'd2']);
    });

    it('the opened marks: two pages opened at once are both marked', async () => {
        await Promise.all([
            markPagesOpened(storage as never, config, ORG, WS, [{ space: 'note', id: 'a' }]),
            markPagesOpened(storage as never, config, ORG, WS, [{ space: 'note', id: 'b' }]),
        ]);
        expect(Object.keys(await readOpened(storage as never, config, ORG, WS)).sort()).toEqual(['note/a', 'note/b']);
    });
});

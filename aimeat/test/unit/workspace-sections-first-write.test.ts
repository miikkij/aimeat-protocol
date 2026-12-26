/**
 * @file workspace-sections-first-write.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description writeSections promises that two changes of one section index at the same moment both
 *   land (coherence review 2026-12-13, C5). This checks the case where the space has no index yet:
 *   directly, and through two members' suggestions approved at the same moment.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-sections-first-write.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-13 — Initial: written by the change-prover run of review portion 5, red before
 *     writeWorkspaceMetaRecord made a first write on version 0 only while the record was missing.
 */
import { describe, it, expect } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { writeSections } from '../../src/services/workspace/operations/change-core.js';
import { applySectionOps } from '../../src/services/workspace/operations/sections.js';
import { setWorkspaceSections, isRefusal } from '../../src/services/workspace/member-changes.js';
import { decideSuggestion } from '../../src/services/workspace/operations/suggestions.js';
import { grantWorkspaceRole } from '../../src/services/place/roles.js';
import type { OrganismRecord, OrganismMembershipRecord, GHIIRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';

const NODE = 'test-node';
const ORG = 'org-prover';
const WS = 'ws-notes';
const config = { nodeId: NODE, organismDecisionLogCap: 0, consentEnabled: true, memoryMaxValueSizeKb: 1024 } as unknown as AimeatConfig;
const now = () => new Date().toISOString();
const root = `organism.${ORG}.w.${WS}`;
const sectionsKey = `${root}.meta.sections.note`;

async function put(storage: SqliteStorage, ownerGaii: string, key: string, value: unknown): Promise<void> {
    await storage.setMemory({ key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now() });
}

/** alice created WS; bob and erin are plain members; carol is an organism admin, dave its creator. */
async function world(): Promise<SqliteStorage> {
    const storage = new SqliteStorage(':memory:');
    await storage.createOrganism({
        id: ORG, name: 'Prover', description: 'x', type: 'project', interests: [],
        creatorGhii: `dave@${NODE}`, createdBy: `dave@${NODE}`, owners: [`dave@${NODE}`], admins: [`dave@${NODE}`, `carol@${NODE}`], members: [], agentGaiis: [],
        boardId: 'board-prover', joinPolicy: 'open', maxMembers: 100, visibility: 'public',
        moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false },
        memoryNamespace: `organism.${ORG}`, createdAt: now(), updatedAt: now(),
    } as OrganismRecord);
    for (const [name, role] of [['alice', 'member'], ['bob', 'member'], ['carol', 'admin'], ['dave', 'creator'], ['erin', 'member']] as const) {
        await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: now(), updatedAt: now() } as GHIIRecord);
        await storage.createMembership({ id: `mem-${name}`, organismId: ORG, ghii: name, role, status: 'active', joinedAt: now() } as OrganismMembershipRecord);
    }
    await put(storage, `alice@${NODE}`, `organism.${ORG}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Notes', createdBy: 'alice' }] });
    await put(storage, `alice@${NODE}`, `${root}.meta.manifest`, {
        manifestVersion: '1.0', id: ORG, name: 'Notes', kind: 'project', status: 'active',
        objectTypes: [{ name: 'note', schemaRef: 'schema:note@1', namespace: 'shared.notes', backing: 'memory', writeRole: 'member', mode: 'document' }],
    });
    return storage;
}

/**
 * Two writers meet at the write of the index: the first to arrive waits (at most 2 s) until the other
 * one has read the index and writes too. That is what "at the same moment" means for two requests.
 */
function meetAtTheIndexWrite(storage: SqliteStorage): void {
    let waiting: Array<() => void> = [];
    const plainSet = storage.setMemory.bind(storage);
    (storage as unknown as { setMemory: typeof plainSet }).setMemory = async (rec) => {
        if (rec.key === sectionsKey) {
            await new Promise<void>(resolve => {
                waiting.push(resolve);
                if (waiting.length >= 2) { waiting.forEach(r => r()); waiting = []; }
                else setTimeout(resolve, 2000);
            });
        }
        return plainSet(rec);
    };
}

const sectionIds = async (storage: SqliteStorage) =>
    (((await storage.getMemory(`alice@${NODE}`, sectionsKey))?.value as { sections?: Array<{ id: string }> } | undefined)?.sections ?? []).map(s => s.id).sort();

describe('the first section index of a space, written by two changes at the same moment', () => {
    it('writeSections: two sections added at the same moment are both in the index', async () => {
        const storage = await world();
        const deps = { storage: storage as never, config };
        const add = (id: string) => writeSections(deps, {
            orgId: ORG, ws: WS, spaceName: 'note', registrar: `alice@${NODE}`, stamp: { changedBy: `alice@${NODE}`, changedAt: now() },
            next: cur => applySectionOps(cur, [{ op: 'add', id, name: id, parentId: null }]),
        });
        await Promise.all([add('sec-one'), add('sec-two')]);
        expect(await sectionIds(storage)).toEqual(['sec-one', 'sec-two']);
    });

    it('two members\' suggestions approved at the same moment by the creator and an admin both land', async () => {
        const storage = await world();
        const deps = { storage: storage as never, config };
        for (const grantee of ['bob', 'erin']) {
            await grantWorkspaceRole(storage as never, config, { creatorGhii: `alice@${NODE}`, orgId: ORG, ws: WS, grantee, role: 'contributor', source: 'grant', grantedBy: 'alice' });
        }
        const suggest = async (who: string, id: string) => {
            const r = await setWorkspaceSections(deps, { principal: `${who}@${NODE}`, owner: who, roles: ['owner'] },
                { orgId: ORG, ws: WS, space: 'note', sections: [{ id, name: id, parentId: null, documents: [] }] });
            if (isRefusal(r)) throw new Error(`${who}: ${r.code} ${r.message}`);
            expect(r.status).toBe('pending_approval');
            return (r as { suggestion: { id: string } }).suggestion.id;
        };
        const sBob = await suggest('bob', 'sec-bob');
        const sErin = await suggest('erin', 'sec-erin');
        meetAtTheIndexWrite(storage);
        const [a, c] = await Promise.all([
            decideSuggestion(deps, { principal: `alice@${NODE}`, owner: 'alice', roles: ['owner'] }, { orgId: ORG, id: sBob, decision: 'approve' }),
            decideSuggestion(deps, { principal: `carol@${NODE}`, owner: 'carol', roles: ['owner'] }, { orgId: ORG, id: sErin, decision: 'approve' }),
        ]);
        expect(isRefusal(a) ? a.code : 'approved', 'alice approves bob\'s').toBe('approved');
        expect(isRefusal(c) ? c.code : 'approved', 'carol approves erin\'s').toBe('approved');
        expect(await sectionIds(storage), 'both approved sections are in the index').toEqual(['sec-bob', 'sec-erin']);
    });

    it('control: with an index already there, the same two approvals both land', async () => {
        const storage = await world();
        await put(storage, `alice@${NODE}`, sectionsKey, { sections: [{ id: 'sec-a', name: 'Drafts', parentId: null, documents: [] }] });
        const deps = { storage: storage as never, config };
        for (const grantee of ['bob', 'erin']) {
            await grantWorkspaceRole(storage as never, config, { creatorGhii: `alice@${NODE}`, orgId: ORG, ws: WS, grantee, role: 'contributor', source: 'grant', grantedBy: 'alice' });
        }
        const suggest = async (who: string, id: string) => {
            const r = await setWorkspaceSections(deps, { principal: `${who}@${NODE}`, owner: who, roles: ['owner'] },
                { orgId: ORG, ws: WS, space: 'note', sections: [{ id: 'sec-a', name: 'Drafts', parentId: null, documents: [] }, { id, name: id, parentId: null, documents: [] }] });
            if (isRefusal(r)) throw new Error(`${who}: ${r.code} ${r.message}`);
            return (r as { suggestion: { id: string } }).suggestion.id;
        };
        const sBob = await suggest('bob', 'sec-bob');
        const sErin = await suggest('erin', 'sec-erin');
        meetAtTheIndexWrite(storage);
        await Promise.all([
            decideSuggestion(deps, { principal: `alice@${NODE}`, owner: 'alice', roles: ['owner'] }, { orgId: ORG, id: sBob, decision: 'approve' }),
            decideSuggestion(deps, { principal: `carol@${NODE}`, owner: 'carol', roles: ['owner'] }, { orgId: ORG, id: sErin, decision: 'approve' }),
        ]);
        expect(await sectionIds(storage)).toEqual(['sec-a', 'sec-bob', 'sec-erin']);
    });
});

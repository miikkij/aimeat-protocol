/**
 * @file workspace-export-boundaries.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a workspace export (services/workspace/operations/export.ts collectWorkspace) takes out, for
 *   whom, driven on SQLite with a reader that shows and lets out everything, so only the rules under
 *   test decide.
 *     - F-5491f50984 (security audit 2026-12-13): a file a document names was read from the exporter's
 *       whole storage. Over MCP the exporter is the agent's owner, so an agent that wrote
 *       `/v1/storage/<key of an owner's private file>` into a page got that file in the ZIP. Now it
 *       leaves only when it is the workspace's own or the caller may read it (authorizeRead).
 *     - C3 (coherence review 2026-12-13): the workspace's content risk marks (`meta.contentrisk`,
 *       naming every marked item and its writer) were in every member's organism bundle; the product
 *       shows them to the workspace's creator and the organism's managers only.
 *   The uses kept: the owner exporting in person still gets the file their page names; the agent's
 *   export still carries the workspace's own image and a file bound to the workspace; the creator's
 *   bundle still carries the risk marks.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-export-boundaries.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-13 — Initial (security audit 2026-12-13 F-5491f50984; coherence review C3).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { collectWorkspace } from '../../src/services/workspace/operations/export.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage, OrganismRecord, OrganismMembershipRecord } from '../../src/storage/interface.js';
import type { ContentReader } from '../../src/services/classification/reader.js';

const NODE = 'test-node';
const ALICE = `alice@${NODE}`;
const AGENT = `claude#alice@${NODE}`;
const BOB = `bob@${NODE}`;
const ORG = 'org-exp';
const WS = 'ws-src';
const ROOT = `organism.${ORG}.w.${WS}`;
const at = new Date().toISOString();
const config = { nodeId: NODE, classificationMode: 'off', consentEnabled: true, wsRowsMaxPerWorkspace: 50000, wsRowsQuotaMb: 100, wsRowsMaxRowKb: 64 } as unknown as AimeatConfig;
const MANIFEST = { manifestVersion: '1', name: 'Docs', kind: 'project', objectTypes: [{ name: 'note', namespace: 'notes', mode: 'document', backing: 'memory' }] };

const passReader = {
    kind: 'human', identity: ALICE, principal: ALICE, auth: null, warnings: [],
    async show<T>(items: readonly T[]) { return [...items]; },
    async useForAi() { /* not used */ },
    async leave<T>(items: readonly T[]) { return { kept: [...items], left: [] }; },
} as unknown as ContentReader;

describe('what a workspace export takes out, and for whom', () => {
    let storage: InstanceType<typeof SqliteStorage>;
    const put = (owner: string, key: string, value: unknown, visibility = 'private') => storage.setMemory({
        key, ownerGaii: owner, value, visibility: visibility as never, tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
    });
    const file = (key: string, visibility: string, workspaceRef?: string) => storage.createStorageFile({
        key, ownerGaii: ALICE, visibility: visibility as never, mimeType: 'image/png', size: 3, data: Buffer.from('png'), createdAt: at,
        ...(workspaceRef ? { workspaceRef } : {}),
    });

    beforeEach(async () => {
        setThisNodeId(NODE);
        storage = new SqliteStorage(':memory:');
        await storage.createOrganism({
            id: ORG, name: 'Org', description: 'x', type: 'project', interests: [], creatorGhii: 'alice', createdBy: 'alice', owners: ['alice'], admins: ['alice'],
            members: ['alice', 'bob'], agentGaiis: [], boardId: 'b1', joinPolicy: 'open', maxMembers: 10, visibility: 'private',
            moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false },
            memoryNamespace: `organism.${ORG}`, createdAt: at, updatedAt: at,
        } as OrganismRecord);
        await storage.createMembership({ id: 'm1', organismId: ORG, ghii: 'alice', role: 'creator', status: 'active', joinedAt: at } as OrganismMembershipRecord);
        await storage.createMembership({ id: 'm2', organismId: ORG, ghii: 'bob', role: 'member', status: 'active', joinedAt: at } as OrganismMembershipRecord);
        await put(ALICE, `organism.${ORG}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Docs', createdBy: 'alice' }] });
        // Open to the organism's members, so bob reads the workspace and his bundle carries it.
        await put(ALICE, `${ROOT}.meta.manifest`, MANIFEST, `organism:${ORG}`);
        await file(`${ROOT}.img.own`, 'private');                         // the workspace's own image
        await file('photos/bound.png', 'workspace', `${ORG}/${WS}`);       // a file bound to this workspace
        await file('private/diary.png', 'private');                       // alice's private file, nothing to do with the workspace
        await put(ALICE, `${ROOT}.notes.d1.latest`, {
            title: 'Page', markdown: `![own](/v1/storage/${encodeURIComponent(`${ROOT}.img.own`)}) ![b](/v1/storage/photos%2Fbound.png) ![x](/v1/storage/private%2Fdiary.png)`,
        });
        await put(`system@${NODE}`, `${ROOT}.meta.contentrisk`, { v: 1, items: { 'notes/d1': { marks: [{ kind: 'x' }], writer: BOB } } });
    });
    afterEach(() => { storage.close(); });

    const collect = (exporterGaii: string, callerSub: string, isOrgManager?: boolean) =>
        collectWorkspace(storage as unknown as Storage, config, { orgId: ORG, ws: WS, exporterGaii, callerSub, exportedAt: at, reader: passReader, ...(isOrgManager !== undefined ? { isOrgManager } : {}) });
    const imageKeys = (json: { images: Array<{ key: string }> }) => json.images.map(i => i.key).sort();

    it('F-5491f50984: an agent exporting as its owner does not get the owner\'s private file a page names', async () => {
        const { json } = await collect(ALICE, AGENT, true);
        expect(imageKeys(json)).not.toContain('private/diary.png');
    });

    it('use kept: the agent\'s export carries the workspace\'s own image and the file bound to it', async () => {
        const { json } = await collect(ALICE, AGENT, true);
        expect(imageKeys(json)).toEqual(expect.arrayContaining([`${ROOT}.img.own`, 'photos/bound.png']));
    });

    it('use kept: the owner exporting in person gets every file the page names, their own private one too', async () => {
        const { json } = await collect(ALICE, ALICE, true);
        expect(imageKeys(json)).toEqual([`${ROOT}.img.own`, 'photos/bound.png', 'private/diary.png'].sort());
    });

    const carriesRisk = (json: { objects: Array<{ namespace: string; id: string }> }) => json.objects.some(o => o.namespace === 'meta' && o.id === 'contentrisk');

    it('C3: a plain member\'s organism bundle does not carry the content risk marks', async () => {
        // The organism bundle reads as the member's owner GHII and asks nothing per record.
        const { json } = await collect(BOB, BOB);
        expect(carriesRisk(json)).toBe(false);
    });

    it('use kept: the workspace creator\'s bundle carries them', async () => {
        const { json } = await collect(ALICE, ALICE);
        expect(carriesRisk(json)).toBe(true);
    });
});

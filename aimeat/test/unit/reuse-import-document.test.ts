/**
 * @file test/unit/reuse-import-document.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an import writes into a workspace (services/reuse/import.ts): the document of a
 *   material replaces no other page, shows no row its reader may not read in the package, is written
 *   only with the word the workspace's own endpoints ask, and is written also when two imports add the
 *   space at the same moment. Each case failed before the fix; a change-prover run found them.
 * @usage cd aimeat && pnpm exec vitest run test/unit/reuse-import-document.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { OrganismMembershipRecord, OrganismRecord } from '../../src/storage/interface.js';
import { loadConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { memoryTarget, setLabel } from '../../src/services/classification/labels.js';
import { openPackage, publishPackage, readAllRows } from '../../src/services/datapackage/store.js';
import { reuseImport } from '../../src/services/reuse/service.js';
import { readWorkspaceOp, workspaceCallerOf, writeWorkspaceDraftsOp, publishWorkspaceOp } from '../../src/services/workspace/tool-ops.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { hideFromAiOnNode, HIDDEN_LABEL } from './classification-fixtures.js';

const N = 'reuse-import-proof';
const ORG = 'org-letter';
const WS = 'ws-letter';
const now = '2026-12-24T12:00:00.000Z';

describe('what an import writes into a workspace', () => {
    let storage: SqliteStorage;
    const config = { ...loadConfig().config, nodeId: N, baseUrl: 'http://localhost:40050', classificationMode: 'all' as const };
    const root = `organism.${ORG}.w.${WS}`;
    const person = (name: string) => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, N, storage);
    const agent = (scopes: string[]) => callerFromAuth({ sub: `bot#alice@${N}`, owner: 'alice', roles: ['agent'], scopes }, N, storage);
    const ops = (c: ReturnType<typeof person>) => workspaceCallerOf({ principal: c.principal, ownerName: c.owner, roles: [...c.roles], scopes: c.scopes }, config);
    const put = (key: string, value: unknown) => storage.setMemory({ key, ownerGaii: `alice@${N}`, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now });
    const share = async (owner: string, rows: Array<Record<string, unknown>>, visibility = 'public', labelSource?: Parameters<typeof publishPackage>[4]) => {
        const out = await publishPackage({ storage, config }, `${owner}@${N}`, { name: 'prices', title: `Prices of ${owner}`, changes: 'first', visibility, resources: [{ name: 'items', rows, schema: 'infer' }], provenance: { license: 'CC-BY-4.0' } }, { gaii: `${owner}@${N}`, kind: 'manual' }, labelSource);
        expect(out, JSON.stringify(out)).toMatchObject({ ok: true });
    };
    const bring = (c: ReturnType<typeof person>, id: string, over: Record<string, unknown> = {}) =>
        reuseImport({ storage, config }, c, { id, organism_id: ORG, ws: WS, purpose: 'City newsletter', ...over });
    const latest = async () => (await storage.listAllMemory({ limit: 1000 })).items.filter(r => r.key.startsWith(`${root}.shared.`) && r.key.endsWith('.latest'));

    beforeEach(async () => {
        setThisNodeId(N);
        storage = new SqliteStorage(':memory:');
        for (const name of ['alice', 'bob', 'carol']) {
            await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now });
            await storage.createGHII({ ghii: `${name}@${N}`, username: name, nodeId: N, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now });
        }
        await storage.createOrganism({
            id: ORG, name: 'Letter', description: 'x', type: 'project', interests: [], creatorGhii: 'alice', createdBy: 'alice', owners: ['alice'],
            admins: [], members: ['alice'], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
            moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${ORG}`, createdAt: now, updatedAt: now,
        } as OrganismRecord);
        await storage.createMembership({ id: 'm-alice', organismId: ORG, ghii: 'alice', role: 'creator', status: 'active', joinedAt: now } as OrganismMembershipRecord);
        await put(`organism.${ORG}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Letter', createdAt: now, createdBy: 'alice' }] });
        await put(`${root}.meta.manifest`, { manifestVersion: '1', name: 'Letter', kind: 'project', objectTypes: [{ name: 'Notes', namespace: 'shared.notes', mode: 'document' }] });
    });
    afterEach(() => { storage.close(); });

    it('packages of the same name from two makers are two documents', async () => {
        await share('bob', [{ city: 'Turku', price: 1 }]);
        await share('carol', [{ city: 'Oulu', price: 2 }]);
        const [one, two] = [await bring(person('alice'), 'pkg:bob/prices'), await bring(person('alice'), 'pkg:carol/prices')];
        expect([one, two]).toMatchObject([{ ok: true, data: { document: { published: true } } }, { ok: true, data: { document: { published: true } } }]);
        const makers = (await latest()).map(r => (r.value as { material: { package: string } }).material.package).sort();
        expect(makers).toEqual(['pkg:bob/prices', 'pkg:carol/prices']);
        // The same package again goes into its own document.
        expect(await bring(person('alice'), 'pkg:bob/prices')).toMatchObject({ ok: true });
        expect(await latest()).toHaveLength(2);
    });

    it('an import leaves a page a person wrote as it was', async () => {
        await share('bob', [{ city: 'Turku', price: 1 }]);
        const at = { organismId: ORG, ws: WS };
        expect(await writeWorkspaceDraftsOp({ storage, config }, ops(person('alice')), { ...at, space: 'Notes', id: 'prices', value: { title: 'My own notes', markdown: 'Written by hand' }, pipeline: 'test' })).toMatchObject({ ok: true });
        expect(await publishWorkspaceOp({ storage, config }, ops(person('alice')), { ...at, namespace: 'shared.notes', id: 'prices' })).toMatchObject({ ok: true });
        expect(await bring(person('alice'), 'pkg:bob/prices', { space: 'Notes' })).toMatchObject({ ok: true });
        expect((await latest()).map(r => (r.value as { title: string }).title)).toContain('My own notes');
    });

    it('an agent without organism:write adds no space to the workspace', async () => {
        await share('bob', [{ city: 'Turku', price: 1 }]);
        const out = await bring(agent(['memory:read', 'memory:write', 'storage:read', 'storage:write']), 'pkg:bob/prices');
        const manifest = (await storage.getMemory(`alice@${N}`, `${root}.meta.manifest`))?.value as { objectTypes: Array<{ name: string }> };
        expect({ ok: out.ok, spaces: manifest.objectTypes.map(o => o.name) }).toEqual({ ok: false, spaces: ['Notes'] });
    });

    it('rows an AI may not read in the package are not in the document it reads', async () => {
        await hideFromAiOnNode(storage, N);
        const secret = memoryTarget(`alice@${N}`, 'notes.secret');
        await put('notes.secret', { x: 1 });
        await setLabel({ storage, config }, { principal: `alice@${N}`, ownerGhii: `alice@${N}`, ownerName: 'alice', kind: 'human' }, secret, { label: HIDDEN_LABEL });
        await share('alice', [{ city: 'Turku', price: 'SECRETCELL' }], `organism:${ORG}`, { labelSource: [secret] });
        const bot = agent(['memory:read', 'memory:write', 'storage:read', 'storage:write', 'organism:read']);
        // The package itself keeps the AI out of its rows.
        const direct = await openPackage({ storage, config }, 'pkg:alice/prices', N, bot.auth) && await readAllRows({ storage, config }, 'pkg:alice/prices', N, 'items', bot.auth);
        expect(JSON.stringify(direct ?? null)).not.toContain('SECRETCELL');
        const out = await bring(person('alice'), 'pkg:alice/prices');
        expect(out).toMatchObject({ ok: true, data: { document: { published: true } } });
        const read = await readWorkspaceOp({ storage, config }, ops(bot), { organismId: ORG, ws: WS, ids: [out.ok ? out.data.document!.id : ''], reader: readerFor({ storage, config }, bot.auth) } as Parameters<typeof readWorkspaceOp>[2]);
        expect(JSON.stringify(read)).toContain('pkg:alice/prices');
        expect(JSON.stringify(read)).not.toContain('SECRETCELL');
    });

    it('two imports at one moment add one space and keep both documents', async () => {
        await share('bob', [{ city: 'Turku', price: 1 }]);
        await publishPackage({ storage, config }, `carol@${N}`, { name: 'rents', title: 'Rents', changes: 'first', visibility: 'public', resources: [{ name: 'items', rows: [{ a: 1 }], schema: 'infer' }], provenance: { license: 'CC-BY-4.0' } }, { gaii: `carol@${N}`, kind: 'manual' });
        const outs = await Promise.all([bring(person('alice'), 'pkg:bob/prices'), bring(person('alice'), 'pkg:carol/rents', { language: 'fi' })]);
        const manifest = (await storage.getMemory(`alice@${N}`, `${root}.meta.manifest`))?.value as { objectTypes: Array<{ namespace: string }> };
        expect(outs).toMatchObject([{ ok: true, data: { document: { published: true } } }, { ok: true, data: { document: { published: true } } }]);
        expect(manifest.objectTypes.filter(o => o.namespace === 'shared.materials')).toHaveLength(1);
        expect(await latest()).toHaveLength(2);
    });
});

/**
 * @file test/unit/ai-use-reach.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What `ai:use` alone lets a caller read and replace (services/ai/use-reach.ts), on a real
 *   SQLite store: the permission each act asks, who is asked, and the uses that need no other permission.
 *
 *   - An app grant reads a stored file with storage:read, replaces a file with storage:write and a
 *     record with memory:write. An agent is asked for the two replacements only, and only in its
 *     owner's space. The owner in person is asked nothing.
 *   - No permission is asked for: a new key, a file the same app or agent made with an AI call that this
 *     node watched, a record the same app wrote, a record an AI job or an AI schedule wrote.
 *   - A picture meets the account's storage size before the provider is paid, and a file that is public
 *     already is not replaced before its owner answers (services/ai/internal/image-store.ts).
 *   - A provenance statement the writer made itself, or one that names another app, proves nothing.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-use-reach.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 33, F-c06a8d99f2, F-2ab1206f01, F-3b733d9785).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { loadConfig } from '../../src/config.js';
import { assertPictureMayBeStored, picturePlace, storePicture } from '../../src/services/ai/internal/image-store.js';
import { mintProvenance } from '../../src/services/ai-provenance/provenance.js';
import {
    aiFileReplaceRefusal, aiRecordReplaceRefusal, aiUseMissingWord, madeBySameCaller, type AiUseActor,
} from '../../src/services/ai/use-reach.js';

const NODE = 'aimeat-ai-use-reach';
const OWNER = `alice@${NODE}`;
const AGENT = `helper#alice@${NODE}`;
const config = { nodeId: NODE, baseUrl: 'https://node.test' };

const app = (scopes: string[], ref = 'alice/tool.html'): AiUseActor => ({ principal: OWNER, roles: ['app'], scopes, app: ref });
const agent = (scopes: string[]): AiUseActor => ({ principal: AGENT, roles: ['agent'], scopes });
const person: AiUseActor = { principal: OWNER, roles: ['owner'], scopes: [] };

let storage: Storage;

async function file(key: string, aiProvenanceId?: string): Promise<void> {
    const data = Buffer.from('PNG bytes');
    await storage.createStorageFile({
        key, ownerGaii: OWNER, visibility: 'private', mimeType: 'image/png', size: data.length, data,
        createdAt: new Date().toISOString(), ...(aiProvenanceId ? { aiProvenanceId } : {}),
    });
}

const mint = async (stampedBy: 'node' | 'principal', principal: string, pipeline?: string): Promise<string> => (await mintProvenance(storage, {
    stampedBy, ownerGhii: OWNER, principal, level: 'ai-generated', humanInvolvement: 'none', content: `${stampedBy} ${principal} ${pipeline ?? ''}`,
    generator: { model: 'stub/image', ...(pipeline ? { pipeline } : {}) }, nodeId: NODE,
} as never))!.id;

const rec = (over: Partial<MemoryRecord>): Pick<MemoryRecord, 'tags' | 'writtenByApp'> => ({ tags: [], ...over });

beforeAll(() => {
    setThisNodeId(NODE);
    storage = new SqliteStorage(':memory:') as unknown as Storage;
});

describe('the permission each act asks beside ai:use', () => {
    it.each([
        ['an app reading a file', app(['ai:use']), 'read-file', OWNER, 'storage:read'],
        ['an app replacing a file', app(['ai:use', 'storage:read']), 'replace-file', OWNER, 'storage:write'],
        ['an app replacing a record', app(['ai:use']), 'replace-record', OWNER, 'memory:write'],
        ['an agent replacing its owner\'s file', agent(['ai:use']), 'replace-file', OWNER, 'storage:write'],
        ['an agent replacing its owner\'s record', agent(['ai:use', 'memory:write']), 'replace-record', OWNER, 'memory:write-as-owner'],
        // What an agent reads is the viewer rule's decision, and its own space is its own.
        ['an agent reading a file', agent(['ai:use']), 'read-file', OWNER, null],
        ['an agent in its own space', agent(['ai:use']), 'replace-record', AGENT, null],
        ['the owner in person', person, 'replace-record', OWNER, null],
        ['a run with no starter recorded', undefined, 'replace-file', OWNER, null],
        ['an app that holds the permission', app(['ai:use', 'storage:read']), 'read-file', OWNER, null],
        ['an app that holds every permission of the area', app(['ai:use', 'storage:*']), 'replace-file', OWNER, null],
    ] as const)('%s', (_label, actor, act, namespace, word) => {
        expect(aiUseMissingWord(actor as AiUseActor | undefined, act, namespace)).toBe(word);
    });
});

describe('a picture stored at a key', () => {
    it('a file the app did not make is refused with the permission to add, and a new key is not', async () => {
        await file('reports/logo.png');
        const refusal = await aiFileReplaceRefusal({ storage, config }, app(['ai:use']), OWNER, 'reports/logo.png');
        expect(refusal).toMatchObject({ status: 403, code: 'SCOPE_DENIED', details: { required_scopes: ['storage:write'] } });
        expect(refusal!.message).toContain('aimeat-scopes');
        expect(await aiFileReplaceRefusal({ storage, config }, app(['ai:use']), OWNER, 'reports/new.png')).toBeNull();
        expect(await aiFileReplaceRefusal({ storage, config }, app(['ai:use', 'storage:write']), OWNER, 'reports/logo.png')).toBeNull();
        expect(await aiFileReplaceRefusal({ storage, config }, person, OWNER, 'reports/logo.png')).toBeNull();
    });

    it('an agent gets the address where its owner allows it with one press', async () => {
        await file('reports/agent-target.png');
        const refusal = await aiFileReplaceRefusal({ storage, config }, agent(['ai:use']), OWNER, 'reports/agent-target.png');
        expect(refusal).toMatchObject({ status: 403, code: 'SCOPE_DENIED', details: { required_scopes: ['storage:write'] } });
        expect(refusal!.details.allow_url).toContain('https://node.test');
    });

    it('the picture the same app made with an AI call is replaced without a further permission', async () => {
        await file('ai-images/cover.png', await mint('node', OWNER, 'alice/tool.html'));
        expect(await aiFileReplaceRefusal({ storage, config }, app(['ai:use']), OWNER, 'ai-images/cover.png')).toBeNull();
        // Another app of the same person did not make it.
        expect(await aiFileReplaceRefusal({ storage, config }, app(['ai:use'], 'alice/other.html'), OWNER, 'ai-images/cover.png'))
            .toMatchObject({ code: 'SCOPE_DENIED' });
    });

    it('only a record this node stamped says who made a file', async () => {
        const declared = { aiProvenanceId: await mint('principal', OWNER, 'alice/tool.html') };
        const watched = { aiProvenanceId: await mint('node', AGENT) };
        expect(await madeBySameCaller(storage, declared, app(['ai:use']))).toBe(false);
        expect(await madeBySameCaller(storage, watched, agent(['ai:use']))).toBe(true);
        expect(await madeBySameCaller(storage, watched, app(['ai:use']))).toBe(false);
        expect(await madeBySameCaller(storage, {}, agent(['ai:use']))).toBe(false);
        expect(await madeBySameCaller(storage, { aiProvenanceId: 'aiprov_missing' }, agent(['ai:use']))).toBe(false);
    });
});

describe('a picture is stored as an upload of the same bytes is', () => {
    const full = (mb: number) => ({ ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', storageQuotaMb: mb });
    const requester = { principal: AGENT, kind: 'agent' as const, sub: AGENT };

    it('a full account is refused before the provider is paid, and one with room is not', async () => {
        await file('pics/takes-room.png');
        const target = { holder: OWNER, wantsPublic: false, requester: null };
        await expect(assertPictureMayBeStored({ storage, config: full(0) }, target)).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED', status: 413 });
        await expect(assertPictureMayBeStored({ storage, config: full(100) }, target)).resolves.toBeUndefined();
    });

    it('a file that is public already stays as it is while its owner is asked about the new picture', async () => {
        const key = 'site/hero.png';
        await storage.createStorageFile({
            key, ownerGaii: OWNER, visibility: 'public', mimeType: 'image/png', size: 4, data: Buffer.from('HERO'), createdAt: new Date().toISOString(),
        });
        const target = { holder: OWNER, key, wantsPublic: true, requester, gate: { requester } };
        const deps = { storage, config: full(100) };
        const place = await picturePlace(deps, target, key);
        const stored = await storePicture(deps, target, key, place, { data: Buffer.from('NEW PICTURE'), mime: 'image/png' });
        expect(stored.held).toBe(true);
        expect(stored.publishRequest).toBeTruthy();
        expect((await storage.getStorageFile(OWNER, key))!.data!.toString()).toBe('HERO');
    });
});

describe('an answer stored at a memory key', () => {
    const ask = (actor: AiUseActor | undefined, existing: ReturnType<typeof rec> | null, identity: string | null = null) =>
        aiRecordReplaceRefusal(
            { storage: { getAppIdentityByApp: async () => (identity ? { appId: identity } : null) } as never, config },
            actor, OWNER, 'notes.private', existing);

    it('a record no AI job wrote is refused to an app and to an agent, each with its own permission', async () => {
        expect(await ask(app(['ai:use']), rec({}))).toMatchObject({ status: 403, code: 'SCOPE_DENIED', details: { required_scopes: ['memory:write'] } });
        expect(await ask(agent(['ai:use', 'memory:write']), rec({}))).toMatchObject({ details: { required_scopes: ['memory:write-as-owner'] } });
    });

    it('a new key, an earlier AI answer, the permission itself and the owner in person pass', async () => {
        expect(await ask(app(['ai:use']), null)).toBeNull();
        expect(await ask(app(['ai:use']), rec({ tags: ['ai', 'ai-job-result'] }))).toBeNull();
        expect(await ask(app(['ai:use']), rec({ tags: ['scheduler', 'ai-output'] }))).toBeNull();
        expect(await ask(app(['ai:use']), rec({ tags: ['scheduler', 'ai-function-output'] }))).toBeNull();
        expect(await ask(app(['ai:use', 'memory:write']), rec({}))).toBeNull();
        expect(await ask(agent(['ai:use', 'memory:write-as-owner']), rec({}))).toBeNull();
        expect(await ask(person, rec({}))).toBeNull();
        expect(await ask(undefined, rec({}))).toBeNull();
    });

    it('a schedule record that holds no AI answer is not one', async () => {
        expect(await ask(app(['ai:use']), rec({ tags: ['scheduler'] }))).toMatchObject({ code: 'SCOPE_DENIED' });
        expect(await ask(app(['ai:use']), rec({ tags: ['ai-output'] }))).toMatchObject({ code: 'SCOPE_DENIED' });
    });

    it('the record the same app wrote is replaced, another app\'s is not', async () => {
        expect(await ask(app(['ai:use']), rec({ writtenByApp: 'app_1' }), 'app_1')).toBeNull();
        expect(await ask(app(['ai:use']), rec({ writtenByApp: 'app_2' }), 'app_1')).toMatchObject({ code: 'SCOPE_DENIED' });
        expect(await ask(app(['ai:use']), rec({ writtenByApp: 'app_1' }), null)).toMatchObject({ code: 'SCOPE_DENIED' });
    });
});

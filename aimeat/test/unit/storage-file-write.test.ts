/**
 * @file test/unit/storage-file-write.test.ts
 * @description The one write behind POST /v1/storage and aimeat_storage_upload. What is pinned here
 *   is what the two copies disagreed about before they became one: the account-wide quota
 *   (present on the HTTP door, absent on the tool), the anonymous key fence, and the presigned
 *   token meta, which used to drop `group_id` and land a group file bound to no group.
 * @structure Three describes: writeStorageFile(), mintStorageUploadUrl() and removeStorageFile().
 * @usage cd aimeat && pnpm exec vitest run test/unit/storage-file-write.test.ts
 * @version-history
 *   v1.3.2 — 2026-12-26 — The fake storage answers getStorageFileMeta, which a refused group asks.
 *   v1.3.1 — 2026-12-26 — The one group has an owner, because the write asks whether the writer may know it.
 *   v1.3.0 — 2026-12-22 — A write past the account quota is refused, not charged (Jouni, 2026-12-22).
 *   v1.2.0 — 2026-11-04 — The write and the mint refuse visibility 'group' with no group id.
 *   v1.1.1 — 2026-10-29 — The fake storage answers getMemory: the quota now asks whether the owner keeps
 *     files in storage of their own (wish-tiedostot-azure-blob-storageen-tai-aws-s3-een-noden-yhteinen).
 *   v1.1.0 — 2026-09-24 — A7-2: the write and the mint refuse an app's icon and screenshot keys;
 *     removing a file under them still works.
 *   v1.0.0 — 2026-08-11 — Initial, with services/storage-file-write.ts (August 2026 audit step 8).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage, StorageFileRecord } from '../../src/storage/interface.js';

vi.mock('../../src/services/notifications/push.js', () => ({}));

/** The mint needs signing keys it cannot have in a unit test, so the token itself is stubbed and the
 *  meta builder stays real: the meta is the thing under test. */
const generateUploadToken = vi.fn(async () => 'u_stub-handle');
vi.mock('../../src/services/upload/token.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../src/services/upload/token.js')>();
    return { ...actual, generateUploadToken };
});

const { writeStorageFile, mintStorageUploadUrl, removeStorageFile } = await import('../../src/services/stored-files/write.js');

const OWNER = 'bot#alice@test-node';
const ANON = 'shared#anonymous@test-node';

const config = {
    nodeId: 'test-node',
    baseUrl: 'https://node.example',
    storageMaxFileSizeMb: 10,
    storageQuotaMb: 1,
} as unknown as AimeatConfig;

const createStorageFile = vi.fn(async (f: StorageFileRecord) => f);
const listStorageFiles = vi.fn(async () => [] as StorageFileRecord[]);
const getGHIIByOwner = vi.fn(async () => ({ morselBalance: 0 }));
const debitBalance = vi.fn(async () => undefined);
const addTransaction = vi.fn(async () => undefined);

// The quota asks whether the owner keeps files in storage of their own (services/file-store/): none here.
const getMemory = vi.fn(async () => null);
// The one group this node has. Any other id names no group.
const getSharingGroup = vi.fn(async (id: string) => (id === 'grp-1' ? { id, ownerGaii: OWNER, members: [] } : null));

// No file is at the key yet: a refused group asks whether the file there has that group already.
const getStorageFileMeta = vi.fn(async () => null);

const storage = {
    createStorageFile, listStorageFiles, getGHIIByOwner, debitBalance, addTransaction, getMemory, getSharingGroup, getStorageFileMeta,
} as unknown as Storage;

const deps = { storage, config };
const bytes = (n: number) => Buffer.alloc(n, 1);
/** The record the write actually stored. */
const stored = () => createStorageFile.mock.calls[0][0];

beforeEach(() => {
    createStorageFile.mockClear();
    listStorageFiles.mockClear();
    listStorageFiles.mockResolvedValue([]);
    getGHIIByOwner.mockClear();
    getGHIIByOwner.mockResolvedValue({ morselBalance: 0 });
    debitBalance.mockClear();
    addTransaction.mockClear();
    generateUploadToken.mockClear();
});

describe('writeStorageFile', () => {
    it('stores the file inside the quota', async () => {
        const out = await writeStorageFile(deps, OWNER, { key: 'notes/a.txt', data: bytes(64), mimeType: 'text/plain' });
        expect(out.ok).toBe(true);
        expect(stored().key).toBe('notes/a.txt');
        expect(stored().ownerGaii).toBe(OWNER);
        expect(stored().visibility).toBe('private');
    });

    it('fences an anonymous principal out of every key but anonymous/', async () => {
        const out = await writeStorageFile(deps, ANON, { key: 'notes/a.txt', data: bytes(8) });
        expect(out).toMatchObject({ ok: false, status: 403, code: 'FORBIDDEN' });
        expect(createStorageFile).not.toHaveBeenCalled();
    });

    it('lets an anonymous principal write inside its own namespace', async () => {
        const out = await writeStorageFile(deps, ANON, { key: 'anonymous/a.txt', data: bytes(8) });
        expect(out.ok).toBe(true);
    });

    it('refuses a file over the per-file ceiling, and says the presigned door is the answer', async () => {
        const out = await writeStorageFile(deps, OWNER, { key: 'big.bin', data: bytes(11 * 1024 * 1024) });
        expect(out).toMatchObject({ ok: false, status: 413, code: 'QUOTA_EXCEEDED', limit: 'per_file' });
        expect(createStorageFile).not.toHaveBeenCalled();
    });

    it('refuses when the ACCOUNT quota is passed', async () => {
        const out = await writeStorageFile(deps, OWNER, { key: 'big.bin', data: bytes(2 * 1024 * 1024) });
        expect(out).toMatchObject({ ok: false, status: 413, code: 'QUOTA_EXCEEDED', limit: 'account' });
        expect(createStorageFile).not.toHaveBeenCalled();
    });

    // Until 2026-12-22 this write was stored against 100 morsels; morsels have no part in storage (Jouni, 2026-12-22).
    it('refuses past the ACCOUNT quota whatever the balance, and takes nothing from it', async () => {
        getGHIIByOwner.mockResolvedValue({ morselBalance: 500 });
        const out = await writeStorageFile(deps, OWNER, { key: 'big.bin', data: bytes(2 * 1024 * 1024) });
        expect(out).toMatchObject({ ok: false, status: 413, code: 'QUOTA_EXCEEDED', limit: 'account' });
        expect(createStorageFile).not.toHaveBeenCalled();
        expect(debitBalance).not.toHaveBeenCalled();
        expect(addTransaction).not.toHaveBeenCalled();
    });

    it('refuses a workspace-visible file that names no workspace', async () => {
        const out = await writeStorageFile(deps, OWNER, { key: 'a.png', data: bytes(8), visibility: 'workspace' });
        expect(out).toMatchObject({ ok: false, status: 400, code: 'INVALID_INPUT' });
        expect(createStorageFile).not.toHaveBeenCalled();
    });

    it('refuses a group file that names no group, and stores nothing', async () => {
        for (const groupId of [undefined, '', '   ', 7 as unknown as string]) {
            const out = await writeStorageFile(deps, OWNER, { key: 'a.png', data: bytes(8), visibility: 'group', groupId });
            expect(out, `groupId ${String(groupId)}`).toMatchObject({ ok: false, status: 400, code: 'INVALID_INPUT' });
            expect(!out.ok && out.message).toContain('group_id');
        }
        expect(createStorageFile).not.toHaveBeenCalled();
    });

    it('refuses a group id that names no group, and stores nothing', async () => {
        const out = await writeStorageFile(deps, OWNER, { key: 'a.png', data: bytes(8), visibility: 'group', groupId: 'no-such-group' });
        expect(out).toMatchObject({ ok: false, status: 400, code: 'INVALID_INPUT' });
        expect(!out.ok && out.message).toContain('group_id');
        expect(createStorageFile).not.toHaveBeenCalled();
    });

    it('keeps groupId and workspaceRef on the visibility that uses them', async () => {
        await writeStorageFile(deps, OWNER, { key: 'a.png', data: bytes(8), visibility: 'private', groupId: 'grp-1', workspaceRef: 'org-1/ws-1' });
        expect(stored().groupId).toBeUndefined();
        expect(stored().workspaceRef).toBeUndefined();

        createStorageFile.mockClear();
        await writeStorageFile(deps, OWNER, { key: 'b.png', data: bytes(8), visibility: 'group', groupId: 'grp-1' });
        expect(stored().groupId).toBe('grp-1');
    });

    it('refuses an empty key rather than storing a file nobody can address', async () => {
        const out = await writeStorageFile(deps, OWNER, { key: '', data: bytes(8) });
        expect(out).toMatchObject({ ok: false, status: 400, code: 'INVALID_INPUT' });
    });

    // A7-2. The icon and screenshot doors check that the bytes are a picture; this door checked
    // nothing about them, so `text/html` stored here under an app's icon key came back from the
    // icon door as a page on the node's own origin.
    it('refuses the keys that only an app\'s own doors write', async () => {
        for (const key of ['apps/icons/demo.html', 'apps/screenshots/demo.html']) {
            const out = await writeStorageFile(deps, OWNER, { key, data: Buffer.from('<h1>x</h1>'), mimeType: 'text/html' });
            expect(out, key).toMatchObject({ ok: false, status: 403, code: 'FORBIDDEN' });
        }
        expect(createStorageFile).not.toHaveBeenCalled();
    });

    it('leaves the rest of apps/ to the caller', async () => {
        const out = await writeStorageFile(deps, OWNER, { key: 'apps/notes/demo.txt', data: bytes(8), mimeType: 'text/plain' });
        expect(out.ok).toBe(true);
    });
});

describe('mintStorageUploadUrl', () => {
    /** The meta the token was signed with. */
    const meta = () => (generateUploadToken.mock.calls[0][0] as unknown as { meta: Record<string, unknown> }).meta;

    it('carries group_id and workspace_refs into the signed token', async () => {
        const out = await mintStorageUploadUrl(deps, OWNER, {
            key: 'a.png', mimeType: 'image/png', visibility: 'group',
            groupId: 'grp-1', workspaceRef: 'org-1/ws-1',
        });
        expect(out.ok).toBe(true);
        expect(meta()).toMatchObject({
            key: 'a.png', mime_type: 'image/png', visibility: 'group',
            group_id: 'grp-1', workspace_refs: 'org-1/ws-1',
        });
        expect(out.ok && out.uploadUrl).toBe('https://node.example/v1/upload/u_stub-handle');
    });

    it('mints no URL for a group file that names no group', async () => {
        const out = await mintStorageUploadUrl(deps, OWNER, { key: 'a.png', visibility: 'group' });
        expect(out).toMatchObject({ ok: false, status: 400, code: 'INVALID_INPUT' });
        expect(generateUploadToken).not.toHaveBeenCalled();
    });

    it('advertises the operator ceiling, not a constant', async () => {
        const out = await mintStorageUploadUrl(deps, OWNER, { key: 'a.png' });
        expect(out.ok && out.maxBytes).toBe(10 * 1024 * 1024);
    });

    it('runs the same key fence as the inline write, so the URL is not a way around it', async () => {
        const out = await mintStorageUploadUrl(deps, ANON, { key: 'elsewhere/a.png' });
        expect(out).toMatchObject({ ok: false, status: 403, code: 'FORBIDDEN' });
        expect(generateUploadToken).not.toHaveBeenCalled();
    });

    it('refuses an empty key', async () => {
        const out = await mintStorageUploadUrl(deps, OWNER, { key: '' });
        expect(out).toMatchObject({ ok: false, status: 400, code: 'INVALID_INPUT' });
    });

    it('refuses an app\'s icon and screenshot keys, so the URL is not a way around the write', async () => {
        for (const key of ['apps/icons/demo.html', 'apps/screenshots/demo.html']) {
            const out = await mintStorageUploadUrl(deps, OWNER, { key, mimeType: 'image/svg+xml' });
            expect(out, key).toMatchObject({ ok: false, status: 403, code: 'FORBIDDEN' });
        }
        expect(generateUploadToken).not.toHaveBeenCalled();
    });
});

describe('removeStorageFile', () => {
    // Writing is fenced and removing is not: the owner can still clear a file that sits under an
    // app's icon key, which is the only way to take an icon image away, since its door has no DELETE.
    it('still lets the owner remove a file under an app\'s icon key', async () => {
        const key = 'apps/icons/demo.html';
        const file = { key, ownerGaii: OWNER, size: 3, mimeType: 'text/html', visibility: 'public' } as StorageFileRecord;
        const own = {
            getStorageFileMeta: vi.fn(async () => file),
            deleteStorageFile: vi.fn(async () => true),
        } as unknown as Storage;
        const out = await removeStorageFile({ storage: own, config }, OWNER, key);
        expect(out).toMatchObject({ ok: true, key });
    });

    // A delete reads the row, never the bytes: a file kept in an object store whose object has gone
    // (a store moved without its objects) is still removed rather than answering 404 for ever.
    it('removes a file without reading its bytes', async () => {
        const key = 'notes/gone.txt';
        const file = { key, ownerGaii: OWNER, size: 3, mimeType: 'text/plain', visibility: 'private' } as StorageFileRecord;
        const getStorageFile = vi.fn(async () => null);
        const own = {
            getStorageFile,
            getStorageFileMeta: vi.fn(async () => file),
            deleteStorageFile: vi.fn(async () => true),
        } as unknown as Storage;
        const out = await removeStorageFile({ storage: own, config }, OWNER, key);
        expect(out).toMatchObject({ ok: true, key });
        expect(getStorageFile).not.toHaveBeenCalled();
    });
});

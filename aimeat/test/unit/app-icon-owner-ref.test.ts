/**
 * @file test/unit/app-icon-owner-ref.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description icon_upload (src/services/app/icon-store.ts storeAppIcon) takes a storage_key that
 *   names a file of the caller's own account by reference, `<owner@node>/<key>`, through the guard
 *   aimeat_storage_download uses, and an extension's ctx.files.write (src/services/extension/internal/files.ts)
 *   stores a file with visibility 'owner' for the owner's own agents. Together: an owner's extension
 *   makes a picture, and the owner's agent sets it as the owner's app icon. A private file of the
 *   owner is refused with the reason, a file of another account stays a key in the caller's own
 *   namespace, and a key of the caller's own storage works as before.
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (wish-icon-upload-omistajan-agentti-asettaa-ikonin-omistajan-tiedo).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AppRecord } from '../../src/storage/types/apps.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { storeAppIcon } from '../../src/services/app/icon-store.js';
import { makeExtensionFiles } from '../../src/services/extension/internal/files.js';
import { readerForCaller } from '../../src/services/classification/reader.js';
import { appIconKey } from '../../src/services/app/seo.js';

const NODE = 'aimeat-icon-ref-test';
const ALICE = `alice@${NODE}`;
const AGENT = `claude#alice@${NODE}`;
const BOB = `bob@${NODE}`;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 7)]);

let storage: Storage;
let config: AimeatConfig;

const app = { ownerName: 'alice', ownerGaii: ALICE, filename: 'shop.html' } as unknown as AppRecord;

async function put(owner: string, key: string, visibility: 'private' | 'owner' | 'public'): Promise<void> {
    await storage.createStorageFile({ key, ownerGaii: owner, visibility, mimeType: 'image/png', size: PNG.length, data: PNG, tags: [], createdAt: new Date().toISOString() });
}

function asAgent(storageKey: string) {
    const reader = readerForCaller({ storage, config }, { gaii: AGENT, owner: 'alice', roles: ['agent'], scopes: ['app:write', 'storage:read'] });
    return storeAppIcon({ storage, config }, { owner: 'alice', filename: 'shop.html', storageKey, reader });
}

beforeAll(async () => {
    setThisNodeId(NODE);
    const base = new SqliteStorage(':memory:') as unknown as Storage;
    storage = Object.assign(Object.create(base) as Storage, {
        getAppByOwnerName: async (owner: string, filename: string) => (owner === 'alice' && filename === 'shop.html' ? app : null),
    });
    config = { ...loadConfig().config, nodeId: NODE, consentEnabled: true };
    await put(ALICE, 'pics/private.png', 'private');
    await put(BOB, 'pics/public.png', 'public');
    await put(AGENT, 'mine.png', 'private');
});

afterAll(() => { setThisNodeId(null); });

describe('icon_upload names a file of the caller\'s own account', () => {
    it('sets the icon from a picture the owner\'s extension stored with visibility owner', async () => {
        const files = makeExtensionFiles({ config, storage, callerGaii: ALICE, callerOwner: 'alice', extName: 'pics' });
        const saved = await files.write('icons/a-512.png', PNG.toString('base64'), { mime: 'image/png', visibility: 'owner' });
        expect(saved.visibility).toBe('owner');

        const out = await asAgent(`${ALICE}/${saved.key}`);
        expect(out.ok, JSON.stringify(out)).toBe(true);
        if (out.ok) expect(out.data.source).toBe('storage');
        const icon = await storage.getStorageFile(ALICE, appIconKey('shop.html'));
        expect(icon?.visibility).toBe('public');
        expect(Buffer.from(icon!.data).equals(PNG)).toBe(true);
    });

    it('refuses a private file of the owner, and says how the owner opens it to their agents', async () => {
        const out = await asAgent(`${ALICE}/pics/private.png`);
        expect(out.ok).toBe(false);
        if (!out.ok) {
            expect(out.code).toBe('ACCESS_DENIED');
            expect(out.message).toContain("visibility 'owner'");
        }
    });

    it('keeps a reference into another account a key of the caller\'s own namespace', async () => {
        const out = await asAgent(`${BOB}/pics/public.png`);
        expect(out.ok).toBe(false);
        if (!out.ok) expect(out.code).toBe('NOT_FOUND');
    });

    it('still reads a key of the caller\'s own storage', async () => {
        const out = await asAgent('mine.png');
        expect(out.ok, JSON.stringify(out)).toBe(true);
    });

    it('takes the owner\'s own reference to their own file without doubling the namespace', async () => {
        await put(ALICE, 'pics/own.png', 'private');
        const reader = readerForCaller({ storage, config }, { gaii: ALICE, owner: 'alice', roles: ['owner'], scopes: [] });
        const out = await storeAppIcon({ storage, config }, { owner: 'alice', filename: 'shop.html', storageKey: `${ALICE}/pics/own.png`, reader });
        expect(out.ok, JSON.stringify(out)).toBe(true);
    });
});

describe('ctx.files.write visibility', () => {
    it('stores private unless the script asks public or owner', async () => {
        const files = makeExtensionFiles({ config, storage, callerGaii: ALICE, callerOwner: 'alice', extName: 'vis' });
        expect((await files.write('a.png', PNG.toString('base64'))).visibility).toBe('private');
        expect((await files.write('b.png', PNG.toString('base64'), { visibility: 'anyone' })).visibility).toBe('private');
        expect((await files.write('c.png', PNG.toString('base64'), { visibility: 'owner' })).visibility).toBe('owner');
    });
});

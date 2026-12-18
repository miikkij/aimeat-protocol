/**
 * @file test/unit/extension-files-write-scope.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which callers ctx.files.write asks storage:write of (services/extension/invoke.ts), on a
 *   real storage. POST /v1/storage asks storage:write of every principal but the owner in person; the
 *   extension's file write asked it of an agent only (E2E audit M253), so an app grant or an ecosystem
 *   app holding ext:invoke and not storage:write stored files in the owner's storage (F-c93e56827c).
 *
 *   FAIL FIRST, 2026-12-17: the app grant's and the ecosystem app's cases were red on the old code
 *   (the file was stored). The owner's and the app holding storage:write were green before and after.
 *
 *   USE KEPT (the owner's decision of 2026-12-18): an app published, and an ecosystem app approved,
 *   before the once-only step (services/extension/files-write-keep.ts) keeps storing files without the
 *   word; an app published, or an ecosystem app made, after it is asked, and nothing is stored.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-files-write-scope.test.ts
 * @version-history
 *   2026-12-18 — The keep step's apps and ecosystem apps keep writing; new ones are refused (security
 *     review portion 27).
 *   2026-12-17 — Initial (security review portion 26, F-c93e56827c).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, ExtensionRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { invokeExtensionAction, type ExtensionInvokeCaller } from '../../src/services/extension/invoke.js';
import { keepExtensionFilesWriteOnce, FILES_WRITE_KEEP_KEY } from '../../src/services/extension/files-write-keep.js';
import { generateKeyPair } from '../../src/auth/keypair.js';

const NODE = 'test-node';
const GHII = `alice@${NODE}`;
const EXT = 'filer';

function extension(): ExtensionRecord {
  return {
    name: EXT, version: '1.0.0', description: 'files write scope', author: 'alice', status: 'active', requiredApis: [],
    actions: [{ id: 'save', method: 'POST', path: '/save', inputSchema: {}, outputSchema: {},
      scriptContent: "export default async function(ctx, input) { return await ctx.files.write(input.key, 'aGVsbG8=', { mime: 'text/plain' }); }" }],
    config: {}, limits: { memoryMb: 64, timeoutMs: 5000, maxApiCalls: 10 }, federation: { advertise: false, capabilities: [] },
    installedBy: 'alice', installedAt: new Date().toISOString(),
  } as unknown as ExtensionRecord;
}

let storage: Storage;
let config: AimeatConfig;
beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' };
  await storage.createExtension(extension());
});

const save = (caller: ExtensionInvokeCaller, key: string) => invokeExtensionAction({
  config, storage, enforcePaywall: (async () => ({ ok: true })) as never,
  extRef: EXT, actionId: 'save', input: { key }, caller, paywall: { res: {} as never },
});
/** Stored under `holder`: the owner's GHII, or an ecosystem app's own GEAI, where its writes land. */
const stored = async (key: string, holder = GHII) => (await storage.listStorageFiles(holder)).some(f => f.key.endsWith(key));

const app = (scopes: string[]): ExtensionInvokeCaller => ({ gaii: GHII, metered: GHII, owner: 'alice', kind: 'app', roles: ['app'], scopes, appGrantId: 'grant-1' });
const eco = (scopes: string[]): ExtensionInvokeCaller => {
  const id = `eco:drum#alice@${NODE}`;
  return { gaii: id, metered: id, owner: 'alice', kind: 'ecosystem', roles: ['ecosystem'], scopes };
};

describe('ctx.files.write asks storage:write of every principal but the owner in person', () => {
  it('an app grant without storage:write is refused, and nothing is stored', async () => {
    const out = await save(app(['ext:invoke']), 'by-app.txt');
    expect(out).toMatchObject({ kind: 'refused' });
    expect(JSON.stringify(out)).toContain('storage:write');
    expect(await stored('by-app.txt')).toBe(false);
  });

  it('an ecosystem app without storage:write is refused, and nothing is stored', async () => {
    const out = await save(eco(['ext:invoke']), 'by-eco.txt');
    expect(out).toMatchObject({ kind: 'refused' });
    expect(await stored('by-eco.txt')).toBe(false);
    expect(await stored('by-eco.txt', `eco:drum#alice@${NODE}`)).toBe(false);
  });

  it('USE KEPT: the owner in person and an app holding storage:write store the file', async () => {
    const owner: ExtensionInvokeCaller = { gaii: GHII, metered: GHII, owner: 'alice', kind: 'owner', roles: ['owner'], scopes: [] };
    expect((await save(owner, 'by-owner.txt')).kind).toBe('ok');
    expect(await stored('by-owner.txt')).toBe(true);
    expect((await save(app(['ext:invoke', 'storage:write']), 'by-app-ok.txt')).kind).toBe('ok');
    expect(await stored('by-app-ok.txt')).toBe(true);
  });
});

describe('the apps published before the rule keep writing; a new app is asked', () => {
  const past = new Date(Date.now() - 3_600_000).toISOString();
  const later = () => new Date(Date.now() + 60_000).toISOString();
  const publish = (filename: string, createdAt: string) => storage.createApp({
    ownerGaii: GHII, ownerName: 'alice', filename, versionNumber: 1,
    manifest: { name: filename, description: 'd', version: '1.0.0', author: 'alice', category: 'tool', tags: [] } as never,
    mimeType: 'text/html', size: 4, data: Buffer.from('<p/>'), createdAt,
  } as never);
  const grant = (grantId: string, filename: string) => storage.createAppGrant({
    grantId, app: `alice/${filename}`, appName: filename, appOrigin: 'https://x.node.test', owner: 'alice', gaii: GHII,
    scopes: ['ext:invoke'], refreshTokenHash: null, createdAt: past, lastUsedAt: null, revoked: false,
  } as never);
  const ecoApp = (name: string, createdAt: string) => storage.createEcosystemApp({
    app: name, owner: 'alice', geai: `eco:${name}#alice@${NODE}`, publicKey: 'pk', scopes: ['ext:invoke'], status: 'active', morselBalance: 0,
    createdAt, updatedAt: createdAt, lastSeen: createdAt,
  } as never);
  const asApp = (grantId: string): ExtensionInvokeCaller => ({ gaii: GHII, metered: GHII, owner: 'alice', kind: 'app', roles: ['app'], scopes: ['ext:invoke'], appGrantId: grantId });
  const asEco = (name: string): ExtensionInvokeCaller => {
    const id = `eco:${name}#alice@${NODE}`;
    return { gaii: id, metered: id, owner: 'alice', kind: 'ecosystem', roles: ['ecosystem'], scopes: ['ext:invoke'] };
  };

  beforeEach(async () => {
    const k = await generateKeyPair();
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: k.publicKey, roles: ['owner'], createdAt: past } as never);
    await publish('old.html', past);
    await grant('g-old', 'old.html');
    await ecoApp('oldeco', past);
    const ran = await keepExtensionFilesWriteOnce(storage, config, { existedBefore: new Date().toISOString() });
    expect(ran).toEqual({ ran: true, apps: 1, ecosystem: 1 });
    await publish('new.html', later());
    await grant('g-new', 'new.html');
    await ecoApp('neweco', later());
  });

  it('an app published before the step stores the file without storage:write', async () => {
    expect((await save(asApp('g-old'), 'by-old-app.txt')).kind).toBe('ok');
    expect(await stored('by-old-app.txt')).toBe(true);
  });

  it('an ecosystem app approved before the step stores the file without storage:write', async () => {
    expect((await save(asEco('oldeco'), 'by-old-eco.txt')).kind).toBe('ok');
    // An ecosystem app's file lands in its own namespace.
    expect(await stored('by-old-eco.txt', `eco:oldeco#alice@${NODE}`)).toBe(true);
  });

  it('an app published after the step is refused with the word, and nothing is stored', async () => {
    const out = await save(asApp('g-new'), 'by-new-app.txt');
    expect(out).toMatchObject({ kind: 'refused' });
    expect(JSON.stringify(out)).toContain('storage:write');
    expect(await stored('by-new-app.txt')).toBe(false);
  });

  it('an ecosystem app made after the step is refused, and nothing is stored', async () => {
    expect(await save(asEco('neweco'), 'by-new-eco.txt')).toMatchObject({ kind: 'refused' });
    expect(await stored('by-new-eco.txt', `eco:neweco#alice@${NODE}`)).toBe(false);
  });

  it('a new app under the address of a listed one is a new app: every version newer than the step is asked', async () => {
    await storage.deleteApp(GHII, 'old.html');
    await publish('old.html', later());
    expect(await save(asApp('g-old'), 'by-reused.txt')).toMatchObject({ kind: 'refused' });
    expect(await stored('by-reused.txt')).toBe(false);
  });

  it('the step runs once: the record stays as written', async () => {
    const first = (await storage.getMemory(`system@${NODE}`, FILES_WRITE_KEEP_KEY))?.value;
    expect((await keepExtensionFilesWriteOnce(storage, config)).ran).toBe(false);
    expect((await storage.getMemory(`system@${NODE}`, FILES_WRITE_KEEP_KEY))?.value).toEqual(first);
  });
});

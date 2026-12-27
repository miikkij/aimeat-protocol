/**
 * @file test/unit/screenshot-late-store.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an app's picture does when something changes while the page is rendered (security
 *   review portion 63): nothing is stored for an account erased meanwhile (F-c45a895e58) or for an app
 *   deleted meanwhile, and the interval pass keeps the picture the owner uploaded meanwhile
 *   (F-2520901d92). A capture somebody asked for replaces the picture as before, and the pass stores one
 *   for an app that has none.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/screenshot-late-store.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { captureAppScreenshot, runScreenshotCapturePass, type HeadlessBrowser } from '../../src/services/headless/screenshot-capture.js';

const NODE = 'late-picture-test';
const GHII = `alice@${NODE}`;
const KEY = 'apps/screenshots/board.html';
const NOW = '2026-12-26T00:00:00.000Z';
const config = {
  baseUrl: 'http://127.0.0.1:1', port: 1, nodeId: NODE, screenshotOnDemandPerHour: 1000, screenshotSettleMs: 0,
} as unknown as AimeatConfig;

let storage: Storage;
/** What happens while the page is open, before its picture is taken. */
let during: () => Promise<unknown>;

const launch = async (): Promise<HeadlessBrowser> => {
  const page = {
    route: async () => undefined, unroute: async () => undefined, goto: async () => undefined, waitForTimeout: async () => undefined,
    screenshot: async () => { await during(); return Buffer.from('rendered'); }, close: async () => undefined,
  };
  return { newContext: async () => ({ newPage: async () => page, route: async () => undefined, close: async () => undefined }), close: async () => undefined };
};

const picture = async () => {
  const f = await storage.getStorageFile(GHII, KEY);
  return f?.data ? Buffer.from(f.data).toString() : null;
};
const upload = (text: string) => storage.createStorageFile({
  key: KEY, ownerGaii: GHII, visibility: 'public', mimeType: 'image/png', size: text.length, data: Buffer.from(text), createdAt: NOW,
});
const onDemand = () => captureAppScreenshot(config, storage, { ownerName: 'alice', filename: 'board.html' }, { launch });
const pass = () => runScreenshotCapturePass(config, storage, { launch });

async function account(createdAt = NOW): Promise<void> {
  await storage.createOwner({ name: 'alice', publicKey: 'dGVzdA==', roles: ['owner'], createdAt });
  await storage.createGHII({
    username: 'alice', nodeId: NODE, ghii: GHII, displayName: 'alice', verificationLevel: 1, ownerName: 'alice', totpEnabled: false, createdAt, updatedAt: createdAt,
  });
}

beforeEach(async () => {
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  during = async () => undefined;
  await account();
  const data = Buffer.from('<h1>Board</h1>');
  await storage.createApp({
    ownerName: 'alice', ownerGaii: GHII, filename: 'board.html', versionNumber: 1, data, size: data.length, mimeType: 'text/html',
    manifest: { name: 'Board', description: 'A board', version: '1.0.0', category: 'other', tags: [] }, createdAt: NOW, updatedAt: NOW,
  } as never);
});

describe('a picture rendered for an app', () => {
  it('is stored by a capture somebody asked for, over the picture that was there', async () => {
    await upload('uploaded');
    expect(await onDemand()).toMatchObject({ ok: true });
    expect(await picture()).toBe('rendered');
  });

  it('is stored by the interval pass for an app that has none', async () => {
    expect(await pass()).toBe(1);
    expect(await picture()).toBe('rendered');
  });

  it('is not stored when the account was erased meanwhile', async () => {
    during = async () => { await storage.deleteOwner('alice'); };
    expect(await onDemand()).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' });
    expect(await picture()).toBeNull();
  });

  it('is not stored in the account of a new holder of the name', async () => {
    during = async () => { await storage.deleteOwner('alice'); await account('2026-12-26T01:00:00.000Z'); };
    expect(await onDemand()).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' });
    expect(await picture()).toBeNull();
  });

  it('is not stored when the app was deleted meanwhile', async () => {
    during = () => storage.deleteApp(GHII, 'board.html');
    expect(await onDemand()).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' });
    expect(await pass()).toBe(0);
    expect(await picture()).toBeNull();
  });

  it('does not replace, from the interval pass, the picture the owner uploaded meanwhile', async () => {
    during = () => upload('uploaded');
    expect(await pass()).toBe(0);
    expect(await picture()).toBe('uploaded');
  });
});

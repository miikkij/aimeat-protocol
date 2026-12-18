/**
 * @file test/unit/extension-uninstall-instances.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an uninstall leaves behind of an extension's instances, on a real storage.
 *   uninstallExtension deleted each instance's `ext:{name}.{id}` memory and kept the instance row:
 *   another account's config and its encrypted secret fields stayed in the database and were read by
 *   the next code installed under the same name (F-3144b1a6dd). The rows go with the extension now,
 *   and an account erasure reaches them through its call to uninstallExtension.
 *
 *   FAIL FIRST, 2026-12-17: "the instance rows go with the extension" was red on the old code (two
 *   rows left). The other extension's instance was kept before and after.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-uninstall-instances.test.ts
 * @version-history
 *   2026-12-17 — Initial (security review portion 26, F-3144b1a6dd).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, ExtensionRecord } from '../../src/storage/interface.js';
import { uninstallExtension } from '../../src/services/extension/lifecycle.js';

let s: Storage & { close(): void | Promise<void> };

function ext(name: string): ExtensionRecord {
  return {
    name, version: '1.0.0', description: 'uninstall test', author: 'alice', status: 'active',
    requiredApis: [], actions: [{ id: 'run', method: 'POST', path: '/run', inputSchema: {}, outputSchema: {}, scriptContent: 'export default async () => 1;' }],
    config: {}, limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 10 }, federation: { advertise: false, capabilities: [] },
    installedBy: 'alice', installedAt: new Date().toISOString(),
  } as ExtensionRecord;
}

async function instance(extensionName: string, id: string, createdBy: string): Promise<void> {
  const now = new Date().toISOString();
  await s.createExtensionInstance({ id, extensionName, config: { API_KEY: 'enc:bob-secret' }, status: 'active', createdBy, createdAt: now, updatedAt: now });
}

beforeAll(async () => {
  s = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof s;
  await s.createExtension(ext('shop'));
  await s.createExtension(ext('weather'));
  await instance('shop', 'i-bob', 'bob@node-1');
  await instance('shop', 'i-carol', 'carol@node-1');
  await instance('weather', 'i-dave', 'dave@node-1');
});
afterAll(async () => { await s.close(); });

describe('uninstallExtension and the instance rows', () => {
  it("the instance rows go with the extension, other accounts' config included", async () => {
    expect(await uninstallExtension({ storage: s }, 'shop')).toBe(true);
    expect(await s.getExtension('shop')).toBeNull();
    expect(await s.listExtensionInstances('shop')).toEqual([]);
    expect(await s.getExtensionInstance('shop', 'i-bob')).toBeNull();
  });

  it("USE KEPT: another extension's instance stays", async () => {
    expect((await s.listExtensionInstances('weather')).map(i => i.id)).toEqual(['i-dave']);
  });
});

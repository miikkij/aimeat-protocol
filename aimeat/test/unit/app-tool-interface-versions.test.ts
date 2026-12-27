/**
 * @file test/unit/app-tool-interface-versions.test.ts
 * @description The frozen versions of a sold app tool (services/app-record/tool-interfaces.ts) against real
 *   SQLite. The version list is the provider's own: a record another account writes under the same key
 *   in its own namespace is not on it (F-f3f1bab4ba). Two concurrent snapshots of different interfaces
 *   get two numbers, and each number holds the snapshot its caller was given (F-21bf3e0d18). A granted
 *   app may not write the prefix. Use kept: the same interface again is the same version.
 * @usage pnpm exec vitest run test/unit/app-tool-interface-versions.test.ts
 * @version-history
 *   2026-12-17 — Initial (security review portion 25). Red on the old code: mallory's planted version
 *     was on alice's list; both concurrent snapshots took version 1 and the first caller's binding was
 *     overwritten; a granted app could write the prefix.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import {
  ensureInterfaceVersion, getInterfaceVersion, ifaceKeyBase, listInterfaceVersions,
} from '../../src/services/app-record/tool-interfaces.js';
import { appMayWriteKey } from '../../src/utils/reserved-keys.js';

const stores: SqliteStorage[] = [];
afterEach(() => { for (const s of stores.splice(0)) s.close(); });
const ALICE = 'alice@node-test';
const def = (binding: string) => ({ inputSchema: { type: 'object' }, outputSchema: { type: 'object' }, binding });

describe('frozen app-tool interface versions', () => {
  it('lists only the provider\'s own versions (F-f3f1bab4ba)', async () => {
    const storage = new SqliteStorage(':memory:'); stores.push(storage);
    await ensureInterfaceVersion(storage, ALICE, 'shop.html', 'brief', def('ext:shop:cheap'));
    const now = new Date().toISOString();
    const key = `${ifaceKeyBase(ALICE, 'shop.html', 'brief')}.v2`;
    await storage.setMemory({
      key, ownerGaii: 'mallory@node-test', visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
      value: { appId: 'shop.html', ownerName: 'alice', tool: 'brief', ifaceVersion: 2, schemaHash: 'x', inputSchema: {}, outputSchema: {}, binding: 'ext:shop:dear', createdAt: now },
    });
    expect((await listInterfaceVersions(storage, ALICE, 'shop.html', 'brief')).map(v => v.binding)).toEqual(['ext:shop:cheap']);
  });

  it('two concurrent snapshots get two numbers, each holding its own binding (F-21bf3e0d18)', async () => {
    const storage = new SqliteStorage(':memory:'); stores.push(storage);
    const [a, b] = await Promise.all([
      ensureInterfaceVersion(storage, ALICE, 'shop.html', 'brief', def('ext:shop:one')),
      ensureInterfaceVersion(storage, ALICE, 'shop.html', 'brief', def('ext:shop:two')),
    ]);
    expect(a.ifaceVersion).not.toBe(b.ifaceVersion);
    expect((await getInterfaceVersion(storage, ALICE, 'shop.html', 'brief', a.ifaceVersion))?.binding).toBe(a.binding);
    expect((await getInterfaceVersion(storage, ALICE, 'shop.html', 'brief', b.ifaceVersion))?.binding).toBe(b.binding);
    expect((await listInterfaceVersions(storage, ALICE, 'shop.html', 'brief')).length).toBe(2);
  });

  it('a granted app may not write the prefix; the owner in person still may', () => {
    const key = `${ifaceKeyBase(ALICE, 'shop.html', 'brief')}.v1`;
    expect(appMayWriteKey(['app'], key)).toBe(false);
    expect(appMayWriteKey(['owner'], key)).toBe(true);
  });

  it('use kept: the same interface again is the same version, a changed one the next', async () => {
    const storage = new SqliteStorage(':memory:'); stores.push(storage);
    const first = await ensureInterfaceVersion(storage, ALICE, 'shop.html', 'brief', def('ext:shop:one'));
    const again = await ensureInterfaceVersion(storage, ALICE, 'shop.html', 'brief', def('ext:shop:one'));
    const next = await ensureInterfaceVersion(storage, ALICE, 'shop.html', 'brief', def('ext:shop:two'));
    expect([first.ifaceVersion, again.ifaceVersion, next.ifaceVersion]).toEqual([1, 1, 2]);
    expect((await getInterfaceVersion(storage, ALICE, 'shop.html', 'brief', 1))?.binding).toBe('ext:shop:one');
  });
});

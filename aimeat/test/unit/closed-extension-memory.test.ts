/**
 * @file test/unit/closed-extension-memory.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The memory an extension keeps (`ext:<name>`) names no account, so the refresh reads which
 *   extensions a closed account installed and which were decided against. This holds what that answers, what
 *   a filter in SQL and a federation peer are told, and that the extensions are not listed at every refresh.
 *   test/e2e-closed-account-files.ts holds the read addresses.
 * @structure fake storage · tests
 * @usage cd aimeat && pnpm exec vitest run test/unit/closed-extension-memory.test.ts
 * @version-history
 *   2026-12-27 -- Initial (consumer accounts phase 5).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Storage } from '../../src/storage/interface.js';
import { keptFromPeers } from '../../src/services/memory/replication.js';
import { refreshWithheld, startWithheldSync, stopWithheldSync } from '../../src/services/moderation/withheld.js';
import { ownerWithheld } from '../../src/storage/withheld.js';
import { setWithheldState, withheldForSql } from '../../src/storage/withheld-state.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

let closed: string[] = [];
let decided: Array<{ targetType: string; targetId: string }> = [];
const listExtensions = vi.fn(async () => [
  { name: 'tide', installedBy: 'alice' },
  { name: 'alice/moon', installedBy: 'alice' },
  { name: 'tidewater', installedBy: 'bob' },
  { name: 'house', installedBy: 'system' },
]);
const storage = {
  listDisabledOwnerNames: async () => closed,
  listActionedTargets: async () => decided,
  listExtensions,
  listExtensionInstances: async (name: string) => (name === 'tide' ? [{ id: 'pier' }] : []),
} as unknown as Storage;
const config = { hideClosedContent: true, nodeId: 'node.test' };

beforeEach(async () => {
  setThisNodeId('node.test');
  [closed, decided] = [[], []];
  config.hideClosedContent = true;
  await startWithheldSync(storage, config);
  listExtensions.mockClear();
});
afterEach(() => { stopWithheldSync(); setWithheldState([], []); setThisNodeId(null); });

describe('the memory of an extension kept from the public', () => {
  it('goes with the account that installed the extension, and comes back with it', async () => {
    closed = ['alice'];
    await refreshWithheld();
    expect(['ext:tide', 'ext:tide.pier', 'ext:tide.made-later', 'ext:alice/moon'].map(ownerWithheld)).toEqual([true, true, true, true]);
    expect(['ext:tidewater', 'ext:house', 'ext:none'].map(ownerWithheld)).toEqual([false, false, false]);
    expect(withheldForSql().accounts).toEqual(['alice', 'alice@node.test', 'ext:alice/moon', 'ext:tide', 'ext:tide.pier']);
    expect(keptFromPeers('ext:tide', 'now')).toBe(true);
    expect(keptFromPeers('ext:tidewater', 'now')).toBe(false);
    closed = [];
    await refreshWithheld();
    expect(ownerWithheld('ext:tide')).toBe(false);
    expect(withheldForSql().accounts).toEqual([]);
  });

  it('goes with a decision against the extension alone', async () => {
    decided = [{ targetType: 'extension', targetId: 'tidewater' }];
    await refreshWithheld();
    expect(['ext:tidewater', 'ext:tide', 'bob'].map(ownerWithheld)).toEqual([true, false, false]);
  });

  it('lists the extensions when an account or a decision changes, not at every refresh', async () => {
    await refreshWithheld();
    expect(listExtensions).toHaveBeenCalledTimes(0);
    closed = ['alice'];
    await refreshWithheld();
    await refreshWithheld();
    expect(listExtensions).toHaveBeenCalledTimes(1);
    closed = ['alice', 'bob'];
    await refreshWithheld();
    expect(listExtensions).toHaveBeenCalledTimes(2);
    expect(ownerWithheld('ext:tidewater')).toBe(true);
  });

  it('withholds the account also when the extensions cannot be read, and reads them again', async () => {
    listExtensions.mockRejectedValueOnce(new Error('away'));
    closed = ['alice'];
    await refreshWithheld();
    expect([ownerWithheld('alice'), ownerWithheld('ext:tide')]).toEqual([true, false]);
    await refreshWithheld();
    expect(ownerWithheld('ext:tide')).toBe(true);
  });

  it('is shown on a node with the setting off', async () => {
    closed = ['alice'];
    await refreshWithheld();
    config.hideClosedContent = false;
    await refreshWithheld();
    expect(ownerWithheld('ext:tide')).toBe(false);
  });
});

/**
 * @file test/unit/visibility-tags-in-use-scan.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which analytics services account holders use (services/visibility/visibility-settings.ts,
 *   tagsInUseOnNode) is read by a scan of every owner's settings record. A settings write is a cheap
 *   call any account or agent with signals:write makes, so it must not start that scan each time: a
 *   run of writes costs one scan at most every second, and every caller shares the scan in progress.
 *   A service an owner turns on still shows for the node at once, and a removal is seen after the
 *   interval (the designed use: the privacy page names the services in use).
 *
 *   Security register finding F-b36ee8255d. FAIL FIRST, 2026-12-13: the scan count test was red on
 *   the code before the fix (twenty writes ran twenty scans); the use test was green before and after.
 * @usage cd aimeat && pnpm exec vitest run test/unit/visibility-tags-in-use-scan.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-13 — Initial (finding F-b36ee8255d).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import {
  setVisibilitySettings, refreshTagsInUse, tagsInUseOnNode, resetVisibilitySettingsCache,
} from '../../src/services/visibility/visibility-settings.js';

describe('the node-wide scan of the analytics services in use', () => {
  let storage: SqliteStorage;
  beforeEach(async () => {
    resetVisibilitySettingsCache();
    storage = new SqliteStorage(':memory:');   // the constructor builds the schema; there is no init()
  });
  afterEach(() => {
    vi.useRealTimers();
    resetVisibilitySettingsCache();
  });

  it('runs at most one scan for a run of twenty settings writes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
    await refreshTagsInUse(storage);
    const scans = vi.spyOn(storage, 'listMemoryKeysByPrefix');
    for (let i = 0; i < 10; i++) {
      await setVisibilitySettings(storage, 'mallory@node-1', { clarityProjectId: 'k7x2m9qp1a' });
      await setVisibilitySettings(storage, 'mallory@node-1', { clarityProjectId: null });
    }
    await vi.advanceTimersByTimeAsync(100);
    expect(scans.mock.calls.length).toBeLessThanOrEqual(1);
    // The removal is read by the one scan the writes share.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(scans.mock.calls.length).toBe(1);
    expect(tagsInUseOnNode()).toEqual({ clarity: false, ga4: false });
  });

  it('USE KEPT: a service an owner turns on shows for the node, and its removal is seen after the interval', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
    expect(await refreshTagsInUse(storage)).toEqual({ clarity: false, ga4: false });
    await setVisibilitySettings(storage, 'bob@node-1', { clarityProjectId: 'k7x2m9qp1a' });
    await vi.advanceTimersByTimeAsync(10);
    expect(tagsInUseOnNode()).toEqual({ clarity: true, ga4: false });
    await setVisibilitySettings(storage, 'alice@node-1', { ga4MeasurementId: 'G-ABC123XYZ9' });
    await vi.advanceTimersByTimeAsync(10);
    expect(tagsInUseOnNode()).toEqual({ clarity: true, ga4: true });
    await setVisibilitySettings(storage, 'bob@node-1', { clarityProjectId: null });
    await vi.advanceTimersByTimeAsync(31_000);
    expect(tagsInUseOnNode()).toEqual({ clarity: false, ga4: true });
  });
});

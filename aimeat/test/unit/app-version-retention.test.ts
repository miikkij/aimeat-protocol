/**
 * @file test/unit/app-version-retention.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How long an app's published versions are kept (services/app/version-retention.ts): the
 *   newest apps.version_keep versions stay, versions past apps.version_max_age_days go, and the live,
 *   the first and the Design Book kept version always stay. Real SQLite storage, real version rows.
 * @version-history
 *   2026-12-20 — Initial (wish-sovellusten-versiohistorian-s-ilytys).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { versionsToRemove, pruneAppVersions, sweepAppVersions } from '../../src/services/app/version-retention.js';
import { OWNER_NOTES_PREFIX } from '../../src/services/design-book-record/reasons.js';

const NODE_ID = 'retention-node';
const OWNER = 'alice';
const GHII = `${OWNER}@${NODE_ID}`;
const DAY = 86_400_000;
const NOW = Date.parse('2026-12-20T12:00:00Z');

let storage: Storage;

async function publishVersions(filename: string, count: number, daysApart = 1): Promise<void> {
  for (let v = 1; v <= count; v++) {
    const data = Buffer.from(`<html><body>v${v}</body></html>`);
    await storage.createApp({
      ownerGaii: GHII, ownerName: OWNER, filename, versionNumber: v,
      manifest: { name: filename, description: 'd', version: `1.0.${v}`, author: OWNER, category: 'tool', tags: [] } as never,
      mimeType: 'text/html', size: data.length, data,
      createdAt: new Date(NOW - (count - v) * daysApart * DAY).toISOString(),
    });
  }
}

const left = async (filename: string) =>
  (await storage.listAppVersionSizes(GHII, filename)).map(v => v.versionNumber).sort((a, b) => a - b);

const cfg = (keep: number, maxAgeDays = 0) => ({ nodeId: NODE_ID, appVersionKeep: keep, appVersionMaxAgeDays: maxAgeDays });

beforeEach(() => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
});

describe('versionsToRemove', () => {
  const line = (n: number) => Array.from({ length: n }, (_, i) => ({ versionNumber: i + 1, createdAt: new Date(NOW - (n - i - 1) * DAY).toISOString() }));

  it('keeps the newest N, the first and the protected ones', () => {
    expect(versionsToRemove(line(10), { keep: 3, maxAgeDays: 0 }, new Set([5]), NOW)).toEqual([2, 3, 4, 6, 7]);
  });
  it('removes by age, never the live or the first version', () => {
    expect(versionsToRemove(line(10), { keep: 0, maxAgeDays: 3 }, new Set(), NOW)).toEqual([2, 3, 4, 5, 6]);
  });
  it('removes nothing with both limits off, or a line of one', () => {
    expect(versionsToRemove(line(10), { keep: 0, maxAgeDays: 0 }, new Set(), NOW)).toEqual([]);
    expect(versionsToRemove(line(1), { keep: 1, maxAgeDays: 1 }, new Set(), NOW)).toEqual([]);
  });
});

describe('pruneAppVersions on stored apps', () => {
  it('keeps the newest 50 by default, plus the first version', async () => {
    await publishVersions('busy.html', 60);
    const removed = await pruneAppVersions(storage, cfg(50), { ownerGaii: GHII, ownerName: OWNER, filename: 'busy.html' }, { nowMs: NOW });
    expect(removed).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const kept = await left('busy.html');
    expect(kept.length).toBe(51);
    expect(kept[0]).toBe(1);
    expect(kept.at(-1)).toBe(60);
    // The live version is still what the app opens.
    expect((await storage.getApp(GHII, 'busy.html'))?.versionNumber).toBe(60);
    // The removal is written to the site change log with the reason.
    const log = await storage.listSiteChangeLog(10);
    expect(log.some(e => /Removed 9 old versions of app "busy.html" \(2-10\)/.test(e.summary))).toBe(true);
  });

  it('never removes the version its owner kept for the Design Book', async () => {
    await publishVersions('kept.html', 20);
    await storage.setMemory({
      key: OWNER_NOTES_PREFIX + 'kept.html', ownerGaii: GHII, visibility: 'private', tags: [], ttlHours: null, version: 1,
      value: { spec: 'aimeat.buildnotes/v1', app: `${OWNER}/kept.html`, kept_version: 4, kept_at: new Date(NOW).toISOString(),
        versions: [{ version: 4, at: new Date(NOW).toISOString(), level: null, register: null, made: [], took: [], passed: [] }] },
      createdAt: new Date(NOW).toISOString(), updatedAt: new Date(NOW).toISOString(),
    } as never);
    await pruneAppVersions(storage, cfg(5), { ownerGaii: GHII, ownerName: OWNER, filename: 'kept.html' }, { nowMs: NOW });
    expect(await left('kept.html')).toEqual([1, 4, 16, 17, 18, 19, 20]);
  });

  it('never removes a version somebody took a single licence at', async () => {
    await publishVersions('sold.html', 20);
    await storage.createAppPurchase({
      transactionId: 'mktx_retention_1', buyerGaii: `bob@${NODE_ID}`, buyerOwner: 'bob', sellerGaii: GHII, sellerOwner: OWNER,
      appFilename: 'sold.html', appName: 'sold', appVersionNumber: 7, licenseType: 'single', tollMorsels: 5, operatorShareMorsels: 1,
      purchasedAt: new Date(NOW).toISOString(), appContent: '', appManifest: {} as never, signature: 's', nodeId: NODE_ID, nodePublicKey: 'k',
    } as never);
    await storage.createAppPurchase({
      transactionId: 'mktx_retention_2', buyerGaii: `carol@${NODE_ID}`, buyerOwner: 'carol', sellerGaii: GHII, sellerOwner: OWNER,
      appFilename: 'sold.html', appName: 'sold', appVersionNumber: 9, licenseType: 'lifetime', tollMorsels: 5, operatorShareMorsels: 1,
      purchasedAt: new Date(NOW).toISOString(), appContent: '', appManifest: {} as never, signature: 's', nodeId: NODE_ID, nodePublicKey: 'k',
    } as never);
    await pruneAppVersions(storage, cfg(3), { ownerGaii: GHII, ownerName: OWNER, filename: 'sold.html' }, { nowMs: NOW });
    // 7 was bought with a single licence and stays; a lifetime licence opens every version, so 9 goes.
    expect(await left('sold.html')).toEqual([1, 7, 18, 19, 20]);
  });

  it('removes versions past the age limit even under the count limit', async () => {
    await publishVersions('quiet.html', 6, 100);
    await pruneAppVersions(storage, cfg(50, 365), { ownerGaii: GHII, ownerName: OWNER, filename: 'quiet.html' }, { nowMs: NOW });
    // Versions 1..6 are 500, 400, 300, 200, 100 and 0 days old: 2 (400) goes, 1 is the first and stays.
    expect(await left('quiet.html')).toEqual([1, 3, 4, 5, 6]);
  });

  it('with both limits at 0 keeps every version', async () => {
    await publishVersions('all.html', 60);
    expect(await pruneAppVersions(storage, cfg(0, 0), { ownerGaii: GHII, ownerName: OWNER, filename: 'all.html' }, { nowMs: NOW })).toEqual([]);
    expect((await left('all.html')).length).toBe(60);
  });
});

describe('sweepAppVersions', () => {
  it('runs over every app and leaves the ones inside the rule alone', async () => {
    await publishVersions('a.html', 12);
    await publishVersions('b.html', 3);
    const out = await sweepAppVersions(storage, cfg(5), { nowMs: NOW });
    expect(out).toEqual({ apps: 1, removed: 6 });
    expect(await left('a.html')).toEqual([1, 8, 9, 10, 11, 12]);
    expect(await left('b.html')).toEqual([1, 2, 3]);
  });
});

/**
 * @file test/unit/app-version-retention-former-name.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The version retention keeps every version somebody took a single licence at
 *   (services/app/version-retention.ts header), and a licence bought under a name the app had before a
 *   move still opens the app (services/app/transfer/former-names.ts). So after a move the version
 *   bought from the former owner stays. Both backends when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-version-retention-former-name.test.ts
 * @version-history
 *   2026-12-21 — Renamed from the change-prover's proof once the retention read the former names.
 *   2026-12-21 — Initial (change-prover run on ea7a3184fe): it failed on that commit.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { pruneAppVersions } from '../../src/services/app/version-retention.js';
import { hasLicenseUnderAnyName, formerNamesOf } from '../../src/services/app/transfer/former-names.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('app-version-retention-former-name');

const SQLITE_PATH = `./test/.prover-retention-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const NODE_ID = 'prover-node';
const DAY = 86_400_000;
const NOW = Date.now();

const provs: Array<{ name: string; storage: Storage }> = [];

beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* scratch */ } }
});

describe('version retention after an app moved to another owner', () => {
  it('keeps the version a buyer took a single licence at from the former owner', async () => {
    const results: Record<string, number[]> = {};
    for (const { name, storage } of provs) {
      const tag = randomUUID().slice(0, 8);
      const aliceName = `alice${tag}`, carolName = `carol${tag}`;
      const alice = `${aliceName}@${NODE_ID}`, carol = `${carolName}@${NODE_ID}`, bob = `bob${tag}@${NODE_ID}`;
      const filename = `sold-${tag}.html`;
      for (let v = 1; v <= 20; v++) {
        const data = Buffer.from(`<html><body>v${v}</body></html>`);
        await storage.createApp({
          ownerGaii: alice, ownerName: aliceName, filename, versionNumber: v,
          manifest: { name: filename, description: 'd', version: `1.0.${v}`, author: 'alice', category: 'tool', tags: [] } as never,
          mimeType: 'text/html', size: data.length, data, createdAt: new Date(NOW - (20 - v) * DAY).toISOString(),
        });
      }
      const identity = await storage.ensureAppIdentity({ appId: `app-${tag}`, ownerGhii: alice, ownerName: aliceName, filename, createdAt: new Date(NOW - 30 * DAY).toISOString() } as never);
      // Bob takes a single licence at version 7 from alice.
      await storage.createAppPurchase({
        transactionId: `mktx_${tag}`, buyerGaii: bob, buyerOwner: `bob${tag}`, sellerGaii: alice, sellerOwner: aliceName,
        appFilename: filename, appName: 'sold', appVersionNumber: 7, licenseType: 'single', tollMorsels: 5, operatorShareMorsels: 1,
        purchasedAt: new Date(NOW - 2 * DAY).toISOString(), appContent: '', appManifest: {} as never, signature: 's', nodeId: NODE_ID, nodePublicKey: 'k',
      } as never);
      expect(await hasLicenseUnderAnyName(storage, bob, alice, filename, undefined, 7), `${name}: licence opens v7 before the move`).toBe(true);
      // The app moves to carol the way TRANSFER_STEPS does: versions and identity, then the former name.
      await storage.moveAppOwnership({ ownerGhii: alice, filename }, { ownerGhii: carol, ownerName: carolName });
      await storage.addAppFormerName({ appId: identity.appId, ownerGhii: alice, ownerName: aliceName, filename, movedAt: new Date(NOW - DAY).toISOString() });
      expect((await formerNamesOf(storage, carol, filename)).length, `${name}: former name recorded`).toBe(1);

      // Precondition: bob's licence still opens version 7 under carol.
      expect(await hasLicenseUnderAnyName(storage, bob, carol, filename, undefined, 7), `${name}: licence opens v7 after the move`).toBe(true);

      await pruneAppVersions(storage, { nodeId: NODE_ID, appVersionKeep: 3, appVersionMaxAgeDays: 0 },
        { ownerGaii: carol, ownerName: carolName, filename }, { nowMs: NOW });
      const left = (await storage.listAppVersionSizes(carol, filename)).map(v => v.versionNumber).sort((a, b) => a - b);
      results[name] = left;
    }
    expect(Object.fromEntries(Object.entries(results).map(([n, l]) => [n, l.includes(7)])), JSON.stringify(results)).toEqual(Object.fromEntries(provs.map(p => [p.name, true])));
  });
});

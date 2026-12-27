/**
 * @file test/unit/app-purchase-single-once.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/app-store/purchase of a single licence, on the real route and a real storage of
 *   each provider. A licence the buyer holds for the version the app serves is answered again: the same
 *   receipt, 200 in place of 201, and no morsel moves. Two requests at one moment are one purchase. Kept:
 *   the licence of a new version is taken as before, another buyer takes their own, a lifetime licence is
 *   refused a second time, and an app grant that may not spend is refused.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-purchase-single-once.test.ts
 *   PostgreSQL too: node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/app-purchase-single-once.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion U3).
 */
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, now, NODE, type People, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { errorHandler } from '../../src/middleware/fallback-handlers.js';
import { purchaseReceiptsOf } from '../../src/services/app-record/purchase-receipts.js';
import { appStoreRouter } from '../../src/routes/app-store.js';

requirePostgresWhenAsked('app-purchase-single-once');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE, marketplaceEnabled: true, burnRate: 0 } as AimeatConfig;
const FILE = 'notes.html';
const TOLL = 20;

interface Answer { status: number; data: Record<string, any>; code?: string }

describe.each(names)('a single licence taken twice: %s', which => {
  let s: TestStorage;
  let p: People;

  /** Publish version `v` of alice's app. */
  const publish = async (v: number, licenseType?: 'single' | 'lifetime'): Promise<void> => {
    const data = Buffer.from(`<html><body>${v}</body></html>`);
    await s.createApp({
      ownerGaii: p.aliceGhii, ownerName: p.alice, filename: FILE, versionNumber: v,
      manifest: { name: 'Notes', description: 'd', version: `${v}.0.0`, author: p.alice, category: 'tool', tags: [], tollMorsels: TOLL, ...(licenseType ? { licenseType } : {}) },
      mimeType: 'text/html', size: data.length, data, createdAt: now(),
    } as never);
  };
  const buy = async (auth: Record<string, unknown> = { sub: p.bob, owner: p.bob, roles: ['owner'], scopes: [] }): Promise<Answer> => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { auth: unknown }).auth = auth; next(); });
    app.use(appStoreRouter(config, s), errorHandler(NODE));
    const server = http.createServer(app);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    onTestFinished(() => { server.close(); });
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/app-store/purchase`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ app_filename: FILE, app_owner: p.alice }),
    });
    const body = await res.json() as { data?: Record<string, any>; error?: { code: string } };
    return { status: res.status, data: body.data ?? {}, ...(body.error ? { code: body.error.code } : {}) };
  };
  const balance = async (ghii: string): Promise<number> => (await s.getGHII(ghii))!.morselBalance!;
  const receipts = async (ghii: string) => (await purchaseReceiptsOf(s, 'buyer', ghii)).map(r => [r.transactionId, r.appVersionNumber]);

  beforeEach(async () => {
    setThisNodeId(NODE);
    s = storageOf(which);
    p = await people(s);
    await s.creditBalance(p.bobGhii, 100);
    await publish(1);
  });

  it('the second one answers the same receipt, and nothing is spent', async () => {
    const first = await buy();
    expect(first).toMatchObject({ status: 201, data: { app_version_number: 1, license_type: 'single', toll_morsels: TOLL } });
    const after = { bob: await balance(p.bobGhii), alice: await balance(p.aliceGhii), rows: (await s.getTransactions(p.bobGhii, 50)).length };
    const second = await buy();
    expect(second).toMatchObject({
      status: 200,
      data: {
        transaction_id: first.data.transaction_id, app_filename: FILE, app_name: 'Notes', app_version_number: 1, license_type: 'single',
        toll_morsels: TOLL, purchased_at: first.data.purchased_at, buyer_balance: after.bob, already_licensed: true,
      },
    });
    expect({ bob: await balance(p.bobGhii), alice: await balance(p.aliceGhii), rows: (await s.getTransactions(p.bobGhii, 50)).length }).toEqual(after);
    expect(await receipts(p.bobGhii)).toEqual([[first.data.transaction_id, 1]]);
  });

  it('two requests at one moment are one purchase', async () => {
    const before = await balance(p.bobGhii);
    const both = await Promise.all([buy(), buy()]);
    expect(both.map(a => a.status).sort()).toEqual([200, 201]);
    expect(both[0]!.data.transaction_id).toBe(both[1]!.data.transaction_id);
    expect(await receipts(p.bobGhii)).toHaveLength(1);
    expect(await balance(p.bobGhii)).toBe(before - TOLL);
  });

  it('kept: a new version is taken as before, and its licence is then the one answered', async () => {
    const first = await buy();
    await publish(2);
    const before = await balance(p.bobGhii);
    const next = await buy();
    expect(next).toMatchObject({ status: 201, data: { app_version_number: 2 } });
    expect(next.data.transaction_id).not.toBe(first.data.transaction_id);
    expect(await balance(p.bobGhii)).toBe(before - TOLL);
    expect(await buy()).toMatchObject({ status: 200, data: { transaction_id: next.data.transaction_id, app_version_number: 2 } });
    expect(await balance(p.bobGhii)).toBe(before - TOLL);
  });

  it('kept: another buyer takes a licence of their own', async () => {
    const other = await people(s);
    await s.creditBalance(other.aliceGhii, 100);
    const first = await buy();
    const theirs = await buy({ sub: other.alice, owner: other.alice, roles: ['owner'], scopes: [] });
    expect(theirs.status).toBe(201);
    expect(theirs.data.transaction_id).not.toBe(first.data.transaction_id);
    expect(await balance(other.aliceGhii)).toBe(100 - TOLL);
  });

  it('a buyer whose morsels are used up still gets the receipt they hold', async () => {
    const first = await buy();
    await s.debitBalance(p.bobGhii, await balance(p.bobGhii));
    expect(await buy()).toMatchObject({ status: 200, data: { transaction_id: first.data.transaction_id, buyer_balance: 0 } });
  });

  it('kept: a lifetime licence is refused a second time, and an app that may not spend is refused', async () => {
    expect((await buy()).status).toBe(201);
    const refused = await buy({ sub: p.bobGhii, owner: p.bob, roles: ['app'], scopes: ['memory:read'], app_grant: 'g1' });
    expect(refused).toMatchObject({ status: 403, data: {} });
    await publish(2, 'lifetime');
    expect((await buy()).status).toBe(201);
    expect(await buy()).toMatchObject({ status: 409, code: 'ALREADY_LICENSED' });
    expect(await balance(p.bobGhii)).toBe(100 - 2 * TOLL);
  });
});

/**
 * @file test/unit/crew-model-write-refusal.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A crew's model choice saved before the check (`crews.llm.*` with an address the crew route
 *   refuses): a record that is stored keeps its label and its visibility editable, and neither the bin's
 *   restore nor the copy of another person's public record brings a refused address back. The storage is
 *   seeded directly, because no request can store such a record any more (security review portion 31, D5;
 *   test/e2e-crew-model-write-check.ts holds the write paths a request reaches).
 * @usage cd aimeat && pnpm exec vitest run test/unit/crew-model-write-refusal.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 31, D5).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express, { Router } from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { deleteMemoryRecord, restoreMemoryRecord } from '../../src/services/memory-bin/bin.js';
import { crewModelWriteRefusal } from '../../src/services/crews-record/llm-guard.js';
import { memoryRouter } from '../../src/routes/memory.js';

const N = 'test-node';
const ALICE = `alice@${N}`;
const BOB = `bob@${N}`;
const KEY = 'crews.llm.worker';
const stamp = '2026-12-01T12:00:00.000Z';
/** What a record from before the check holds: an address that is not https. */
const OLD = { kind: 'model', label: 'Old', provider: { type: 'openai', model: 'm-1', base_url: 'http://8.8.8.8/v1', api_key_env: 'OPENROUTER_API_KEY' } };
const GOOD = { ...OLD, label: 'Good', provider: { ...OLD.provider, base_url: 'https://8.8.8.8/v1' } };

describe('a crew model choice saved before the check', () => {
  let storage: SqliteStorage;
  let config: AimeatConfig;
  const put = (ownerGaii: string, value: unknown, visibility: 'private' | 'public' = 'private') => storage.setMemory({
    key: KEY, ownerGaii, value, visibility, tags: [], ttlHours: null, version: 1, createdAt: stamp, updatedAt: stamp,
  });
  const req = { caller: ALICE, ownerName: 'alice', key: KEY, ownerScope: true, roles: ['owner'] };

  beforeEach(async () => {
    storage = new SqliteStorage(':memory:');
    config = { ...loadConfig().config, nodeId: N };
    for (const name of ['alice', 'bob']) await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: stamp });
  });
  afterEach(() => { storage.close(); });

  it('stays editable: the same provider block passes, a changed one is judged', async () => {
    await put(ALICE, OLD);
    expect(await crewModelWriteRefusal(storage, KEY, ALICE, { ...OLD, label: 'New label' })).toBeNull();
    expect(await crewModelWriteRefusal(storage, KEY, ALICE, { ...OLD, provider: { ...OLD.provider, base_url: 'http://1.1.1.1/v1' } })).toMatchObject({ status: 400, code: 'UNSAFE_CHOICE' });
    expect(await crewModelWriteRefusal(storage, KEY, ALICE, GOOD)).toBeNull();
  });

  it('is judged as text too, and only under crews.llm.', async () => {
    expect(await crewModelWriteRefusal(storage, KEY, ALICE, JSON.stringify(OLD))).toMatchObject({ code: 'UNSAFE_CHOICE' });
    expect(await crewModelWriteRefusal(storage, KEY, ALICE, { ...GOOD, provider: { ...GOOD.provider, api_key: 'sk-x' } })).toMatchObject({ code: 'SECRET_IN_CHOICE' });
    // The crew route walks a list as well, so a provider given as one is no way around the check.
    expect(await crewModelWriteRefusal(storage, KEY, ALICE, { ...OLD, provider: [OLD.provider] })).toMatchObject({ code: 'UNSAFE_CHOICE' });
    expect(await crewModelWriteRefusal(storage, 'notes.model', ALICE, OLD)).toBeNull();
    expect(await crewModelWriteRefusal(storage, KEY, ALICE, 'plain text')).toBeNull();
  });

  it('stays in the bin when its address is refused, and a good one comes back', async () => {
    await put(ALICE, OLD);
    expect((await deleteMemoryRecord({ storage, config }, req)).ok).toBe(true);
    const back = await restoreMemoryRecord({ storage, config }, req);
    expect(back).toMatchObject({ ok: false, status: 400, code: 'UNSAFE_CHOICE' });
    expect(await storage.getMemory(ALICE, KEY)).toBeNull();
    expect((await storage.listDeletedMemory(ALICE)).map(r => r.key)).toContain(KEY);

    await put(ALICE, GOOD);
    expect((await deleteMemoryRecord({ storage, config }, req)).ok).toBe(true);
    expect((await restoreMemoryRecord({ storage, config }, req)).ok).toBe(true);
    expect((await storage.getMemory(ALICE, KEY))?.value).toEqual(GOOD);
  });

  it('is not copied into another person\'s account', async () => {
    await put(BOB, OLD, 'public');
    const app = express();
    app.use(express.json());
    app.use((r, _res, next) => { (r as unknown as { auth: unknown }).auth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }; next(); });
    app.use(memoryRouter(config, storage) as Router);
    const server = http.createServer(app);
    await new Promise<void>(done => { server.listen(0, '127.0.0.1', done); });
    try {
      const copy = async () => {
        const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/memory/copy`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source_gaii: BOB, key: KEY }),
        });
        return { status: res.status, body: await res.json() as { error?: { code?: string } } };
      };
      const refused = await copy();
      expect([refused.status, refused.body.error?.code]).toEqual([400, 'UNSAFE_CHOICE']);
      expect(await storage.getMemory(ALICE, KEY)).toBeNull();
      await put(BOB, GOOD, 'public');
      expect((await copy()).status).toBe(200);
      expect((await storage.getMemory(ALICE, KEY))?.value).toEqual(GOOD);
    } finally {
      await new Promise<void>(done => { server.close(() => { done(); }); });
    }
  });
});

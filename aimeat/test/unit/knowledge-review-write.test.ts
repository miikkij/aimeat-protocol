/**
 * @file test/unit/knowledge-review-write.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's review (POST /v1/admin/knowledge/:id/review) writes the package manifest on
 *   the version it read: an owner's change of the manifest that lands between the review's read and its
 *   write is kept, and the review's own change is applied over it. On a real SQLite store behind the
 *   knowledge router; the owner's write is made while the review records itself, the step that awaits the
 *   store between the read and the write (security review 2026-12-13, coherence C10).
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (security review 2026-12-13, C10).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, KnowledgeManifest } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { knowledgeRouter } from '../../src/routes/knowledge.js';

const N = 'n';
const BOB_AGENT = `claw#bob@${N}`;
const KEY = 'packages/p1/manifest';
const OPERATOR = { sub: 'alice', owner: 'alice', roles: ['owner', 'operator'] };

const manifest = () => ({
  type: 'knowledge-package', name: 'Field notes', version: '1.0.0', author: 'bob', content_type: 'research', tags: [],
  language: 'en', synthesis: { level: 'original', description: 'x' },
  sharing: { catalog_listed: true, allow_clone: true, toll_morsels: 0, audience: 'public' },
  entries: [{ key: 'e1', title: 'e1', visibility: 'public' }],
});

describe('the operator\'s review writes the manifest on its version', () => {
  let storage: SqliteStorage;
  let config: AimeatConfig;
  let server: http.Server;
  let base: string;

  beforeEach(async () => {
    storage = new SqliteStorage(':memory:');
    config = { ...loadConfig().config, nodeId: N };
    const now = new Date().toISOString();
    for (const name of ['alice', 'bob']) {
      await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: name === 'alice' ? ['owner', 'operator'] : ['owner'], createdAt: now });
    }
    await storage.createAgent({ name: 'claw', owner: 'bob', gaii: BOB_AGENT, capabilities: [], publicKey: 'pk', trustScore: 50, morselBalance: 0, createdAt: now, lastSeen: now } as never);
    const rec: MemoryRecord = { key: KEY, ownerGaii: BOB_AGENT, value: manifest(), visibility: 'public', tags: ['knowledge-package'], ttlHours: null, version: 1, createdAt: now, updatedAt: now };
    await storage.setMemory(rec);
    // The owner turns cloning off while the review is being recorded.
    const createReview = storage.createReview.bind(storage);
    storage.createReview = (async (review: never) => {
      const cur = (await storage.getMemory(BOB_AGENT, KEY))!;
      const value = cur.value as KnowledgeManifest;
      await storage.setMemory({ ...cur, value: { ...value, sharing: { ...value.sharing, allow_clone: false } }, version: cur.version + 1 });
      return createReview(review);
    }) as never;
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.auth = OPERATOR as never; next(); });
    app.use(knowledgeRouter(config, storage));
    server = http.createServer(app);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await new Promise<void>(r => server.close(() => r()));
    storage.close();
  });

  it('keeps the owner\'s change made during the review and applies the delist over it', async () => {
    const res = await fetch(`${base}/v1/admin/knowledge/p1/review`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason: 'content_quality', action: 'delist' }),
    });
    expect(res.status).toBe(200);
    const after = (await storage.getMemory(BOB_AGENT, KEY))!;
    const sharing = (after.value as KnowledgeManifest).sharing;
    expect(sharing.allow_clone).toBe(false);
    expect(sharing.catalog_listed).toBe(false);
  });

  it('a flag still raises the flag count by five', async () => {
    const res = await fetch(`${base}/v1/admin/knowledge/p1/review`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason: 'community_report', action: 'flag' }),
    });
    expect(res.status).toBe(200);
    expect((await storage.getMemory(BOB_AGENT, KEY))!.flagCount).toBe(5);
  });
});

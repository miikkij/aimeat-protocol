/**
 * @file test/unit/knowledge-restrict-audience-keep.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A knowledge package an operator restricted before 42c7a545b kept its members or organism
 *   audience, so the node's members still read it. The once-only start step gives it the audience a
 *   restrict gives now, on a real SQLite store behind the knowledge router (decision 10 of 2026-12-13).
 *   Red before: the step did not exist and the planted restricted package answers another account 200.
 *   Use kept: the owner reads it; a package with no standing restrict is untouched; the step runs once.
 * @usage cd aimeat && pnpm exec vitest run test/unit/knowledge-restrict-audience-keep.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (decision 10 of 2026-12-13).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, OperatorReviewAction } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { knowledgeRouter } from '../../src/routes/knowledge.js';
import { clearCache } from '../../src/services/cache.js';
import { narrowRestrictedAudiencesOnce, RESTRICT_AUDIENCE_STEP_KEY } from '../../src/services/knowledge/restrict-audience-keep.js';

const N = 'n';
const ALICE = `alice@${N}`;
const AUTHS: Record<string, unknown> = {
  alice: { sub: 'alice', owner: 'alice', roles: ['owner'] },
  carol: { sub: 'carol', owner: 'carol', roles: ['owner'] },
};

/** A manifest shared with the node's members, at the record visibility `visibility`. */
function membersManifest(id: string, visibility: MemoryRecord['visibility']): MemoryRecord {
  const at = new Date(Date.now() - 60_000).toISOString();
  return {
    key: `packages/${id}/manifest`, ownerGaii: ALICE, visibility, tags: ['knowledge-package'], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
    value: {
      type: 'knowledge-package', name: `pkg ${id}`, version: '1.0.0', author: 'alice', content_type: 'research', tags: [], language: 'en',
      synthesis: { level: 'original', description: 'x' }, entries: [],
      sharing: { catalog_listed: false, allow_clone: false, toll_morsels: 0, audience: 'members' },
    },
  };
}

describe('packages restricted before the restrict narrowed the audience (decision 10 of 2026-12-13)', () => {
  let storage: SqliteStorage;
  let config: AimeatConfig;
  let server: http.Server;
  let base: string;

  beforeEach(async () => {
    clearCache();
    storage = new SqliteStorage(':memory:');
    config = { ...loadConfig().config, nodeId: N, publishGate: 'off' };
    const now = new Date().toISOString();
    for (const name of ['alice', 'carol']) await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const who = req.headers['x-test-as'] as string | undefined;
      if (who && AUTHS[who]) req.auth = AUTHS[who] as never;
      next();
    });
    app.use(knowledgeRouter(config, storage));
    server = http.createServer(app);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await new Promise<void>(r => server.close(() => r()));
    storage.close();
  });

  const read = async (id: string, as: string) => (await fetch(`${base}/v1/knowledge/${id}`, { headers: { 'x-test-as': as } })).status;
  const review = (id: string, action: OperatorReviewAction, minutesAgo: number) => storage.createReview({
    id: randomUUID(), packageId: `packages/${id}/manifest`, subjectGaii: ALICE, operatorGaii: `op@${N}`,
    reason: 'routine_review', action, timestamp: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
  });
  const audienceOf = async (id: string) =>
    ((await storage.getMemory(ALICE, `packages/${id}/manifest`))?.value as { sharing: { audience?: string } }).sharing.audience;

  it('a package restricted before the fix stops answering the node\'s members after the step', async () => {
    // What the restrict before 42c7a545b left: the record private, the audience still members.
    await storage.setMemory(membersManifest('r1', 'private'));
    await review('r1', 'restrict', 5);
    expect(await read('r1', 'carol')).toBe(200);

    const out = await narrowRestrictedAudiencesOnce(storage, config);
    expect(out).toEqual({ ran: true, narrowed: 1 });
    clearCache();
    expect(await audienceOf('r1')).toBe('owner');
    expect(await read('r1', 'carol')).toBe(404);
    expect(await storage.getMemory(`system@${N}`, RESTRICT_AUDIENCE_STEP_KEY)).not.toBeNull();
  });

  it('a restricted package whose record was raised again before the review held it is set back to private, as a restrict sets it', async () => {
    // Before the review held the record, the owner's later write could raise it to public again.
    await storage.setMemory(membersManifest('r4', 'public'));
    await review('r4', 'restrict', 5);
    expect(await read('r4', 'carol')).toBe(200);

    expect(await narrowRestrictedAudiencesOnce(storage, config)).toEqual({ ran: true, narrowed: 1 });
    clearCache();
    const stored = await storage.getMemory(ALICE, 'packages/r4/manifest');
    expect(stored?.visibility).toBe('private');
    expect((stored?.value as { sharing: Record<string, unknown> }).sharing).toMatchObject({ audience: 'owner', catalog_listed: false });
    expect(await read('r4', 'carol')).toBe(404);
    expect(await read('r4', 'alice')).toBe(200);
  });

  it('use kept: the owner still reads the restricted package', async () => {
    await storage.setMemory(membersManifest('r2', 'private'));
    await review('r2', 'restrict', 5);
    await narrowRestrictedAudiencesOnce(storage, config);
    expect(await read('r2', 'alice')).toBe(200);
  });

  it('use kept: a package with no review, or approved after its restrict, keeps its audience', async () => {
    await storage.setMemory(membersManifest('u1', 'members'));
    await storage.setMemory(membersManifest('u2', 'members'));
    await review('u2', 'restrict', 10);
    await review('u2', 'approve', 5);
    expect(await narrowRestrictedAudiencesOnce(storage, config)).toEqual({ ran: true, narrowed: 0 });
    expect(await audienceOf('u1')).toBe('members');
    expect(await audienceOf('u2')).toBe('members');
    expect(await read('u1', 'carol')).toBe(200);
    expect(await read('u2', 'carol')).toBe(200);
  });

  it('runs once per node', async () => {
    await narrowRestrictedAudiencesOnce(storage, config);
    await storage.setMemory(membersManifest('r3', 'private'));
    await review('r3', 'restrict', 5);
    expect(await narrowRestrictedAudiencesOnce(storage, config)).toEqual({ ran: false });
    expect(await audienceOf('r3')).toBe('members');
  });
});

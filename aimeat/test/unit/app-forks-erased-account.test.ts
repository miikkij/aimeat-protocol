/**
 * @file test/unit/app-forks-erased-account.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The record of forks after an account is erased (security review portion 60,
 *   F-7102cb10bc), on SQLite and, when DATABASE_URL is set, on PostgreSQL. The list of an app's forks
 *   (GET /v1/apps/:owner/:filename/forks) and its fork tree name neither the erased person nor their
 *   agent, on either side of a fork; the fork is still counted; a fork by somebody else, and a fork
 *   whose app its living owner deleted, keep their names; and the next holder of the freed name does
 *   not get the forks of the erased person's app.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-forks-erased-account.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, NODE, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { appForksView, appLineageView } from '../../src/services/app/lineage.js';
import type { AppReader } from '../../src/services/app-access/read-gate.js';

requirePostgresWhenAsked('app-forks-erased-account');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const configOf = (): AimeatConfig => ({ ...loadConfig().config, nodeId: NODE });
/** A visitor with no account. */
const nobody = (): AppReader => ({ auth: undefined, viewerOwner: async () => '', operatorReads: async () => false });

beforeAll(async () => { const k = await generateKeyPair(); await initNodeKeys(k.publicKey, k.privateKey); });

async function app(s: TestStorage, owner: string, filename: string): Promise<void> {
  const data = Buffer.from(`<p>${filename}</p>`);
  await s.createApp({
    ownerGaii: `${owner}@${NODE}`, ownerName: owner, filename, versionNumber: 1, manifest: { name: filename, description: 'd', version: '1.0.0', category: 'tool', tags: [] } as never,
    mimeType: 'text/html', size: data.length, data, createdAt: new Date().toISOString(),
  });
}
const fork = (s: TestStorage, source: string, sourceFile: string, child: string, childFile: string, by: string, at: string) => s.recordAppFork({
  id: `fork-${randomUUID()}`, sourceOwnerGaii: `${source}@${NODE}`, sourceOwnerName: source, sourceFilename: sourceFile, sourceVersion: 1,
  childOwnerGaii: `${child}@${NODE}`, childOwnerName: child, childFilename: childFile, forkedByGaii: by, forkedAt: at,
});
async function forksOf(s: TestStorage, owner: string, filename: string) {
  const r = await appForksView(s, configOf(), owner, filename, nobody);
  if (!r.ok) throw new Error(JSON.stringify(r));
  return r.data;
}

describe.each(names)('the forks an erased account made and had: %s', which => {
  beforeEach(() => setThisNodeId(NODE));

  it('name neither the person nor their agent; the fork is still counted, and everybody else keeps their name', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const q = await people(s);
    await app(s, p.bob, 'source.html');
    await app(s, p.alice, 'copy.html');
    await app(s, q.alice, 'other.html');
    await fork(s, p.bob, 'source.html', p.alice, 'copy.html', p.star, '2026-12-01T10:00:00.000Z');
    await fork(s, p.bob, 'source.html', p.alice, 'mine.html', p.aliceGhii, '2026-12-02T10:00:00.000Z');
    await fork(s, p.bob, 'source.html', q.alice, 'other.html', q.star, '2026-12-03T10:00:00.000Z');
    await fork(s, p.bob, 'source.html', q.alice, 'removed.html', q.aliceGhii, '2026-12-04T10:00:00.000Z');
    expect(JSON.stringify(await forksOf(s, p.bob, 'source.html')), 'before the erasure the list names alice').toContain(p.alice);

    await eraseOwner(s, NODE, p.alice, configOf());

    const after = await forksOf(s, p.bob, 'source.html');
    const tree = await appLineageView(s, configOf(), p.bob, 'source.html', nobody);
    expect(after.count).toBe(4);
    expect(after.forks).toHaveLength(4);
    // Use kept: the forks of an account that exists, the one whose app its owner deleted included.
    expect(after.forks.slice(0, 2)).toMatchObject([
      { owner: q.alice, filename: 'removed.html', forked_by: q.aliceGhii, status: 'deleted' },
      { owner: q.alice, filename: 'other.html', forked_by: q.star },
    ]);
    expect(JSON.stringify(after), 'the list of forks').not.toContain(p.alice);
    expect(JSON.stringify(tree), 'the fork tree').not.toContain(p.alice);
  }, 60_000);

  it('the next holder of the name does not get the forks of the erased person\'s app', async () => {
    const s = storageOf(which);
    const p = await people(s);
    await app(s, p.alice, 'game.html');
    await app(s, p.bob, 'my-game.html');
    await fork(s, p.alice, 'game.html', p.bob, 'my-game.html', p.bobGhii, '2026-12-01T10:00:00.000Z');
    expect((await forksOf(s, p.alice, 'game.html')).count).toBe(1);
    await eraseOwner(s, NODE, p.alice, configOf());
    // Somebody takes the name and publishes an app of the same file name.
    await app(s, p.alice, 'game.html');
    expect(await forksOf(s, p.alice, 'game.html')).toMatchObject({ count: 0, forks: [] });
    expect(await s.countAppForks(p.aliceGhii, 'game.html')).toBe(0);
  }, 60_000);
});

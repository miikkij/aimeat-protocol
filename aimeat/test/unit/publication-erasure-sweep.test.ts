/**
 * @file test/unit/publication-erasure-sweep.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An account erasure (services/owner/erasure.ts) and a partner's request that is under way beside
 *   it. On PostgreSQL the publication is there for the other connections until the erasure commits, so a
 *   feedback item written meanwhile finds it. The sweep after the commit removes such a record, and leaves
 *   what the next holder of the name has made by then. The messages to other servers wait for the commit.
 * @usage cd aimeat && pnpm exec vitest run test/unit/publication-erasure-sweep.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (change-prover run on security review portion 47).
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const sent = vi.hoisted(() => ({ urls: [] as string[] }));
vi.mock('../../src/utils/url-validator.js', async orig => ({
  ...await orig<typeof import('../../src/utils/url-validator.js')>(),
  safeFetch: async (url: string) => { sent.urls.push(url); return new Response('{}', { status: 200 }); },
}));

import { generateKeyPair } from '../../src/auth/keypair.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { createPublication } from '../../src/services/federation/publications/publisher.js';
import { retryErasureNotices } from '../../src/services/federation/publications/erased.js';
import { PUB_GAII, changeFeedback, changeFollowers, keys, publicationRecordsOf, readPublication } from '../../src/services/federation/publications/store.js';
import type { AimeatConfig } from '../../src/config.js';
import { twoProviders, people, NODE, now } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('publication-erasure-sweep');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

describe.each(names)('publications after an account erasure on %s', (name) => {
  it('a record written beside the erasure goes, and the next holder\'s publication stays', async () => {
    const s = storageOf(name);
    const p = await people(s);
    const deps = { storage: s, config: { nodeId: NODE, federationTimeoutMs: 100 } };
    expect((await createPublication(deps, p.alice, { id: 'manual', title: 'M' })).ok).toBe(true);
    const target = s as unknown as Record<string, unknown>;
    const real = s.deleteMemorySubtree.bind(s);
    const before = new Date(Date.now() - 60_000).toISOString();
    let raced = false;
    // The first sweep after the commit: what a request beside the cascade left, and a new holder of the name.
    target.deleteMemorySubtree = async (ns: string, base: string, upTo?: string) => {
      if (!raced && !(await s.getOwner(p.alice))) {
        raced = true;
        await s.setMemory({
          key: keys.feedback(p.alice, 'manual'), ownerGaii: PUB_GAII, value: { items: [{ id: 'f1', body: 'late' }] }, visibility: 'private',
          tags: [], ttlHours: null, version: 1, createdAt: before, updatedAt: before,
        } as never);
        await s.createOwner({ name: p.alice, displayName: 'next', publicKey: 'pk2', roles: ['owner'], createdAt: now() });
        await new Promise(r => setTimeout(r, 5));
        expect((await createPublication(deps, p.alice, { id: 'guide', title: 'G' })).ok).toBe(true);
      }
      return real(ns, base, upTo);
    };
    const { deletionLog: log } = await eraseOwner(s, NODE, p.alice, { nodeId: NODE } as AimeatConfig).finally(() => { delete target.deleteMemorySubtree; });
    expect(raced).toBe(true);
    expect((await publicationRecordsOf(s, p.alice)).map(r => r.key)).toEqual([keys.publication(p.alice, 'guide')]);
    expect(log).toContain('publications_after_commit:1');
  }, 60_000);

  it('nobody is told that a publication is gone while the erasure is open, nor when it is rolled back; a finished one tells them', async () => {
    const s = storageOf(name);
    const p = await people(s);
    const deps = { storage: s, config: { nodeId: NODE, baseUrl: 'https://here.example', federationTimeoutMs: 100 } };
    if (!await s.getNodeKey()) { const k = await generateKeyPair(); await s.setNodeKey(k.publicKey, k.privateKey); }
    await createPublication(deps, p.alice, { id: 'manual', title: 'M' });
    const pub = (await readPublication(s, p.alice, 'manual'))!;
    await changeFollowers(s, p.alice, 'manual', f => { f.notify.x = { url: `https://${p.alice}.example/n`, holder: 'h', tags: {}, at: now(), expires_at: new Date(Date.now() + 86_400_000).toISOString() }; }, pub.created_at);
    const told = () => sent.urls.filter(u => u.includes(p.alice)).length;
    const target = s as unknown as Record<string, unknown>;
    // The outbox job in the middle of the erasure, which then fails and is rolled back.
    target.deleteOwner = async () => { await retryErasureNotices(deps); throw new Error('the database went away'); };
    try { await expect(eraseOwner(s, NODE, p.alice, { nodeId: NODE } as AimeatConfig)).rejects.toThrow('the database went away'); } finally { delete target.deleteOwner; }
    await retryErasureNotices(deps);
    expect(told(), 'the account is still there').toBe(0);
    expect(await readPublication(s, p.alice, 'manual')).not.toBeNull();
    await eraseOwner(s, NODE, p.alice, { nodeId: NODE } as AimeatConfig);
    await retryErasureNotices(deps);
    expect(told()).toBe(1);
  }, 60_000);

  it('a request that writes after the erasure leaves nothing', async () => {
    const s = storageOf(name);
    const p = await people(s);
    const deps = { storage: s, config: { nodeId: NODE, federationTimeoutMs: 100 } };
    await createPublication(deps, p.alice, { id: 'manual', title: 'M' });
    const pub = (await readPublication(s, p.alice, 'manual'))!;
    await eraseOwner(s, NODE, p.alice, { nodeId: NODE } as AimeatConfig);
    expect(await changeFeedback(s, pub, rec => { rec.updatedAt = now(); })).toBeNull();
    expect(await publicationRecordsOf(s, p.alice)).toEqual([]);
  }, 60_000);
});

/**
 * @file test/unit/knowledge-review-subject-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Erasing an account leaves no operator review bound to it (knowledge_reviews.subjectGaii,
 *   added 2026-12-13). A review left bound to `alice@node` passes, by name, to the next holder of the
 *   released name who writes at the deleted package's key: she reads the operator's reviews of the
 *   erased person's package and is held by their restrict (change-prover proof, 2026-12-13).
 * @usage pnpm exec vitest run test/unit/knowledge-review-subject-erasure.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-13 — A run that asks for PostgreSQL refuses a missing DATABASE_URL
 *     (requirePostgresWhenAsked), as every unit file with a PostgreSQL half does.
 *   v1.0.0 — 2026-12-13 — Initial (change-prover).
 */
import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { twoProviders, people, NODE, now } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { reviewsOfOwnPackage, reviewLimitRefusal } from '../../src/services/knowledge-record/review-reach.js';
import type { AimeatConfig } from '../../src/config.js';
import type { MemoryRecord } from '../../src/storage/interface.js';

requirePostgresWhenAsked('knowledge-review-subject-erasure');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const manifestAt = (ownerGaii: string, key: string, at: string): MemoryRecord => ({
  key, ownerGaii, visibility: 'private', tags: ['knowledge-package'], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
  value: { name: 'p', version: '1.0.0', description: 'd', entries: [], sharing: { audience: 'owner', catalog_listed: false } },
} as unknown as MemoryRecord);

describe.each(names)('%s: account erasure and the reviews bound to its packages', provider => {
  it('leaves no review bound to the erased account, and none passes to the next holder of the name', async () => {
    const s = storageOf(provider);
    const p = await people(s);
    const key = `packages/${randomUUID()}/manifest`;
    await s.setMemory(manifestAt(p.aliceGhii, key, now()));
    await s.createReview({
      id: randomUUID(), packageId: key, subjectGaii: p.aliceGhii, operatorGaii: p.bobGhii,
      reason: 'routine_review', customText: 'SECRET-REASON', action: 'restrict', timestamp: now(),
    } as never);

    await eraseOwner(s, NODE, p.alice, { nodeId: NODE } as AimeatConfig);

    const left = (await s.listReviews(key)).filter(r => r.subjectGaii === p.aliceGhii);
    expect.soft(left.map(r => r.subjectGaii), 'reviews still bound to the erased account').toEqual([]);

    // The released name, registered again, writes at the key of the erased person's package.
    await s.createOwner({ name: p.alice, displayName: p.alice, publicKey: 'pk', roles: ['owner'], createdAt: now() });
    await s.createGHII({ ghii: p.aliceGhii, username: p.alice, nodeId: NODE, ownerName: p.alice, displayName: p.alice,
      verificationLevel: 0, totpEnabled: false, createdAt: now(), updatedAt: now() });
    await s.setMemory(manifestAt(p.aliceGhii, key, new Date(Date.now() + 1000).toISOString()));
    expect.soft((await reviewsOfOwnPackage(s, key, [p.aliceGhii]))?.map(r => r.customText), 'the next holder of the name reads the erased account\'s reviews').toEqual([]);
    expect.soft((await reviewLimitRefusal(s, key, 'public', p.alice))?.code ?? null, 'the next holder of the name is held by the erased account\'s restrict').toBeNull();
  });
});

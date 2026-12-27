/**
 * @file test/unit/prover-fs1-map-two-holders.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A membership map written before 2026-12-23 can list one organism under two servers; the
 *   server that calls went to keeps the organism when it sends its list again (security review portion 46,
 *   change-prover run).
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fs1-map-two-holders.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { it, expect } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { nodeOfOrganism, recordMemberships } from '../../src/services/federation/member-act/memberships.js';
import { MEMBERSHIPS_KEY } from '../../src/services/member-account/memberships.js';
import { updateRecord } from '../../src/services/record-cas.js';

const ALICE = 'alice@aimeat-unit-home-fs3';
const A = 'aimeat-unit-a-fs3';
const B = 'aimeat-unit-b-fs3';
const org = (id: string) => ({ id, name: `Organism ${id}`, role: 'member' });

it('the server that held the organism keeps it when it sends its list again', async () => {
  const storage = new SqliteStorage(':memory:') as unknown as Storage;
  const at = new Date().toISOString();
  await storage.createGHII({ username: 'alice', nodeId: 'aimeat-unit-home-fs3', ghii: ALICE, displayName: 'alice', verificationLevel: 0, ownerName: 'alice', createdAt: at, updatedAt: at, morselBalance: 0 } as never);
  // As the version before wrote it: A held o1, and B named it later.
  await updateRecord(storage, ALICE, MEMBERSHIPS_KEY, v => v as object, () => ({ nodes: {
    [A]: { organisms: [org('o1')], updated_at: at }, [B]: { organisms: [org('o1')], updated_at: at },
  } }), { tag: 'test' });
  expect(await nodeOfOrganism(storage, ALICE, 'o1')).toBe(A);
  await recordMemberships(storage, ALICE, A, [org('o1')]);
  expect(await nodeOfOrganism(storage, ALICE, 'o1')).toBe(A);
});

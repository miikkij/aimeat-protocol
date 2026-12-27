/**
 * @file test/unit/own-limits-beside-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator sets an account's limits while the account is erased: nothing of them stays,
 *   and the next holder of the name starts with the node's settings (consumer accounts phase 6). On SQLite
 *   and, when DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/own-limits-beside-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, NODE, now, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { accountLimitsView, setAccountLimits } from '../../src/services/operator/account-limits.js';
import { forgetOwnLimits, limitsFor } from '../../src/services/quota-record/own-limits.js';

requirePostgresWhenAsked('own-limits-beside-erasure');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE, agentsMaxPerAccount: 20 };
beforeAll(() => { setThisNodeId(NODE); });

const register = async (s: TestStorage, name: string): Promise<void> => {
  const at = now();
  await s.createOwner({ name, displayName: 'Dave', publicKey: 'pk2', roles: ['owner'], createdAt: at });
  await s.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: 'Dave', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
};
const rowsOf = async (s: TestStorage, ghii: string) =>
  (await s.listAllMemory({ prefix: 'account-limits.', archived: 'include' })).items.filter(r => r.ownerGaii.includes(ghii)).map(r => r.value);

describe.each(names)('%s', (which) => {
  const set = (s: TestStorage, p: { bobGhii: string }, owner: string) =>
    setAccountLimits({ config, storage: s }, { operatorGhii: p.bobGhii, actorGaii: p.bobGhii }, owner, { agents: 500 });

  it('use kept: limits set before the erasure go with the account', async () => {
    const s = storageOf(which); const p = await people(s);
    expect((await set(s, p, p.alice)).ok).toBe(true);
    expect(await rowsOf(s, p.aliceGhii)).toHaveLength(1);
    await eraseOwner(s, NODE, p.alice, config);
    expect(await rowsOf(s, p.aliceGhii)).toEqual([]);
  });

  it('an account erased between the question and the write answers that there is no such account', async () => {
    const s = storageOf(which); const p = await people(s);
    const held = holdFirst(s, 'withAccounts');
    const setting = set(s, p, p.alice);
    await held.began;
    await eraseOwner(s, NODE, p.alice, config);
    held.release();
    expect(await setting).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' });
    held.restore();
    expect(await rowsOf(s, p.aliceGhii)).toEqual([]);
  });

  it('limits set while the account is erased are not stored, and the next holder of the name has the node\'s', async () => {
    const s = storageOf(which); const p = await people(s);
    const held = holdFirst(s, 'createMemoryIfAbsent', 'before', a => (a[0] as { key: string }).key === 'account-limits.limits');
    const setting = set(s, p, p.alice).then(r => r, (e: Error) => e);
    await held.began;
    // Either the erasure ends while the write waits, or it waits for the write: both must leave nothing.
    const erasing = eraseOwner(s, NODE, p.alice, config);
    await Promise.race([erasing, new Promise(r => { setTimeout(r, 1500); })]);
    held.release();
    await setting;
    expect((await erasing).nameReservedFor).toBeUndefined();
    held.restore();
    await register(s, p.alice);
    forgetOwnLimits(s, p.alice);
    const view = await accountLimitsView({ config, storage: s }, p.alice);
    expect({
      rows: await rowsOf(s, p.aliceGhii),
      own: view.ok && view.view.limits.agents.own,
      inForce: (await limitsFor({ storage: s, config }, p.aliceGhii)).agentsMaxPerAccount,
    }).toEqual({ rows: [], own: null, inForce: 20 });
  });
});

/**
 * @file test/unit/package-withdrawal-names.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The record of withdrawn package versions keeps no name of an erased account, over the
 *   whole erasure on SQLite:
 *   - an operator who withdrew a version and put it back is named by the erasure's pseudonym;
 *   - an author's own withdrawal stays the author's, and an operator does not put it back;
 *   - a name an earlier erasure left, held by nobody or by a later account, goes with the daily package job;
 *   - a person who has an account stays named, and their data export lists what they withdrew.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/package-withdrawal-names.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 63, change-prover). Red on the code before: the
 *     record named the erased operator as who withdrew the version and who put it back.
 */
import { describe, it, expect } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { ERASED_PARTY_PREFIX } from '../../src/storage/erased-party.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { withdrawVersion } from '../../src/services/packages/compose/package-withdrawals.js';
import { operatorWithdrawal, type Withdrawal } from '../../src/services/packages/compose/internal/package-withdrawal-record.js';
import { setPackageVersionStatus } from '../../src/services/packages/compose/package-create.js';
import { packageRecordsOf, scrubWithdrawalsOfErasedAccounts } from '../../src/services/packages/sale/package-erasure.js';
import { NODE, now, people, twoProviders } from './erasure-test-kit.js';

const { names, storageOf } = twoProviders(['sqlite']);
const config = { ...loadConfig({}).config, nodeId: NODE } as AimeatConfig;
const REASON = 'It deletes data it must not.';
const V = '1.0.0';

/** A store with a published package of bob's; alice is the operator. */
async function setup(which: (typeof names)[number]): Promise<{ s: Storage; p: Awaited<ReturnType<typeof people>>; group: string }> {
  setThisNodeId(NODE);
  const s = storageOf(which);
  const p = await people(s);
  const group = `tool::${p.bob}`;
  await s.createPackage({
    id: `pkg-${p.bob}`, packageGroupId: group, name: 'tool', author: p.bob, authorGhii: p.bobGhii, version: V, changelog: '', description: '', category: 'other', tags: [],
    visibility: 'public', status: 'published', components: [], manifest: '', createdAt: now(), updatedAt: now(),
  } as never);
  return { s, p, group };
}
const entryOf = async (s: Storage, group: string): Promise<Withdrawal> =>
  ((await s.getMemory('package-withdrawals', `withdrawn.${group}`))!.value as { versions: Record<string, Withdrawal> }).versions[V]!;
const deps = (s: Storage) => ({ storage: s, config }) as never;

describe.each(names)('the withdrawal record after an erasure (%s)', which => {
  it('names nobody when the operator who withdrew a version and put it back is erased', async () => {
    const { s, p, group } = await setup(which);
    const op = { owner: p.alice, isOperator: true } as never;
    expect(await withdrawVersion(deps(s), op, { groupId: group, version: V, reason: REASON })).toMatchObject({ ok: true });
    expect(await setPackageVersionStatus(deps(s), op, { groupId: group, version: V, status: 'published' } as never)).toMatchObject({ ok: true });
    expect((await entryOf(s, group)).lifted?.by).toBe(p.alice);

    await eraseOwner(s, NODE, p.alice, config);
    const e = await entryOf(s, group);
    expect(e.by.startsWith(ERASED_PARTY_PREFIX)).toBe(true);
    expect(e.lifted?.by).toBe(e.by);
    expect({ version: e.version, reason: e.reason }).toEqual({ version: V, reason: REASON });
  });

  it('an operator\'s withdrawal still stands for the author when that operator is erased', async () => {
    const { s, p, group } = await setup(which);
    await withdrawVersion(deps(s), { owner: p.alice, isOperator: true } as never, { groupId: group, version: V, reason: REASON });
    await eraseOwner(s, NODE, p.alice, config);
    expect(await setPackageVersionStatus(deps(s), { owner: p.bob, isOperator: false } as never, { groupId: group, version: V, status: 'published' } as never))
      .toMatchObject({ ok: false, code: 'WITHDRAWN_BY_OPERATOR' });
  });

  it('an author\'s own withdrawal does not turn into an operator\'s when the author is erased', async () => {
    const { s, p, group } = await setup(which);
    await withdrawVersion(deps(s), { owner: p.bob, isOperator: false } as never, { groupId: group, version: V, reason: REASON });
    await eraseOwner(s, NODE, p.bob, config);
    const pkg = (await s.getPackageByGroupAndVersion(group, V))!;
    expect(pkg.author.startsWith(ERASED_PARTY_PREFIX)).toBe(true);
    expect((await entryOf(s, group)).by.startsWith(ERASED_PARTY_PREFIX)).toBe(true);
    expect(await operatorWithdrawal(s, pkg)).toBeNull();
    // So an operator does not put back what its author took back.
    expect(await setPackageVersionStatus(deps(s), { owner: p.alice, isOperator: true } as never, { groupId: group, version: V, status: 'published' } as never))
      .toMatchObject({ ok: false, code: 'FORBIDDEN' });
  });

  it('a name an earlier erasure left goes with the daily job, and a name whose account made the withdrawal stays', async () => {
    const { s, p, group } = await setup(which);
    const at = now();
    const longAgo = '2020-01-01T00:00:00.000Z';
    const put = (g: string, versions: Record<string, Withdrawal>) => s.setMemory({
      key: `withdrawn.${g}`, ownerGaii: 'package-withdrawals', value: { groupId: g, versions }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
    } as never);
    // carol has no account; alice's account is younger than the first withdrawal and older than the second.
    await put(group, { [V]: { version: V, reason: REASON, by: 'carol', at: longAgo, lifted: { by: p.alice, at: longAgo } } });
    await put('other::x', { [V]: { version: V, reason: REASON, by: p.alice, at: new Date(Date.now() + 1000).toISOString() } });

    expect(await scrubWithdrawalsOfErasedAccounts(s)).toBe(1);
    const left = await entryOf(s, group);
    expect(left.by.startsWith(ERASED_PARTY_PREFIX)).toBe(true);
    expect(left.lifted?.by.startsWith(ERASED_PARTY_PREFIX)).toBe(true);
    expect(left.lifted?.by).not.toBe(left.by);
    expect((await entryOf(s, 'other::x')).by).toBe(p.alice);
    expect(await scrubWithdrawalsOfErasedAccounts(s)).toBe(0);
  });

  it('the data export lists the versions the person withdrew, and nobody else\'s', async () => {
    const { s, p, group } = await setup(which);
    await withdrawVersion(deps(s), { owner: p.alice, isOperator: true } as never, { groupId: group, version: V, reason: REASON });
    const mine = await packageRecordsOf(s, { name: p.alice, identities: [`${p.alice}@${NODE}`] });
    expect(mine.withdrawals).toMatchObject([{ groupId: group, version: V, reason: REASON, withdrawn: true, putBack: false }]);
    expect((await packageRecordsOf(s, { name: p.bob, identities: [p.bobGhii] })).withdrawals).toEqual([]);
  });
});

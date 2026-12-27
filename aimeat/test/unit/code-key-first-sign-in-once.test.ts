/**
 * @file test/unit/code-key-first-sign-in-once.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A code key's first sign-in happens once (security review portion 61a, coherence C1). Two
 *   first sign-ins at the same moment (a form sent twice, a phone and a laptop, a link and a password)
 *   each read the key's invitation as unused, each made a password and wrote it, and only the last one
 *   stayed: the person could hold the one that no longer opens the account. A cancel at that moment
 *   erased an account whose holder had been given a password. The sign-in now takes the key in one
 *   conditional write before it makes the password, and the cancel takes it with the same condition
 *   (services/owner/key-credentials.ts takeCodeKey, withdrawCodeKey). The use kept: one sign-in gets the
 *   details as before, the invitation stays pending, and a cancel before any sign-in works. On SQLite
 *   and, when DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/code-key-first-sign-in-once.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 61a, coherence C1).
 */
import { describe, it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const quiet: unknown = new Proxy({}, { get: () => () => quiet });
  return { ...real, logger: quiet };
});

import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, holdFirst, type TestStorage } from './erasure-test-kit.js';
import * as keyCredentials from '../../src/services/owner/key-credentials.js';
import { issueFirstLoginKeyCredentials, owePendingKeyCredentials } from '../../src/services/owner/key-credentials.js';
import { verifyPassword } from '../../src/services/sign-in/password.js';
import type { GHIIRecord } from '../../src/storage/interface.js';

requirePostgresWhenAsked('code-key-first-sign-in-once');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const NODE = 'aimeat-code-key-once';
const config = { nodeId: NODE, baseUrl: 'https://node.test' } as never;

/** alice's account, made by carol's code key, which nobody has used yet. */
async function codeKeyAccount(s: TestStorage): Promise<{ ghii: GHIIRecord; invId: string; codeHash: string }> {
  const alice = `alice${randomUUID().slice(0, 8)}`;
  const made = new Date(Date.now() - 60_000).toISOString();
  const codeHash = 'hash-of-the-code';
  await s.createOwner({ name: alice, displayName: alice, publicKey: 'pk', roles: ['owner'], createdAt: made });
  await s.createGHII({ ghii: `${alice}@${NODE}`, username: alice, nodeId: NODE, ownerName: alice, displayName: alice,
    verificationLevel: 0, totpEnabled: false, passwordHash: codeHash, createdAt: made, updatedAt: made } as GHIIRecord);
  const invId = randomUUID();
  const at = new Date().toISOString();
  await s.createInvitation({
    id: invId, tokenHash: `t-${invId}`, organismId: null, orgRole: 'member', type: 'code', meta: null, workspaces: [],
    email: 'alice@example.test', emailHash: `e-${invId}`, invitedBy: 'carol', provisionedOwner: alice, message: null,
    status: 'pending', createdAt: at, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    acceptedAt: null, acceptedBy: null, returnUrl: null,
  });
  return { ghii: (await s.getGHII(`${alice}@${NODE}`))!, invId, codeHash };
}

describe.each(names)('%s', (which) => {
  it('two first sign-ins at once: one gets the details, and the password it got opens the account', async () => {
    const s = storageOf(which);
    const { ghii, invId } = await codeKeyAccount(s);
    const answers = await Promise.all([issueFirstLoginKeyCredentials(s, config, ghii), issueFirstLoginKeyCredentials(s, config, ghii)]);
    const issued = answers.filter(a => a !== null);
    expect(issued.length, 'sign-ins that were given a password').toBe(1);
    const stored = (await s.getGHII(ghii.ghii))!.passwordHash!;
    expect(await verifyPassword(issued[0]!.password, stored), 'the answered password opens the account').toBe(true);
    const inv = await s.getInvitation(invId);
    expect(inv?.acceptedBy).toBe(ghii.username);
    expect(inv?.status).toBe('pending');
  });

  it('a link sign-in and a password sign-in at once: one of them is the first sign-in', async () => {
    const s = storageOf(which);
    const { ghii } = await codeKeyAccount(s);
    const [issued, owed] = await Promise.all([
      issueFirstLoginKeyCredentials(s, config, ghii), owePendingKeyCredentials(s, ghii, randomUUID(), null),
    ]);
    expect([issued !== null, owed].filter(Boolean).length, 'first sign-ins').toBe(1);
    if (issued) expect(await verifyPassword(issued.password, (await s.getGHII(ghii.ghii))!.passwordHash!)).toBe(true);
  });

  it('a sign-in that is making its password has already taken the key, so a cancel cannot take it', async () => {
    const s = storageOf(which);
    const { ghii, invId } = await codeKeyAccount(s);
    const held = holdFirst(s, 'updateGHII', 'before');
    const signingIn = issueFirstLoginKeyCredentials(s, config, ghii);
    await held.began;
    const during = await s.getInvitation(invId);
    expect(during?.acceptedBy ?? null, 'the key is taken before the password is written').toBe(ghii.username);
    expect(await keyCredentials.withdrawCodeKey(s, invId), 'the cancel at that moment').toBeNull();
    held.release();
    expect(await signingIn).not.toBeNull();
    held.restore();
    expect((await s.getInvitation(invId))?.status).toBe('pending');
  });

  it('a sign-in that fails before its password is written gives the key back, so the next sign-in is the first', async () => {
    const s = storageOf(which);
    const { ghii, invId, codeHash } = await codeKeyAccount(s);
    (s as unknown as Record<string, unknown>).updateGHII = async () => { throw new Error('the database went away'); };
    expect(await issueFirstLoginKeyCredentials(s, config, ghii)).toBeNull();
    delete (s as unknown as Record<string, unknown>).updateGHII;
    expect((await s.getGHII(ghii.ghii))?.passwordHash, 'the code is still the password').toBe(codeHash);
    expect((await s.getInvitation(invId))?.acceptedBy ?? null, 'the key is given back').toBeNull();
    expect(await issueFirstLoginKeyCredentials(s, config, ghii), 'the next sign-in').not.toBeNull();
  });

  it('use kept: one sign-in gets the details, a later one none; a cancel before any sign-in takes the key', async () => {
    const s = storageOf(which);
    const { ghii, invId } = await codeKeyAccount(s);
    const first = await issueFirstLoginKeyCredentials(s, config, ghii);
    expect(first?.username).toBe(ghii.username);
    expect(await verifyPassword(first!.password, (await s.getGHII(ghii.ghii))!.passwordHash!)).toBe(true);
    expect(await issueFirstLoginKeyCredentials(s, config, (await s.getGHII(ghii.ghii))!)).toBeNull();
    expect(await keyCredentials.withdrawCodeKey(s, invId), 'a used key is not withdrawn').toBeNull();
    expect((await s.getInvitation(invId))?.status).toBe('pending');

    const other = await codeKeyAccount(s);
    const withdrawn = await keyCredentials.withdrawCodeKey(s, other.invId);
    expect(withdrawn?.status).toBe('cancelled');
    expect((await s.getInvitation(other.invId))?.status).toBe('cancelled');
    expect(await issueFirstLoginKeyCredentials(s, config, other.ghii), 'a cancelled key signs nobody in first').toBeNull();
  });
});

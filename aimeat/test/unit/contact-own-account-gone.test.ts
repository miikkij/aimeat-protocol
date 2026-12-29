/**
 * @file test/unit/contact-own-account-gone.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A block or an acceptance that is under way while the person's own account is erased stores
 *   no contact row under the erased name, on both storage providers: the next holder of the name starts
 *   with an empty list (services/contact/block.ts, accept.ts). What a person who is there does stays as it was.
 * @usage cd aimeat && pnpm exec vitest run test/unit/contact-own-account-gone.test.ts
 *   cd aimeat && node --env-file=.env.test.postgres-kysely --import tsx scripts/test-unit-postgres.ts test/unit/contact-own-account-gone.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 92).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, NODE, now, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { acceptContact } from '../../src/services/contact/accept.js';
import { blockContact } from '../../src/services/contact/block.js';

requirePostgresWhenAsked('contact-own-account-gone');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE };

beforeAll(async () => {
  setThisNodeId(NODE);
  for (const n of names) { const k = await generateKeyPair(); await storageOf(n).setNodeKey(k.publicKey, k.privateKey); }
});

const register = async (s: TestStorage, name: string): Promise<void> => {
  const at = now();
  await s.createOwner({ name, displayName: 'Dave', publicKey: 'pk2', roles: ['owner'], createdAt: at });
  await s.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: 'Dave', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
};
/** The outcome of an act: its result, or the code of the error it ended with. */
const outcome = <T>(act: Promise<T>) => act.then(r => r as unknown, (e: { code?: string }) => ({ ok: false, code: e.code }));

/** Run `act` for alice and erase her account after the read that decides it; then somebody else takes the name. */
async function whileErased(s: TestStorage, alice: string, act: () => Promise<unknown>, next: boolean): Promise<unknown> {
  const held = holdFirst(s, 'getContact', 'after', a => a[0] === `${alice}@${NODE}`);
  const doing = outcome(act());
  await held.began;
  await eraseOwner(s, NODE, alice, config);
  if (next) await register(s, alice);
  held.release();
  const answer = await doing;
  held.restore();
  return answer;
}

describe.each(names)('%s', (which) => {
  it.each([false, true])('a block under way when the account is erased stores nothing (name taken again: %s)', async (next) => {
    const s = storageOf(which); const p = await people(s);
    const answer = await whileErased(s, p.alice, () => blockContact({ storage: s, config }, p.aliceGhii, p.bobGhii), next);
    expect(await s.listContacts(p.aliceGhii)).toEqual([]);
    expect(answer).toMatchObject({ ok: false, code: 'ACCOUNT_GONE' });
  });

  it.each([false, true])('the end of a block under way when the account is erased stores nothing (name taken again: %s)', async (next) => {
    const s = storageOf(which); const p = await people(s);
    await s.setContactState(p.aliceGhii, p.bobGhii, 'blocked');
    const answer = await whileErased(s, p.alice, () => acceptContact({ storage: s, config }, p.aliceGhii, p.bobGhii), next);
    expect(await s.listContacts(p.aliceGhii)).toEqual([]);
    expect(answer).toMatchObject({ ok: false, code: 'ACCOUNT_GONE' });
  });

  it('an account erased between the two writes that end a block stores nothing after it', async () => {
    const s = storageOf(which); const p = await people(s);
    await s.setContactState(p.aliceGhii, p.bobGhii, 'blocked');
    const held = holdFirst(s, 'settleContactState', 'before', a => a[0] === p.aliceGhii);
    const accepting = outcome(acceptContact({ storage: s, config }, p.aliceGhii, p.bobGhii));
    await held.began;
    await eraseOwner(s, NODE, p.alice, config);
    held.release();
    expect(await accepting).toMatchObject({ ok: false });
    held.restore();
    expect(await s.listContacts(p.aliceGhii)).toEqual([]);
  });

  it('USE KEPT: a sender is blocked before any contact, after one, and when their account is gone', async () => {
    const s = storageOf(which); const p = await people(s);
    const block = (who: string) => blockContact({ storage: s, config }, p.aliceGhii, who);
    expect(await block(p.bob)).toMatchObject({ ok: true, contact: { contactId: p.bobGhii, state: 'blocked' } });
    await s.setContactState(p.aliceGhii, p.bobGhii, 'accepted');
    await eraseOwner(s, NODE, p.bob, config);
    await s.setContactState(p.aliceGhii, p.bobGhii, 'accepted');
    expect(await block(p.bobGhii)).toMatchObject({ ok: true, contact: { state: 'blocked' } });
    expect(await block('erin@other-node')).toMatchObject({ ok: true, contact: { state: 'blocked' } });
  });

  it('USE KEPT: a block goes on when the blocked account is erased at the same moment', async () => {
    const s = storageOf(which); const p = await people(s);
    const held = holdFirst(s, 'listContacts', 'after', a => a[0] === p.aliceGhii);
    const blocking = outcome(blockContact({ storage: s, config }, p.aliceGhii, p.bobGhii));
    await held.began;
    await eraseOwner(s, NODE, p.bob, config);
    held.release();
    expect(await blocking).toMatchObject({ ok: true, contact: { state: 'blocked' } });
    held.restore();
  });

  it('USE KEPT: a block is ended by accepting the sender', async () => {
    const s = storageOf(which); const p = await people(s);
    await blockContact({ storage: s, config }, p.aliceGhii, p.bobGhii);
    expect(await acceptContact({ storage: s, config }, p.aliceGhii, p.bobGhii)).toMatchObject({ ok: true, contact: { state: 'accepted' } });
  });
});

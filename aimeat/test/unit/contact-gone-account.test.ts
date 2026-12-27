/**
 * @file test/unit/contact-gone-account.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A name no account holds is not accepted as a contact, on both storage providers (security
 *   review, item E2): a request or a block whose account was erased, and an agent that was removed. The
 *   next holder of the name is asked about. A person who is there is accepted, saved and unblocked as before,
 *   and so is an identity of another node.
 * @usage cd aimeat && pnpm exec vitest run test/unit/contact-gone-account.test.ts
 * @version-history
 *   2026-12-25 — A name that an unfinished erasure keeps reserved holds no account either (change-prover).
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, NODE, now, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { reserveErasedName } from '../../src/services/owner/erasure-pending.js';
import { sendDirectMessage } from '../../src/services/message/send.js';
import { addContact } from '../../src/services/contact/contacts.js';
import { acceptContact } from '../../src/services/contact/accept.js';

requirePostgresWhenAsked('contact-gone-account');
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
const send = (s: TestStorage, from: string, to: string) =>
  sendDirectMessage({ config, storage: s, peers: new Map() }, { senderGhii: from, recipientGhii: to, body: 'Hi.', sendLimit: 'exempt' });
const accept = (s: TestStorage, owner: string, contact: string) => acceptContact({ storage: s, config }, owner, contact);
const save = (s: TestStorage, owner: string, contact: string) =>
  addContact(s, config, owner, { contact_id: contact }).then(() => 'saved', (e: { statusCode?: number; code: string }) => e.code);
const stateOf = async (s: TestStorage, owner: string, contact: string) => (await s.getContact(owner, contact))?.state;

describe.each(names)('%s', (which) => {
  it('use kept: a waiting request is accepted, and a block is ended by the same act', async () => {
    const s = storageOf(which); const p = await people(s);
    expect(await send(s, p.bobGhii, p.aliceGhii)).toMatchObject({ ok: true, awaitingApproval: true });
    expect(await accept(s, p.aliceGhii, p.bobGhii)).toMatchObject({ ok: true, contact: { state: 'accepted', origin: 'message' } });
    await s.setContactState(p.aliceGhii, p.bobGhii, 'blocked');
    expect(await accept(s, p.aliceGhii, p.bobGhii)).toMatchObject({ ok: true, contact: { state: 'accepted' } });
    expect(await save(s, p.aliceGhii, p.bobGhii)).toBe('saved');
    expect(await accept(s, p.aliceGhii, `nobody@${NODE}`)).toMatchObject({ ok: false, code: 'NOT_FOUND' });
  });

  it('use kept: an identity of another node is accepted without asking whether it exists', async () => {
    const s = storageOf(which); const p = await people(s);
    await s.setContactState(p.aliceGhii, 'erin@other-node', 'pending');
    expect(await accept(s, p.aliceGhii, 'erin@other-node')).toMatchObject({ ok: true, contact: { state: 'accepted' } });
  });

  it.each(['pending', 'blocked'] as const)('a %s contact whose account was erased is neither accepted nor saved, and stays so for the next holder of the name', async (state) => {
    const s = storageOf(which); const p = await people(s);
    await s.setContactState(p.aliceGhii, p.bobGhii, state);
    await eraseOwner(s, NODE, p.bob, config);
    expect(await accept(s, p.aliceGhii, p.bobGhii)).toMatchObject({ ok: false, status: 404, code: 'CONTACT_NOT_FOUND' });
    expect(['OWNER_NOT_FOUND', 'BLOCKED']).toContain(await save(s, p.aliceGhii, p.bobGhii));
    expect(await stateOf(s, p.aliceGhii, p.bobGhii)).toBe(state);
    await register(s, p.bob);
    if (state === 'pending') expect(await send(s, p.bobGhii, p.aliceGhii)).toMatchObject({ ok: true, awaitingApproval: true });
  });

  it('a request of an erased account is not accepted for the next holder of the name, whose own request is', async () => {
    const s = storageOf(which); const p = await people(s);
    await send(s, p.bobGhii, p.aliceGhii);
    await eraseOwner(s, NODE, p.bob, config);
    await new Promise(r => setTimeout(r, 5));
    await register(s, p.bob);
    expect(await accept(s, p.aliceGhii, p.bobGhii)).toMatchObject({ ok: false, code: 'CONTACT_NOT_FOUND' });
    expect(await stateOf(s, p.aliceGhii, p.bobGhii)).toBe('pending');
    await send(s, p.bobGhii, p.aliceGhii);
    expect(await accept(s, p.aliceGhii, p.bobGhii)).toMatchObject({ ok: true, contact: { state: 'accepted' } });
  });

  it.each(['pending', 'blocked', 'none'] as const)('a name an unfinished erasure keeps reserved, state %s: neither accepted nor saved', async (state) => {
    const s = storageOf(which); const p = await people(s);
    if (state !== 'none') await s.setContactState(p.aliceGhii, p.bobGhii, state);
    await eraseOwner(s, NODE, p.bob, config);
    await reserveErasedName(s, NODE, { name: p.bob, agents: [], pseudonym: 'x', steps: ['step'], at: now() });
    if (state !== 'none') expect(await accept(s, p.aliceGhii, p.bobGhii)).toMatchObject({ ok: false, code: 'CONTACT_NOT_FOUND' });
    // The codes the address book already answers: a block is named first, then a name nobody holds.
    expect(await save(s, p.aliceGhii, p.bobGhii)).toBe(state === 'blocked' ? 'BLOCKED' : 'OWNER_NOT_FOUND');
    expect(await stateOf(s, p.aliceGhii, p.bobGhii)).not.toBe('accepted');
  });

  it('an agent that was removed is not accepted; one that is there is', async () => {
    const s = storageOf(which); const p = await people(s);
    for (const agent of [p.star, p.scout]) await s.setContactState(p.bobGhii, agent, 'pending');
    expect(await accept(s, p.bobGhii, p.star)).toMatchObject({ ok: true });
    await s.deleteAgent(p.scout);
    expect(await accept(s, p.bobGhii, p.scout)).toMatchObject({ ok: false, code: 'CONTACT_NOT_FOUND' });
    expect(await save(s, p.bobGhii, p.scout)).toBe('CONTACT_NOT_FOUND');
  });

  it.each(['pending', 'blocked'] as const)('an account erased while a %s contact is being accepted: nobody is accepted, and the state is as it was', async (state) => {
    const s = storageOf(which); const p = await people(s);
    await s.setContactState(p.aliceGhii, p.bobGhii, state);
    const held = holdFirst(s, 'settleContactState', 'before', a => a[0] === p.aliceGhii && a[1] === p.bobGhii);
    const accepting = accept(s, p.aliceGhii, p.bobGhii);
    await held.began;
    await eraseOwner(s, NODE, p.bob, config);
    await register(s, p.bob);
    held.release();
    expect(await accepting).toMatchObject({ ok: false, code: 'CONTACT_NOT_FOUND' });
    held.restore();
    expect(await stateOf(s, p.aliceGhii, p.bobGhii)).toBe(state);
  });
});

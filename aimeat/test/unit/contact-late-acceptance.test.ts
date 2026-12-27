/**
 * @file test/unit/contact-late-acceptance.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A late acceptance of an erased person, on both storage providers
 *   (security review, items 51.4a and 51.4b): the person a message goes to, or who is saved to an address
 *   book, is erased before the acceptance of them is stored. The next holder of the name is not accepted.
 * @usage cd aimeat && pnpm exec vitest run test/unit/contact-late-acceptance.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, NODE, now, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { sendDirectMessage } from '../../src/services/message/send.js';
import { addContact } from '../../src/services/contact/contacts.js';

requirePostgresWhenAsked('contact-late-acceptance');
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

describe.each(names)('%s', (which) => {
  it('use kept: an acceptance stored before the erasure goes with it, and the next holder is asked about', async () => {
    const s = storageOf(which); const p = await people(s);
    await send(s, p.aliceGhii, p.bobGhii);
    await eraseOwner(s, NODE, p.bob, config); await register(s, p.bob);
    expect((await s.getContact(p.aliceGhii, p.bobGhii))?.state).not.toBe('accepted');
    expect(await send(s, p.bobGhii, p.aliceGhii)).toMatchObject({ ok: true, awaitingApproval: true });
  });

  it('a message whose recipient is erased before the sender\'s acceptance is stored: the next holder of the name is not accepted', async () => {
    const s = storageOf(which); const p = await people(s);
    const held = holdFirst(s, 'settleContactState', 'before', a => a[0] === p.aliceGhii && a[1] === p.bobGhii);
    const sending = send(s, p.aliceGhii, p.bobGhii);
    await held.began;
    await eraseOwner(s, NODE, p.bob, config);
    held.release();
    expect(await sending).toMatchObject({ ok: false, code: 'RECIPIENT_NOT_FOUND' });
    held.restore();
    await register(s, p.bob);
    expect.soft((await s.getContact(p.aliceGhii, p.bobGhii))?.state).not.toBe('accepted');
    expect(await send(s, p.bobGhii, p.aliceGhii)).toMatchObject({ ok: true, awaitingApproval: true });
  });

  it('an identity erased before it is saved to an address book: the next holder of the name is not accepted', async () => {
    const s = storageOf(which); const p = await people(s);
    const held = holdFirst(s, 'settleContactState', 'before', a => a[0] === p.aliceGhii && a[1] === p.bobGhii);
    const saving = addContact(s, config, p.aliceGhii, { contact_id: p.bobGhii }).then(() => 'saved', (e: { code: string }) => e.code);
    await held.began;
    await eraseOwner(s, NODE, p.bob, config);
    held.release(); await saving; held.restore();
    await register(s, p.bob);
    expect.soft((await s.getContact(p.aliceGhii, p.bobGhii))?.state).not.toBe('accepted');
    expect(await send(s, p.bobGhii, p.aliceGhii)).toMatchObject({ ok: true, awaitingApproval: true });
  });
});

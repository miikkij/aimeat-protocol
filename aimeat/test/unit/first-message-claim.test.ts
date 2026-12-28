/**
 * @file test/unit/first-message-claim.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description With messages.one_until_accepted on, the one place a message has with a person who has not
 *   accepted its sender belongs to a message that was stored (services/message/account-limits.ts). A send or a
 *   delivery that fails before the store leaves the place free, and a delivery another node repeats under the
 *   same id arrives.
 * @usage pnpm exec vitest run test/unit/first-message-claim.test.ts
 *   PostgreSQL too: node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/first-message-claim.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-28 — A message that was stored and then deleted does not give its place back; both providers.
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 85, D-4). Red on the source before the fix: the
 *     repeated delivery, the next message after a failed delivery and the next message after a failed send
 *     were refused with AWAITING_ACCEPTANCE.
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, now, NODE, type TestStorage } from './erasure-test-kit.js';
import { loadConfig } from '../../src/config.js';
import { accountMark } from '../../src/services/account/mark.js';
import { sendDirectMessage } from '../../src/services/message/send.js';
import { deleteOwnerMessage } from '../../src/services/message/direct-message-delete.js';
import { claimFirstMessage } from '../../src/services/message/account-limits.js';
import { receiveFederatedMessage, type FederatedWireMessage } from '../../src/services/message/federated-intake.js';
import type { DeliveryCtx } from '../../src/services/message-delivery/delivery.js';

requirePostgresWhenAsked('first-message-claim');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const PEER = 'peer-node-x';
const ctxOf = (s: TestStorage): DeliveryCtx =>
  ({ config: { ...loadConfig().config, nodeId: NODE, messagesOneUntilAccepted: true }, storage: s, peers: new Map() }) as unknown as DeliveryCtx;

async function person(s: TestStorage, base: string): Promise<string> {
  const name = `${base}${randomUUID().slice(0, 8)}`;
  const ghii = `${name}@${NODE}`;
  const at = now();
  await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
  await s.createGHII({ ghii, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  return ghii;
}

const arrive = (s: TestStorage, message: { id: string; senderGhii: string; recipientGhii: string; body?: string }) =>
  receiveFederatedMessage(ctxOf(s), {
    sourceNode: PEER, peer: { nodeId: PEER, status: 'active' },
    message: { body: 'Hello', createdAt: now(), ...message } as FederatedWireMessage,
  });

/** The same storage, whose store of a row in this mailbox fails the first time. */
function failingOnce(s: TestStorage, mailbox: string): TestStorage {
  let failed = false;
  return new Proxy(s, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target) as unknown;
      if (prop === 'createDirectMessage') {
        return async (...args: Parameters<TestStorage['createDirectMessage']>) => {
          if (!failed && args[0].ownerGhii === mailbox) { failed = true; throw new Error('the database went away'); }
          return target.createDirectMessage(...args);
        };
      }
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}

describe.each(names)('a delivery from another node that fails before the message is stored (%s)', name => {
  it('arrives when the node repeats it under the same id', async () => {
    const s = storageOf(name);
    const bob = await person(s, 'bob');
    const message = { id: randomUUID(), senderGhii: `alice@${PEER}`, recipientGhii: bob };
    const flaky = failingOnce(s, bob);
    await expect(arrive(flaky, message)).rejects.toThrow('the database went away');

    expect((await arrive(flaky, message)).status).toBe(200);
    expect((await s.getDirectMessage(message.id, bob))?.body).toBe('Hello');
    expect((await s.getContact(bob, message.senderGhii))?.state).toBe('pending');
  });

  it('leaves the place free for the next message when the node gives up', async () => {
    const s = storageOf(name);
    const bob = await person(s, 'bob');
    const senderGhii = `alice@${PEER}`;
    const flaky = failingOnce(s, bob);
    await expect(arrive(flaky, { id: randomUUID(), senderGhii, recipientGhii: bob })).rejects.toThrow();

    const next = { id: randomUUID(), senderGhii, recipientGhii: bob };
    expect((await arrive(flaky, next)).status).toBe(200);
    expect(await s.getDirectMessage(next.id, bob)).toBeTruthy();
  });

  it('arrives also when the node stopped between the claim and the store', async () => {
    const s = storageOf(name);
    const bob = await person(s, 'bob');
    const message = { id: randomUUID(), senderGhii: `alice@${PEER}`, recipientGhii: bob };
    expect(await claimFirstMessage(ctxOf(s), {
      senderGhii: message.senderGhii, recipientGhii: bob, messageId: message.id,
      marks: { mailbox: await accountMark(s, bob), sender: null },
    })).toBe('go');

    expect((await arrive(s, message)).status).toBe(200);
    expect(await s.getDirectMessage(message.id, bob)).toBeTruthy();
  });

  it('is still one message: the next one waits until the person accepts, and a repeat stores nothing twice', async () => {
    const s = storageOf(name);
    const bob = await person(s, 'bob');
    const senderGhii = `alice@${PEER}`;
    const first = { id: randomUUID(), senderGhii, recipientGhii: bob };
    expect((await arrive(s, first)).status).toBe(200);
    expect((await arrive(s, first)).status).toBe(200);
    const second = { id: randomUUID(), senderGhii, recipientGhii: bob };
    const refused = await arrive(s, second);
    expect(refused.status).toBe(409);
    expect((refused.body as { error: { code: string } }).error.code).toBe('AWAITING_ACCEPTANCE');
    expect(await s.getDirectMessage(second.id, bob)).toBeFalsy();

    await s.setContactState(bob, senderGhii, 'accepted');
    expect((await arrive(s, second)).status).toBe(200);
  });
});

describe.each(names)('a first message that was stored and that the person deleted (%s)', name => {
  // Red before v1.1.0 of the fix: the repeat under the same id stored its new text.
  it('does not give its place back: a new text under its id is refused like any other', async () => {
    const s = storageOf(name);
    const bob = await person(s, 'bob');
    const senderGhii = `alice@${PEER}`;
    const flaky = failingOnce(s, bob);
    const first = { id: randomUUID(), senderGhii, recipientGhii: bob };
    // The store fails once, the repeat arrives, and a repeat of the stored message stores nothing more.
    await expect(arrive(flaky, first)).rejects.toThrow('the database went away');
    expect((await arrive(flaky, first)).status).toBe(200);
    expect((await arrive(s, { ...first, body: 'Changed' })).status).toBe(200);
    expect((await s.getDirectMessage(first.id, bob))?.body).toBe('Hello');

    expect(await deleteOwnerMessage(ctxOf(s), { owner: bob.split('@')[0]! }, first.id)).toBe(true);
    for (const id of [first.id, first.id, randomUUID()]) {
      expect((await arrive(s, { id, senderGhii, recipientGhii: bob, body: 'A second text' })).status).toBe(409);
      expect(await s.getDirectMessage(id, bob)).toBeFalsy();
    }
    expect(await s.getContact(bob, senderGhii)).toMatchObject({ state: 'pending', origin: 'message' });

    await s.setContactState(bob, senderGhii, 'accepted');
    expect((await arrive(s, { id: randomUUID(), senderGhii, recipientGhii: bob })).status).toBe(200);
  });
});

describe.each(names)('a send on this node that fails before the message is stored (%s)', name => {
  it('leaves the place free for the next message', async () => {
    const s = storageOf(name);
    const alice = await person(s, 'alice');
    const bob = await person(s, 'bob');
    const ctx = { ...ctxOf(s), storage: failingOnce(s, bob) };
    await expect(sendDirectMessage(ctx, { senderGhii: alice, recipientGhii: bob, body: 'One' })).rejects.toThrow('the database went away');
    expect(await s.getContact(bob, alice)).toBeFalsy();

    const next = await sendDirectMessage(ctx, { senderGhii: alice, recipientGhii: bob, body: 'Two' });
    expect(next).toMatchObject({ ok: true, awaitingApproval: true });

    // And that one waits: a third is refused until bob accepts.
    expect(await sendDirectMessage(ctx, { senderGhii: alice, recipientGhii: bob, body: 'Three' })).toMatchObject({ ok: false, code: 'AWAITING_ACCEPTANCE' });
    await s.setContactState(bob, alice, 'accepted');
    expect(await sendDirectMessage(ctx, { senderGhii: alice, recipientGhii: bob, body: 'Four' })).toMatchObject({ ok: true });
  });

  it('keeps an accepted contact when a later send fails', async () => {
    const s = storageOf(name);
    const alice = await person(s, 'alice');
    const bob = await person(s, 'bob');
    await s.setContactState(bob, alice, 'accepted');
    await expect(sendDirectMessage({ ...ctxOf(s), storage: failingOnce(s, bob) }, { senderGhii: alice, recipientGhii: bob, body: 'One' })).rejects.toThrow();
    expect((await s.getContact(bob, alice))?.state).toBe('accepted');
  });
});

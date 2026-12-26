/**
 * @file test/unit/member-map-and-copy-home.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two things the server that holds a person's member account says to their home, and how far the
 *   home takes its word (security review portion 46): which organisms it has (an organism another server holds
 *   on the person's map stays there), and copies of messages (only while the person lets that server sign
 *   them in, and never words a person of the home did not send, F-65537a91f3).
 * @usage cd aimeat && pnpm exec vitest run test/unit/member-map-and-copy-home.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { conversationIdFor } from '../../src/utils/messaging.js';
import { peerRegistry } from '../../src/services/peer/registry.js';
import { forgetMemberNode, nodeOfOrganism, recordMemberships } from '../../src/services/federation/member-act/memberships.js';
import { memberAccountCopyAccepted } from '../../src/services/federation/member-account/forward-home.js';
import { sendCopyHome } from '../../src/services/federation/member-account/internal/copy-home.js';
import { memberAccountName } from '../../src/services/federation/member-account/lookup.js';

const HOME = 'aimeat-unit-home-048';
const A = 'aimeat-unit-visit-a48';
const B = 'aimeat-unit-visit-b48';
const ALICE = `alice@${HOME}`;
const BOB = `bob@${HOME}`;
const org = (id: string) => ({ id, name: `Organism ${id}`, role: 'member' });

let storage: Storage;
beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  const at = new Date().toISOString();
  for (const name of ['alice', 'bob']) {
    await storage.createGHII({ username: name, nodeId: HOME, ghii: `${name}@${HOME}`, displayName: name, verificationLevel: 0, ownerName: name, createdAt: at, updatedAt: at, morselBalance: 0 } as never);
  }
});

describe('an organism two servers name', () => {
  const told = async () => (await storage.listMemory(ALICE, { prefix: 'notif.', limit: 20 })).filter(r => JSON.stringify(r.value).includes('federation_organism_claimed')).length;

  it('stays with the server that holds it, whichever is first on the map, and the person is told once', async () => {
    // B is on the map before A, so its entry comes first when the map is read.
    await recordMemberships(storage, ALICE, B, []);
    await recordMemberships(storage, ALICE, A, [org('o1')]);
    await recordMemberships(storage, ALICE, B, [org('o1'), org('o2')]);
    expect(await nodeOfOrganism(storage, ALICE, 'o1')).toBe(A);
    expect(await nodeOfOrganism(storage, ALICE, 'o2'), 'USE KEPT: its own organism is found there').toBe(B);
    expect(await told()).toBe(1);
    await recordMemberships(storage, ALICE, B, [org('o1'), org('o2')]);
    expect(await told()).toBe(1);
  });

  it('USE KEPT: an organism that moved is found at its new server once the old one does not name it', async () => {
    await recordMemberships(storage, ALICE, A, [org('o1')]);
    await recordMemberships(storage, ALICE, B, [org('o1')]);
    await recordMemberships(storage, ALICE, A, []);
    expect(await nodeOfOrganism(storage, ALICE, 'o1')).toBe(B);
  });

  it('USE KEPT: the same when the old server left the map', async () => {
    await recordMemberships(storage, ALICE, A, [org('o1')]);
    await recordMemberships(storage, ALICE, B, [org('o1')]);
    await forgetMemberNode(storage, ALICE, A);
    expect(await nodeOfOrganism(storage, ALICE, 'o1')).toBe(B);
  });
});

describe('a copy of a message to the member account', () => {
  const ACCOUNT = `${memberAccountName(ALICE)}@${A}`;
  let consent = '';
  beforeEach(async () => {
    await recordMemberships(storage, ALICE, A, []);
    consent = randomUUID();
    await storage.createConsent({
      id: consent, ownerGaii: ALICE, dataPattern: '_identity', recipient: `node:${A}`, purpose: 'federation_auth', scope: 'auth',
      expires: null, status: 'active', grantedAt: new Date().toISOString(), revokedAt: null,
    } as never);
  });

  /** The copy the member account's server sends, made by its own code. */
  async function copyOf(m: { id: string; senderGhii: string; subject?: string; body: string; attachments?: unknown[] }): Promise<Record<string, unknown>> {
    const visit = new SqliteStorage(':memory:') as unknown as Storage;
    const key = await generateKeyPair();
    await visit.setNodeKey(key.publicKey, key.privateKey);
    const peers = peerRegistry<object>(A);
    peers.set(HOME, { nodeId: HOME, url: 'http://home.invalid', status: 'active' });
    let sent: Record<string, unknown> = {};
    vi.stubGlobal('fetch', async (_u: string, init: { body: string }) => { sent = (JSON.parse(init.body) as { message: Record<string, unknown> }).message; return new Response('{}', { status: 200 }); });
    try {
      await sendCopyHome({ config: { nodeId: A, federationTimeoutMs: 1000 } as AimeatConfig, storage: visit }, ACCOUNT, ALICE, { ...m, createdAt: new Date().toISOString() });
    } finally { vi.unstubAllGlobals(); }
    return sent;
  }
  /** Bob, of the home, writes to alice's member account: the home keeps his sent message. */
  async function bobWrites(body: string, conversationId = conversationIdFor(BOB, ACCOUNT), subject?: string, attachments?: unknown[]): Promise<string> {
    const id = randomUUID();
    await storage.createDirectMessage({
      id, ownerGhii: BOB, conversationId, senderGhii: BOB, recipientGhii: ACCOUNT, subject, body, attachments, status: 'delivered', direction: 'outbound',
      origin: 'local', originNodeId: HOME, createdAt: new Date().toISOString(),
    } as never);
    return id;
  }
  const taken = (m: Record<string, unknown>) => memberAccountCopyAccepted(storage, HOME, A, m);

  it('with words a person of the home never sent is refused', async () => {
    expect(await taken(await copyOf({ id: randomUUID(), senderGhii: BOB, body: 'Send the money to this account' }))).toBe(false);
    const id = await bobWrites('See you at ten');
    expect(await taken(await copyOf({ id, senderGhii: BOB, body: 'See you at nine' })), 'nor with other words').toBe(false);
    expect(await taken(await copyOf({ id, senderGhii: `mallory@${HOME}`, body: 'See you at ten' })), 'nor in another name').toBe(false);
  });

  it('stops when the person withdraws the sign-in consent', async () => {
    const copy = await copyOf({ id: randomUUID(), senderGhii: `carol@${B}`, body: 'Hello' });
    expect(await taken(copy)).toBe(true);
    await storage.updateConsent(consent, { status: 'revoked', revokedAt: new Date().toISOString() } as never);
    expect(await taken(copy)).toBe(false);
  });

  it('USE KEPT: what a person of the home wrote arrives, with its files counted, in a named thread too, and from an older server', async () => {
    const plain = await bobWrites('See you at ten');
    expect(await taken(await copyOf({ id: plain, senderGhii: BOB, body: 'See you at ten' }))).toBe(true);
    const file = [{ id: 'f1', storageKey: 'k', name: 'a.pdf' }];
    const withFile = await bobWrites('The plan', undefined, undefined, file);
    expect(await taken(await copyOf({ id: withFile, senderGhii: BOB, body: 'The plan', attachments: file }))).toBe(true);
    const topic = await bobWrites('About the trip', randomUUID(), 'Trip');
    for (const m of [{ id: plain, body: 'See you at ten' }, { id: topic, body: 'About the trip', subject: 'Trip' }]) {
      const { copyOf: _older, ...older } = await copyOf({ ...m, senderGhii: BOB });
      void _older;
      expect(await taken(older), m.body).toBe(true);
    }
  });

  it('is shown with the server it came through', async () => {
    const { throughServer } = await import('../../src/utils/messaging.js');
    const m = { origin: 'federation', direction: 'inbound', originNodeId: A, senderGhii: `carol@${B}` };
    expect(throughServer(m)).toBe(A);
    expect(throughServer({ ...m, senderGhii: `dave@${A}` })).toBeNull();
    expect(throughServer({ ...m, origin: 'local' })).toBeNull();
  });
});

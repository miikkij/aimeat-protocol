/**
 * @file test/unit/prover-fr-support-reply-thread.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The support server was away and is back, and this node has not asked it yet: it is still
 *   `offline` (or `degraded`) in the peer list. It still answers support here (services/message/alias.ts
 *   resolveSupportRoute) and its signed message is taken (services/federation-record/peer-gate.ts gatePeer). Its
 *   operator's reply lands in the ticket the person opened, as services/message/internal/thread-binding.ts says:
 *   "A reply from that node lands in the ticket a person here opened with support@<that node>".
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/prover-fr-support-reply-thread.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (change-prover, security review portion 46, fix group FR).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { deriveTierFlags } from '../../src/services/federation-record/tiers.js';
import { gatePeer } from '../../src/services/federation-record/peer-gate.js';
import { resolveGroupTarget } from '../../src/services/message/alias.js';
import { sendDirectMessage } from '../../src/services/message/send.js';
import { receiveFederatedMessage } from '../../src/services/message/federated-intake.js';

const NODE = 'aimeat-frt-here';
const VENDOR = 'aimeat-frt-vendor';
let storage: Storage;
const config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;
const peers = new Map<string, PeerInfo>();

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  const kp = await generateKeyPair();
  await storage.setNodeKey(kp.publicKey, kp.privateKey);
  for (const name of ['active', 'degraded', 'offline'].map(s => `bob-${s}`)) {
    const at = new Date().toISOString();
    await storage.createOwner({ name, displayName: name, publicKey: kp.publicKey, roles: ['owner'], createdAt: at });
  }
}, 60_000);
afterAll(async () => { await (storage as unknown as { close?: () => void | Promise<void> }).close?.(); });

describe('a reply of the support server to a ticket opened here', () => {
  for (const status of ['active', 'degraded', 'offline']) {
    it(`lands in the ticket when that server is ${status} in the peer list`, async () => {
      const now = new Date().toISOString();
      // The ticket was sent while the server was away, so nothing is asked over the network here.
      const peer = { nodeId: VENDOR, url: 'http://127.0.0.1:9', publicKey: 'k', status: 'offline', addedAt: now, lastSeen: now, ...deriveTierFlags('contact'), tier: 'contact', supportUpstream: true } as unknown as PeerInfo;
      peers.set(VENDOR, peer);
      const person = `bob-${status}@${NODE}`;
      const ctx = { config, storage, peers };
      const target = await resolveGroupTarget(ctx, config, person, { to: 'support@operators', subject: 'Help' });
      if (target.kind !== 'redirect') throw new Error(`not redirected: ${JSON.stringify(target)}`);
      const sent = await sendDirectMessage(ctx, { senderGhii: person, recipientGhii: target.to, body: 'It does not start.', conversationId: target.conversationId, subject: target.subject } as never);
      expect(sent.ok, JSON.stringify(sent)).toBe(true);

      peer.status = status as never;
      const gate = gatePeer(peers, VENDOR, 'allowMessaging');
      if (!gate.ok) throw new Error(`the message was refused: ${gate.code}`);
      const id = randomUUID();
      const answer = await receiveFederatedMessage({ config, storage, peers }, {
        sourceNode: VENDOR, peer: gate.peer,
        message: { id, conversationId: target.conversationId, senderGhii: `olive@${VENDOR}`, recipientGhii: person, deliveryGhii: person, body: 'Try again now.', createdAt: new Date().toISOString() } as never,
      });
      expect(answer.status, JSON.stringify(answer)).toBeLessThan(300);
      const got = await storage.getDirectMessage(id, person);
      expect(got?.body).toBe('Try again now.');
      expect(got?.conversationId === target.conversationId ? 'the ticket' : 'another thread').toBe('the ticket');
    });
  }
});

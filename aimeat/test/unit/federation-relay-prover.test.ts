/**
 * @file test/unit/federation-relay-prover.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Change-prover candidate for federation phase 5.1 (services/federation/network/relay-receive.ts):
 *   a node whose operator suspended its direct link with another member still takes that member's
 *   messages when they come through the network's hub. The direct route (POST /v1/federation/message,
 *   gatePeer 'allowMessaging') refuses a peer that is not active.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-relay-prover.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-15 — The prover's question held too: a linked node is held to the key pinned on the link, and a
 *     linked node with messaging on still gets through.
 *   v1.0.0 — 2026-12-15 — Initial (change-prover run).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { encryptionBundle } from '../../src/auth/node-enc-key.js';
import type { Membership } from '../../src/services/federation/network/store.js';
import { saveMembership } from '../../src/services/federation/network/store.js';
import { MEMBERSHIP_KIND, RULES_KIND, defaultRoles, signDocument, type MembershipCredential, type NetworkRules } from '../../src/services/federation/network/documents.js';
import { buildEnvelope } from '../../src/services/federation/network/internal/relay-envelope.js';
import { receiveRelayed } from '../../src/services/federation/network/relay-receive.js';
import { gatePeer } from '../../src/services/federation/peer-gate.js';
import type { PeerInfo } from '../../src/services/federation.js';
import type { AimeatConfig } from '../../src/config.js';

const tag = `${process.pid}`;
const paths = { hub: `./test/.relay-prover-hub-${tag}.db`, r: `./test/.relay-prover-r-${tag}.db`, s: `./test/.relay-prover-s-${tag}.db` };
const HUB = 'aimeat-relayprover-hub';
const R = 'aimeat-relayprover-r';
const S = 'aimeat-relayprover-s';
const NET = 'relaynet';
let hub: Storage; let r: Storage; let s: Storage;
let rPriv = ''; let sPub = ''; let hubPub = '';
let mS: Membership;

async function storageWithKey(path: string): Promise<{ st: Storage; pub: string; priv: string }> {
  const st = await createStorage({ provider: 'sqlite', sqlitePath: path });
  const kp = await generateKeyPair();
  await st.setNodeKey(kp.publicKey, kp.privateKey);
  return { st, pub: kp.publicKey, priv: kp.privateKey };
}

async function membershipOf(node: string, pub: string, rules: NetworkRules): Promise<Membership> {
  const expires = new Date(Date.now() + 86_400_000).toISOString();
  const doc: MembershipCredential = {
    kind: MEMBERSHIP_KIND, network: NET, hub: HUB, node_id: node, node_url: `https://${node}.test`, public_key: pub,
    role: 'sisainen', tags: [], serial: `serial-${node}`, rules_version: 1, issued_at: new Date().toISOString(), expires_at: expires,
  };
  return {
    network: NET, hub: HUB, hubUrl: 'https://hub.test', hubPublicKey: hubPub, role: 'sisainen', serial: doc.serial, expiresAt: expires,
    credential: (await signDocument(hub, doc))!, rulesVersion: 1, rules: (await signDocument(hub, rules))!, revocationsVersion: 0,
    joinedAt: new Date().toISOString(),
  };
}

beforeAll(async () => {
  const h = await storageWithKey(paths.hub); hub = h.st; hubPub = h.pub;
  const rr = await storageWithKey(paths.r); r = rr.st; rPriv = rr.priv;
  const ss = await storageWithKey(paths.s); s = ss.st; sPub = ss.pub;
  const rules: NetworkRules = { kind: RULES_KIND, network: NET, hub: HUB, hub_url: 'https://hub.test', name: 'Relay', version: 1, issued_at: new Date().toISOString(), roles: defaultRoles() };
  await saveMembership(r, await membershipOf(R, rr.pub, rules));
  mS = await membershipOf(S, sPub, rules);
  await r.createOwner({ name: 'bob', displayName: 'bob', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
}, 60_000);

afterAll(async () => {
  for (const st of [hub, r, s]) await (st as unknown as { close?: () => void | Promise<void> })?.close?.();
  for (const p of Object.values(paths)) for (const x of ['', '-wal', '-shm']) if (existsSync(p + x)) { try { rmSync(p + x); } catch { /* scratch */ } }
});

async function relayedMessage(text: string) {
  const bundle = await encryptionBundle(R, rPriv);
  const message = {
    id: randomUUID(), senderGhii: `alice@${S}`, recipientGhii: `bob@${R}`, body: text, subject: null,
    conversationId: randomUUID(), createdAt: new Date().toISOString(),
  };
  const envelope = await buildEnvelope(s, S, { membership: mS, type: 'message', toNode: R, toBundle: bundle, payload: { message } });
  return { envelope, id: message.id };
}

const config = { nodeId: R, baseUrl: 'https://r.test', federationTimeoutMs: 1000 } as unknown as AimeatConfig;

describe('a relayed message from a member this node also links to directly', () => {
  it('control: with no direct link, the relayed message lands', async () => {
    const { envelope, id } = await relayedMessage('no link');
    const out = await receiveRelayed({ config, storage: r, peers: new Map() }, envelope);
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(!!(await r.getDirectMessage(id, `bob@${R}`))).toBe(true);
  });

  it('is refused as the direct route refuses it', async () => {
    const row = {
      nodeId: S, url: `https://${S}.test`, publicKey: sPub, status: 'suspended', addedAt: new Date().toISOString(),
      lastSeen: new Date().toISOString(), allowMessaging: true, tier: 'member',
    } as unknown as PeerInfo;
    const peers = new Map<string, PeerInfo>([[S, row]]);
    await r.saveFederationPeer(row);
    // The direct route's answer for this peer (routes/federation-sync/messaging.ts, peerDoor 'allowMessaging').
    expect(gatePeer(peers, S, 'allowMessaging').ok).toBe(false);
    const { envelope, id } = await relayedMessage('after the operator suspended the link');
    const out = await receiveRelayed({ config, storage: r, peers }, envelope);
    const landed = !!(await r.getDirectMessage(id, `bob@${R}`));
    expect({ status: out.status, landed }).toEqual({ status: 403, landed: false });
  });

  it('a linked node is held to the key pinned on the link: a credential naming another key is refused', async () => {
    const other = await generateKeyPair();
    const row = {
      nodeId: S, url: `https://${S}.test`, publicKey: other.publicKey, status: 'active', addedAt: new Date().toISOString(),
      lastSeen: new Date().toISOString(), allowMessaging: true, tier: 'member',
    } as unknown as PeerInfo;
    const peers = new Map<string, PeerInfo>([[S, row]]);
    const { envelope, id } = await relayedMessage('the hub vouches for another key');
    const out = await receiveRelayed({ config, storage: r, peers }, envelope);
    const landed = !!(await r.getDirectMessage(id, `bob@${R}`));
    expect({ status: out.status, code: (out.body as { error?: { code?: string } }).error?.code, landed }).toEqual({ status: 403, code: 'KEY_MISMATCH', landed: false });
  });

  it('designed use: a linked node with messaging on and the same key still gets through the hub', async () => {
    const row = {
      nodeId: S, url: `https://${S}.test`, publicKey: sPub, status: 'active', addedAt: new Date().toISOString(),
      lastSeen: new Date().toISOString(), allowMessaging: true, tier: 'member',
    } as unknown as PeerInfo;
    const { envelope, id } = await relayedMessage('linked and the same key');
    const out = await receiveRelayed({ config, storage: r, peers: new Map([[S, row]]) }, envelope);
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(!!(await r.getDirectMessage(id, `bob@${R}`))).toBe(true);
  });
});

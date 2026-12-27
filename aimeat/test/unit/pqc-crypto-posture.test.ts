/**
 * @file test/unit/pqc-crypto-posture.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The post-quantum block of the security overview (services/security/internal/crypto-posture.ts).
 *
 *   WHAT THIS PINS (wish-ask-your-ai-whether-the-node-is-post-quantum-safe-crypto-sta).
 *   - The TLS probe tells a TLS edge that accepts X25519MLKEM768 from one that offers X25519 only,
 *     over real handshakes, and says nothing for an http base address. The edges here have a
 *     self-signed certificate, which does not hide the answer; an edge without TLS 1.3 refuses.
 *   - The block names both node keys, HS512 for the node's own tokens, the pinned and unpinned peers,
 *     and is `watch` with a sentence for an edge that refuses the group. A peer still on Ed25519 is a
 *     note and leaves the zone healthy: only the peer's own update changes it.
 *   - On both storage providers, countPeerPqPins counts the active peers and the pinned ones, and
 *     leaves an inactive peer out. PostgreSQL runs when DATABASE_URL is set, SQLite always.
 * @usage cd aimeat && pnpm exec vitest run test/unit/pqc-crypto-posture.test.ts
 * @version-history
 *   v1.2.0 — 2026-12-27 — An edge with TLS 1.2 alone, also one with an RSA key exchange, refuses the group.
 *   v1.1.0 — 2026-12-03 — A peer still on Ed25519 is a note, not watch.
 *   v1.0.0 — 2026-12-03 — Initial (wish-ask-your-ai-whether-the-node-is-post-quantum-safe-crypto-sta).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server, type TlsOptions } from 'node:tls';
import type { AddressInfo } from 'node:net';
import { rmSync, existsSync } from 'node:fs';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { FAKE_IDP } from '../helpers/fake-saml-idp.js';
import { probeHybridKeyExchange, buildPostQuantumPosture, type KeyExchangeProbe } from '../../src/services/security/internal/crypto-posture.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { deriveNodeMlDsaKey } from '../../src/auth/node-pq-key.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, FederationPeerRecord } from '../../src/storage/interface.js';

requirePostgresWhenAsked('pqc-crypto-posture');

const certPem = `-----BEGIN CERTIFICATE-----\n${FAKE_IDP.cert.match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`;
const servers: Server[] = [];

/** A TLS server that offers the given groups; answers its https base address. */
async function edge(groups: string, extra: TlsOptions = {}): Promise<string> {
  const s = createServer({ key: FAKE_IDP.key, cert: certPem, ecdhCurve: groups, ...extra }, (sock) => sock.end());
  await new Promise<void>(r => s.listen(0, '127.0.0.1', () => r()));
  servers.push(s);
  return `https://127.0.0.1:${(s.address() as AddressInfo).port}`;
}

afterAll(async () => {
  for (const s of servers) await new Promise<void>(r => s.close(() => r()));
});

describe('the TLS probe', () => {
  it('an edge that offers the hybrid group answers hybrid: true', async () => {
    const r = await probeHybridKeyExchange(await edge('X25519MLKEM768:X25519'));
    expect(r).toMatchObject({ hybrid: true, group: 'X25519MLKEM768', reason: 'accepted' });
  });

  it('an edge that offers X25519 only answers hybrid: false', async () => {
    const r = await probeHybridKeyExchange(await edge('X25519'));
    expect(r).toMatchObject({ hybrid: false, group: null, reason: 'refused' });
  });

  it('an edge with TLS 1.2 alone refuses, also when its key exchange is RSA and names no group', async () => {
    for (const extra of [{ maxVersion: 'TLSv1.2' }, { maxVersion: 'TLSv1.2', ciphers: 'AES128-GCM-SHA256' }] as TlsOptions[]) {
      const r = await probeHybridKeyExchange(await edge('X25519MLKEM768:X25519', extra));
      expect(r).toMatchObject({ hybrid: false, group: null, reason: 'refused' });
    }
  });

  it('an address that does not answer is unreachable, not refused', async () => {
    const base = await edge('X25519');
    await new Promise<void>(r => servers.pop()!.close(() => r()));
    expect(await probeHybridKeyExchange(base)).toMatchObject({ hybrid: null, reason: 'unreachable' });
  });

  it('an http base address is not asked', async () => {
    const r = await probeHybridKeyExchange('http://node.example.invalid');
    expect(r).toMatchObject({ hybrid: null, reason: 'not-https', detail: expect.stringMatching(/not https/) });
  });
});

describe('the post-quantum block', () => {
  const refused: KeyExchangeProbe = { host: 'example.org', hybrid: false, group: null, reason: 'refused', detail: 'alert 40', checked_at: '2026-12-03T00:00:00.000Z' };
  const accepted: KeyExchangeProbe = { ...refused, hybrid: true, group: 'X25519MLKEM768', reason: 'accepted', detail: null };

  it('names both keys and HS512, and is healthy with a hybrid edge and every peer pinned', async () => {
    const nodeKey = await generateKeyPair();
    const storage = { getNodeKey: async () => nodeKey, countPeerPqPins: async () => ({ federation: { active: 2, pinned: 2 }, genesis: { active: 0, pinned: 0 } }) };
    const pq = await buildPostQuantumPosture({ baseUrl: 'https://example.org' }, storage as never, async () => accepted);
    expect(pq.node_keys).toEqual([{ alg: 'Ed25519' }, { alg: 'ML-DSA-65', kid: deriveNodeMlDsaKey(nodeKey.privateKey).kid }]);
    expect(pq.own_tokens).toBe('HS512');
    expect(pq).toMatchObject({ zone: 'healthy', messages: [], notes: [], peers: { federation: { active: 2, pinned: 2, ed25519_only: 0 } } });
  });

  it('is watch, with a sentence, for an edge that refuses the group: the operator can change the edge', async () => {
    const storage = { getNodeKey: async () => generateKeyPair(), countPeerPqPins: async () => ({ federation: { active: 3, pinned: 1 }, genesis: { active: 1, pinned: 1 } }) };
    const pq = await buildPostQuantumPosture({ baseUrl: 'https://example.org' }, storage as never, async () => refused);
    expect(pq.zone).toBe('watch');
    expect(pq.messages).toHaveLength(1);
    expect(pq.messages[0]).toMatch(/X25519MLKEM768/);
    expect(pq.notes).toHaveLength(1);
    expect(pq.notes[0]).toMatch(/^2 active peer/);
  });

  it('a peer still on Ed25519 is information, not watch: only the peer\'s own update changes it', async () => {
    const storage = { getNodeKey: async () => generateKeyPair(), countPeerPqPins: async () => ({ federation: { active: 3, pinned: 0 }, genesis: { active: 0, pinned: 0 } }) };
    const pq = await buildPostQuantumPosture({ baseUrl: 'https://example.org' }, storage as never, async () => accepted);
    expect(pq.zone).toBe('healthy');
    expect(pq.messages).toEqual([]);
    expect(pq.notes).toHaveLength(1);
    expect(pq.notes[0]).toMatch(/^3 active peer.*nothing to do here/);
    expect(pq.peers.federation.ed25519_only).toBe(3);
  });
});

describe('countPeerPqPins, on both providers', () => {
  const SQLITE_PATH = `./test/.pqposture-${process.pid}.db`;
  const PG_URL = process.env.DATABASE_URL ?? '';
  const provs: Array<{ name: string; storage: Storage }> = [];

  beforeAll(async () => {
    provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
    if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
  }, 60_000);

  afterAll(async () => {
    for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const suffix of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + suffix)) rmSync(SQLITE_PATH + suffix);
  });

  const peer = (nodeId: string, extra: Partial<FederationPeerRecord>): FederationPeerRecord => {
    const now = new Date().toISOString();
    return {
      nodeId, url: `https://${nodeId}.example`, publicKey: `ed-${nodeId}`, status: 'active', addedAt: now, lastSeen: now,
      shareCatalogue: true, replicateMemory: true, allowRouting: true, allowMessaging: true, allowBroadcast: true,
      allowSettlement: true, peerMode: 'federation', allowFederatedAuth: false, federationAuthScopes: [], tier: 'member', ...extra,
    };
  };

  it('counts the active peers and the pinned ones; an inactive peer is left out', async () => {
    for (const { name, storage } of provs) {
      const before = await storage.countPeerPqPins();
      const tag = `${name}-${process.pid}`;
      await storage.saveFederationPeer(peer(`pqc-a-${tag}`, { pqPublicKey: 'k', pqPinnedAt: new Date().toISOString() }));
      await storage.saveFederationPeer(peer(`pqc-b-${tag}`, {}));
      await storage.saveFederationPeer(peer(`pqc-c-${tag}`, { status: 'depeering', pqPublicKey: 'k', pqPinnedAt: new Date().toISOString() }));
      const after = await storage.countPeerPqPins();
      expect(after.federation.active - before.federation.active, `${name}: active`).toBe(2);
      expect(after.federation.pinned - before.federation.pinned, `${name}: pinned`).toBe(1);
      for (const id of ['a', 'b', 'c']) await storage.deleteFederationPeer(`pqc-${id}-${tag}`);
    }
  });
});

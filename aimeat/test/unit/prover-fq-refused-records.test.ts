/**
 * @file test/unit/prover-fq-refused-records.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Records a peer refuses for good (its size limit or its number of records) do not keep the other records of
 *   this node from it: the scheduled rounds still send what the peer takes. The peer answers with its own intake checks.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fq-refused-records.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The peer: a node of this version with its own limits, answering with the checks of its replicate route. */
const at = { valueKb: 1024, maxRecords: 0, held: new Map<string, unknown>(), asked: 0 };
vi.mock('../../src/utils/peer-fetch.js', async () => {
  const { replicateBodyRefusal } = await import('../../src/services/federation/replica-intake.js');
  return {
    PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
    peerFetch: async (_url: string, init: { body?: string } = {}) => {
      at.asked++;
      const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>;
      const id = `${body.gaii} ${body.key}`;
      const refused = replicateBodyRefusal({ memoryMaxValueSizeKb: at.valueKb }, body)
        // replicaRoomRefusal: a new record past the maximum is refused, one that is here is renewed.
        ?? (at.maxRecords > 0 && !at.held.has(id) && at.held.size >= at.maxRecords ? { status: 413 } : null);
      if (!refused) at.held.set(id, body.value);
      return { ok: true, status: refused?.status ?? 200, headers: new Headers(), text: '', json: {} };
    },
  };
});
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<typeof import('../../src/utils/url-validator.js')>()),
  validateOutboundUrl: async () => ({ valid: true }),
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { replicateMemoryToAllPeers } from '../../src/services/memory/replication.js';

const NODE = 'unit-fq-refused';
let storage: Storage;
let config: AimeatConfig;
let peers: Map<string, PeerInfo>;

const put = async (owner: string, key: string, value: unknown, version = 1) => {
  const now = new Date(Date.now() + version).toISOString();
  await storage.setMemory({ key, ownerGaii: `${owner}@${NODE}`, value, visibility: 'public', tags: [], ttlHours: null, version, createdAt: now, updatedAt: now } as never);
};
const rounds = async (n: number) => { for (let i = 0; i < n; i++) await replicateMemoryToAllPeers(config, storage, peers); };

beforeEach(async () => {
  Object.assign(at, { valueKb: 1024, maxRecords: 0, held: new Map(), asked: 0 });
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;
  const id = `peer-${randomUUID().slice(0, 8)}`;
  peers = new Map([[id, { nodeId: id, url: `https://${id}.test`, publicKey: 'k', status: 'active', replicateMemory: true } as unknown as PeerInfo]]);
  const now = new Date().toISOString();
  for (const name of ['alice', 'bob']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
    await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0, ownerName: name, totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: now, updatedAt: now } as never);
    await storage.createConsent({ id: randomUUID(), ownerGaii: `${name}@${NODE}`, dataPattern: '**', recipient: '*', purpose: 'network', scope: 'federation', expires: null, status: 'active', grantedAt: now } as never);
  }
});

describe('the scheduled rounds to a peer that refuses some records', () => {
  it('sends one person\'s records after five of another person\'s that are too large for the peer', async () => {
    at.valueKb = 1;
    for (let i = 0; i < 5; i++) await put('alice', `large.${i}`, 'x'.repeat(2048));
    await put('bob', 'small.note', 'hello');
    await rounds(10);
    expect([...at.held.keys()]).toEqual([`bob@${NODE} small.note`]);
  });

  it('sends them after four such records', async () => {
    at.valueKb = 1;
    for (let i = 0; i < 4; i++) await put('alice', `large.${i}`, 'x'.repeat(2048));
    await put('bob', 'small.note', 'hello');
    await rounds(1);
    expect([...at.held.keys()]).toEqual([`bob@${NODE} small.note`]);
  });

  it('renews a record the peer holds when the peer has no room for new ones', async () => {
    await put('bob', 'small.note', 'first');
    await rounds(1);
    expect(at.held.get(`bob@${NODE} small.note`)).toBe('first');
    at.maxRecords = 1;
    for (let i = 0; i < 5; i++) await put('alice', `new.${i}`, 'n');
    await put('bob', 'small.note', 'second', 60_000);
    await rounds(10);
    expect(at.held.get(`bob@${NODE} small.note`)).toBe('second');
  });
});

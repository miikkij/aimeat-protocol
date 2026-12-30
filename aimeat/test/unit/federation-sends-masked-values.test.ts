/**
 * @file test/unit/federation-sends-masked-values.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What leaves this node for another one carries the value every other read shows
 *   (services/secret/records.ts shownMemoryValue): a workspace share record travels without the hash of
 *   its password, and a credential record without its value. Three code paths send a record's value: the
 *   answer to a genesis read, the replication to a peer, and the push of subscribed records to a
 *   genesis peer. An ordinary public record travels as it is, and the signature covers what was sent.
 * @structure the genesis read · the replication · the genesis push
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-sends-masked-values.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface Sent { key: string; value: unknown; signature?: string; [field: string]: unknown }
const sent: Sent[] = [];
vi.mock('../../src/utils/peer-fetch.js', () => ({
  PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
  peerFetch: async (url: string, init: { body?: string } = {}) => {
    if (new URL(url).pathname.endsWith('/replicate')) sent.push(JSON.parse(init.body ?? '{}') as Sent);
    return { ok: true, status: 200, headers: new Headers(), text: '{}', json: {} };
  },
}));
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<typeof import('../../src/utils/url-validator.js')>()),
  validateOutboundUrl: async () => ({ valid: true }),
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair, verify } from '../../src/auth/keypair.js';
import { replicateMemoryToPeer } from '../../src/services/memory/replication.js';
import { answerGenesisRead } from '../../src/services/genesis/memory-read.js';
import { createGenesisPeeringService } from '../../src/services/genesis/peering.js';
import { createGenesisSyncService } from '../../src/services/genesis/sync.js';
import { GENESIS_CACHE_OWNER, GENESIS_SUBSCRIPTION_TAG, genesisSubscriptionKey } from '../../src/services/genesis/memory-cache.js';

const NODE = 'unit-masked-send';
const PEER = 'unit-masked-peer';
const alice = `alice@${NODE}`;
const helper = `helper#alice@${NODE}`;
const SHARE = 'organism.org1.w.ws1.meta.share';
const HASH = 'the-stored-password-hash';
const PLAIN = { text: 'how to', passwordHash: 'a field of an ordinary record' };

let storage: Storage;
let config: AimeatConfig;
let publicKey: string;
const peer = {
  nodeId: PEER, url: `https://${PEER}.example.test`, publicKey: 'unused', status: 'active', addedAt: new Date().toISOString(),
  replicateMemory: true, peerMode: 'federation', tier: 'member',
} as unknown as PeerInfo;

async function put(ownerGaii: string, key: string, value: unknown): Promise<void> {
  const now = new Date().toISOString();
  await storage.setMemory({ key, ownerGaii, value, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now } as never);
}

beforeEach(async () => {
  sent.length = 0;
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, crossFederationEnabled: true, maxGenesisPeers: 10 } as AimeatConfig;
  const now = new Date().toISOString();
  const keys = await generateKeyPair();
  publicKey = keys.publicKey;
  await storage.setNodeKey(keys.publicKey, keys.privateKey);
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
  await storage.createGHII({ username: 'alice', nodeId: NODE, ghii: alice, displayName: 'alice', verificationLevel: 0, ownerName: 'alice', totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: now, updatedAt: now } as never);
  await storage.createAgent({ gaii: helper, name: 'helper', owner: 'alice', publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: [], createdAt: now, lastSeen: now } as never);
  for (const owner of [alice, helper]) {
    await storage.createConsent({ id: randomUUID(), ownerGaii: owner, dataPattern: '**', recipient: '*', purpose: 'network', scope: 'federation', expires: null, status: 'active', grantedAt: now } as never);
    await put(owner, SHARE, { mode: 'public', passwordHash: HASH, icsKeyHash: HASH });
    await put(owner, 'notes.guide', PLAIN);
  }
});

/** What a read of the share record shows, on every other read of this node. */
const SHOWN = { mode: 'public', has_password: true, has_ics_key: true };

/** Is the message signed as the receiving node checks it: the seven fields as they were sent. */
async function signedAsSent(m: Sent): Promise<boolean> {
  const fields = Object.fromEntries(['source_node', 'gaii', 'key', 'value', 'visibility', 'version', 'timestamp'].map(f => [f, m[f]]));
  return verify(publicKey, JSON.stringify(fields), m.signature!);
}

describe('the answer to a genesis read', () => {
  it('FAILURE: a share record goes out without its hashes, by key and by prefix', async () => {
    const byKey = await answerGenesisRead({ config, storage }, PEER, { gaii: alice, key: SHARE }, 0);
    expect(byKey.results.map(r => r.value)).toEqual([SHOWN]);
    const byPrefix = await answerGenesisRead({ config, storage }, PEER, { prefix: 'organism.' }, 0);
    expect(byPrefix.results.map(r => r.value)).toEqual([SHOWN]);
  });

  it('USE KEPT: an ordinary public record is answered as it is stored', async () => {
    const page = await answerGenesisRead({ config, storage }, PEER, { gaii: alice, key: 'notes.guide' }, 0);
    expect(page.results).toMatchObject([{ key: 'notes.guide', gaii: alice, value: PLAIN, version: 1, source_node: NODE }]);
  });
});

describe('the replication to a peer', () => {
  it('FAILURE: a share record goes out without its hashes, signed as it was sent', async () => {
    expect(await replicateMemoryToPeer(peer, alice, SHARE, config, storage)).toEqual({ success: true });
    expect(sent.map(m => m.value)).toEqual([SHOWN]);
    expect(await signedAsSent(sent[0])).toBe(true);
  });

  it('USE KEPT: an ordinary public record is sent as it is stored, signed', async () => {
    expect(await replicateMemoryToPeer(peer, alice, 'notes.guide', config, storage)).toEqual({ success: true });
    expect(sent.map(m => m.value)).toEqual([PLAIN]);
    expect(await signedAsSent(sent[0])).toBe(true);
  });
});

describe('the push of subscribed records to a genesis peer', () => {
  it('sends the share record without its hashes and the ordinary record as it is, each signed as sent', async () => {
    const peering = createGenesisPeeringService(config, storage);
    await peering.approvePeering((await peering.requestPeering(PEER, 'https://far.test', 'k')).id);
    const now = new Date().toISOString();
    await storage.setMemory({ key: genesisSubscriptionKey(PEER), ownerGaii: GENESIS_CACHE_OWNER, value: { prefixes: ['organism.', 'notes.'], updated_at: now }, visibility: 'public', tags: [GENESIS_SUBSCRIPTION_TAG], ttlHours: null, version: 1, createdAt: now, updatedAt: now });

    expect((await createGenesisSyncService(config, storage)!.syncNow()).memorySubscriptionsSent).toBe(2);
    expect(Object.fromEntries(sent.map(m => [m.key, m.value]))).toEqual({ [SHARE]: SHOWN, 'notes.guide': PLAIN });
    for (const m of sent) expect(await signedAsSent(m)).toBe(true);
  });
});

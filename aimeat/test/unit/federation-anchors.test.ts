/**
 * @file test/unit/federation-anchors.test.ts
 * @author Jouni Miikki
 * @description The parts of anchors (federation phase 5.5, services/federation/anchor/) the four-node
 *   journey does not reach:
 *   1. The anchor set (V13): a node joins when two anchors of the set vouch for it with one key, round
 *      after round; one vouch, a revoked or expired vouch, or two vouches for two keys do not take it in.
 *   2. A relation is held to the ceiling: a lower tier and only that tier's flags.
 *   3. A publication signed with another key than the anchor's counts for nothing.
 *   4. A publication not read for a week counts for nothing.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-anchors.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.5).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** What the stubbed anchor answers at GET /v1/federation/anchor. */
const net = { publication: null as unknown };
vi.mock('../../src/utils/peer-fetch-named.js', async () => ({ peerFetchNamed: (await import('../../src/utils/peer-fetch.js')).peerFetch }));
vi.mock('../../src/utils/peer-fetch.js', async () => ({
  PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
  peerFetch: async () => {
    const json = { success: true, data: net.publication };
    return { ok: true, status: 200, headers: new Headers(), text: JSON.stringify(json), json };
  },
}));
vi.mock('../../src/utils/url-validator.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/utils/url-validator.js')>()),
  validateOutboundUrl: async () => ({ valid: true }),
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { deriveTierFlags } from '../../src/services/federation-record/tiers.js';
import { ANCHOR_VOUCH_KIND, NETWORK_VOUCH_KIND, type AnchorVouch, type NetworkVouch } from '../../src/services/federation/anchor/internal/documents.js';
import { ANCHOR_NS, capRelation, growAnchorSet, networkVouchTier, readCache, writeTrusted, type AnchorCache, type TrustedAnchor } from '../../src/services/federation/anchor/internal/store.js';
import { syncAnchors } from '../../src/services/federation/anchor/operations.js';
import { signDocument } from '../../src/services/federation/network/documents.js';

const day = 86_400_000;
const live = { issued_at: new Date(Date.now() - day).toISOString(), valid_until: new Date(Date.now() + 30 * day).toISOString() };
const named = (id: string): TrustedAnchor => ({ node_id: id, url: `https://${id}.test`, public_key: `key-${id}`, added_at: live.issued_at, source: 'operator' });
const anchorVouch = (from: string, subject: string, key = `key-${subject}`, serial = `s-${from}-${subject}`, when = live): AnchorVouch => ({
  kind: ANCHOR_VOUCH_KIND, serial, anchor: from, subject: { node_id: subject, url: `https://${subject}.test`, public_key: key }, ...when,
});
const cacheOf = (id: string, anchor_vouches: AnchorVouch[], revoked: string[] = []): AnchorCache => ({
  node_id: id, fetched_at: live.issued_at, good_at: new Date().toISOString(), network_vouches: [], anchor_vouches, revoked,
});
const ids = (set: Array<{ node_id: string }>) => set.map(a => a.node_id).sort();

describe('the anchor set', () => {
  it('takes in a node two anchors vouch for, round after round, and nothing less', () => {
    const caches = new Map([
      ['a', cacheOf('a', [anchorVouch('a', 'c'), anchorVouch('a', 'd'), anchorVouch('a', 'x')])],
      ['b', cacheOf('b', [anchorVouch('b', 'c'), anchorVouch('b', 'y')])],
      // c joins in the first round; its vouch then takes d in, in the second.
      ['c', cacheOf('c', [anchorVouch('c', 'd')])],
    ]);
    const set = growAnchorSet([named('a'), named('b')], caches);
    expect(ids(set)).toEqual(['a', 'b', 'c', 'd']);
    expect(set.find(a => a.node_id === 'c')).toMatchObject({ source: 'vouched', by: ['a', 'b'] });
    expect(set.find(a => a.node_id === 'd')).toMatchObject({ source: 'vouched', by: ['a', 'c'] });
  });

  it('does not take in a node with one vouch, a revoked or expired vouch, or two vouches for two keys', () => {
    const past = { issued_at: new Date(Date.now() - 60 * day).toISOString(), valid_until: new Date(Date.now() - day).toISOString() };
    const caches = new Map([
      ['a', cacheOf('a', [anchorVouch('a', 'one'), anchorVouch('a', 'rev'), anchorVouch('a', 'old', undefined, 's-a-old', past), anchorVouch('a', 'twokeys', 'key-1')])],
      ['b', cacheOf('b', [anchorVouch('b', 'rev'), anchorVouch('b', 'old'), anchorVouch('b', 'twokeys', 'key-2')], ['s-b-rev'])],
    ]);
    expect(ids(growAnchorSet([named('a'), named('b')], caches))).toEqual(['a', 'b']);
  });
});

describe('the ceiling', () => {
  it('holds a member relation to visiting: no routed work, no memory copies', () => {
    const held = capRelation({ tier: 'member', flags: deriveTierFlags('member') }, 'visiting');
    expect(held.tier).toBe('visiting');
    expect(held.flags.allowRouting).toBe(false);
    expect(held.flags.replicateMemory).toBe(false);
    expect(held.flags.allowMessaging).toBe(true);
    expect(capRelation({ tier: 'visiting', flags: deriveTierFlags('visiting') }, 'member').tier).toBe('visiting');
  });
});

describe('what an anchor published', () => {
  const PATH = `./test/.federation-anchors-${process.pid}.db`;
  let storage: Storage;
  let config: AimeatConfig;
  let anchorKeys: { publicKey: string; privateKey: string };
  let forgerKeys: { publicKey: string; privateKey: string };
  const ref = { network: 'net-x', hub: 'aimeat-unit-hub', hubKey: 'hub-key' };
  const vouch = (): NetworkVouch => ({ kind: NETWORK_VOUCH_KIND, serial: `v-${Math.random().toString(36).slice(2)}`, anchor: 'aimeat-unit-anchor', network: ref.network, hub: ref.hub, hub_key: ref.hubKey, tier: 'member', ...live });
  const signer = (k: { publicKey: string; privateKey: string }) => ({ getNodeKey: async () => k }) as never;

  beforeAll(async () => {
    storage = await createStorage({ provider: 'sqlite', sqlitePath: PATH });
    anchorKeys = await generateKeyPair();
    forgerKeys = await generateKeyPair();
    config = { ...loadConfig().config, nodeId: 'aimeat-unit-self', genesisUrl: null } as AimeatConfig;
    await writeTrusted(storage, () => ({ seeded: true, anchors: [{ node_id: 'aimeat-unit-anchor', url: 'https://anchor.test', public_key: anchorKeys.publicKey, pq_public_key: null, added_at: live.issued_at, source: 'operator' }] }));
  }, 60_000);
  afterAll(async () => {
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const s of ['', '-wal', '-shm']) if (existsSync(PATH + s)) { try { rmSync(PATH + s); } catch { /* scratch */ } }
  });

  it('counts a vouch signed with the anchor\'s key, and nothing signed with another key', async () => {
    const forged = await signDocument(signer(forgerKeys), vouch());
    net.publication = { node_id: 'aimeat-unit-anchor', vouches: [forged], revocations: null };
    await syncAnchors({ storage, config, peers: new Map() }, { force: true });
    expect((await readCache(storage, 'aimeat-unit-anchor'))?.network_vouches).toHaveLength(0);
    expect(await networkVouchTier(storage, ref)).toBeNull();

    const real = await signDocument(signer(anchorKeys), vouch());
    net.publication = { node_id: 'aimeat-unit-anchor', vouches: [real, forged], revocations: null };
    await syncAnchors({ storage, config, peers: new Map() }, { force: true });
    expect((await readCache(storage, 'aimeat-unit-anchor'))?.network_vouches).toHaveLength(1);
    expect(await networkVouchTier(storage, ref)).toEqual({ tier: 'member', by: ['aimeat-unit-anchor'] });
  });

  it('counts nothing from a publication not read for a week', async () => {
    const c = await readCache(storage, 'aimeat-unit-anchor');
    const old = new Date(Date.now() - 8 * day).toISOString();
    await storage.setMemory({ key: 'cache.aimeat-unit-anchor', ownerGaii: ANCHOR_NS, value: { ...c, good_at: old }, visibility: 'private', tags: ['t'], version: 9, createdAt: old, updatedAt: old } as never);
    expect(await networkVouchTier(storage, ref)).toBeNull();
  });
});

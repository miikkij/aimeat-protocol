/**
 * @file test/unit/package-refresh-peer-address.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where a refresh and an update check of a pulled package go when the address of its source
 *   changed: a home computer that left and joined again has a new address under the same node id and key,
 *   so a copy pulled before is asked at the peer record's address. The key the copy pinned still decides:
 *   a peer with another key is not asked in its place, and a source that is no peer is asked at the
 *   address the copy pinned.
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-refresh-peer-address.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review, portion 88).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { generateKeyPair } from '../../src/auth/keypair.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { deriveTierFlags } from '../../src/services/federation-record/tiers.js';
import { buildZip } from '../../src/services/packages/compose/package-zip.js';
import { buildDescriptor, signAttestation } from '../../src/services/packages/peer/internal/package-attestation.js';
import { checkUpstream, pullPackage } from '../../src/services/packages/peer/package-pull.js';
import type { PackageRecord, Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { homeIdOf, homeUrlOf, setHomeTransport } from '../../src/utils/home-route.js';

const HOME = 'alices-laptop';
const FIRST = homeUrlOf('hc_0000000000000001');
const AGAIN = homeUrlOf('hc_0000000000000002');
const GROUP = 'shop::alice';
const bob = { owner: 'bob', isOperator: false };
type Keys = { publicKey: string; privateKey: string };

let config: AimeatConfig;
let st: Storage;
let peers: Map<string, PeerInfo>;
let keys: Keys;

beforeAll(async () => { keys = await generateKeyPair(); });
beforeEach(async () => {
  config = { ...loadConfig().config, nodeId: 'aimeat-harbour', packageFederationEnabled: true, federationTimeoutMs: 2000 } as AimeatConfig;
  st = new SqliteStorage(':memory:') as unknown as Storage;
  const own = await generateKeyPair();
  await st.setNodeKey(own.publicKey, own.privateKey);
  const at = new Date().toISOString();
  await st.createOwner({ name: 'bob', displayName: 'bob', publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
  peers = new Map();
});

async function peerAt(url: string, publicKey = keys.publicKey): Promise<void> {
  const at = new Date().toISOString();
  const row = { nodeId: HOME, url, publicKey, status: 'active', addedAt: at, lastSeen: at, ...deriveTierFlags('home'), tier: 'home' } as PeerInfo;
  peers.set(HOME, row);
  await st.saveFederationPeer(row);
}

/** The home computer answers through its connection at `url`, with the package published at `publishedAt`. */
async function serveAt(url: string, publishedAt: string, signer = keys): Promise<() => void> {
  const p: PackageRecord = {
    id: 'shop-alice', packageGroupId: GROUP, name: 'shop', author: 'alice', authorGhii: `alice@${HOME}`, version: `v${publishedAt.slice(0, 10)}`,
    changelog: '', description: 'A package', category: 'utility', tags: [], visibility: 'public', status: 'published',
    components: [{ id: 'part', type: 'csm', label: 'part', content: 'kind: thing\n', contentHash: 'unused', dependencies: [] }],
    manifest: '', createdAt: publishedAt, updatedAt: publishedAt,
  };
  const doc = await signAttestation(signer.privateKey, buildDescriptor(p, { nodeId: HOME, baseUrl: url }, publishedAt));
  const zip = await buildZip(p, doc);
  return setHomeTransport(homeIdOf(url)!, async r => (r.path.endsWith('/attestation')
    ? new Response(JSON.stringify({ data: doc }), { status: 200, headers: { 'content-type': 'application/json' } })
    : new Response(new Uint8Array(zip), { status: 200 })));
}

/** Bob takes the package while the computer has its first address; then its connection ends. */
async function bobsCopy(): Promise<PackageRecord> {
  await peerAt(FIRST);
  const off = await serveAt(FIRST, '2026-12-01T08:00:00.000Z');
  const out = await pullPackage({ storage: st, config, peers }, bob, { groupId: GROUP, nodeId: HOME });
  off();
  if (!out.ok || !out.applied) throw new Error(JSON.stringify(out));
  expect(out.package.upstream?.url).toBe(FIRST);
  return out.package;
}

describe('a copy from a home computer that left and joined again', () => {
  it('is checked and refreshed at the computer\'s new address', async () => {
    const copy = await bobsCopy();
    await peerAt(AGAIN);
    const off = await serveAt(AGAIN, '2026-12-20T08:00:00.000Z');
    const checked = await checkUpstream({ storage: st, config, peers }, copy);
    expect(checked, JSON.stringify(checked)).toMatchObject({ ok: true, answer: { updateAvailable: true, signerUnchanged: true } });
    const pulled = await pullPackage({ storage: st, config, peers }, bob, { groupId: GROUP, fromUpstream: true });
    off();
    expect(pulled, JSON.stringify(pulled)).toMatchObject({ ok: true, applied: true, upstream: { url: AGAIN, publicKey: keys.publicKey } });
  });

  it('a peer under the same node id with another key does not take its place', async () => {
    const copy = await bobsCopy();
    const other = await generateKeyPair();
    await peerAt(AGAIN, other.publicKey);
    const offAgain = await serveAt(AGAIN, '2026-12-20T08:00:00.000Z', other);
    const offFirst = await serveAt(FIRST, '2026-12-20T08:00:00.000Z', other);
    expect(await checkUpstream({ storage: st, config, peers }, copy)).toMatchObject({ ok: false, code: 'KEY_CHANGED' });
    const pulled = await pullPackage({ storage: st, config, peers }, bob, { groupId: GROUP, fromUpstream: true });
    offAgain(); offFirst();
    expect(pulled).toMatchObject({ ok: false, code: 'INVALID_SIGNATURE' });
    expect(await pullPackage({ storage: st, config, peers }, bob, { groupId: GROUP, nodeId: HOME })).toMatchObject({ ok: false, code: 'KEY_CHANGED' });
  });

  it('kept: a copy whose source is not a peer in this list is asked at the address it pinned', async () => {
    const copy = await bobsCopy();
    peers.clear();
    const off = await serveAt(FIRST, '2026-12-20T08:00:00.000Z');
    expect(await checkUpstream({ storage: st, config, peers }, copy)).toMatchObject({ ok: true, answer: { updateAvailable: true } });
    expect(await pullPackage({ storage: st, config, peers }, bob, { groupId: GROUP, fromUpstream: true })).toMatchObject({ ok: true, applied: true, upstream: { url: FIRST } });
    off();
  });
});

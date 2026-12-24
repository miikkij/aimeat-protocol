/**
 * @file test/unit/package-sale-ids-keys.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Security review portion 28, the package sale's lookups and keys, against real SQLite:
 *   - F-4c1fb31321: a node id such as "constructor" is nobody's seller (it read Object.prototype), and a
 *     new seller or grant takes the node's own id rule (coherence C4); a named seller still sells;
 *   - F-a912f8ee70: a seller added while another is removed does not bring the removed one back;
 *   - F-1a53725d29: a seller cannot bind another's grant that is bound to no key; its own key still binds;
 *   - F-b635c6bf69: a claim code's holder cannot move another node's grant to its own key; the node
 *     itself redeems with its own key and the code is given back after the refusal;
 *   - F-c778e006e3: an unsigned request naming a packages-only peer reads no grant; a signed one is heard;
 *   - C6: a membership map read as an own entry, so "constructor" is no node the person belongs to.
 * @usage pnpm exec vitest run test/unit/package-sale-ids-keys.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (secaudit portion 28). On the code before the fix: isSellerFor answered
 *     true for "constructor", the removed seller came back, the keyless grant and the claimed grant took
 *     the attacker's key, the entitlement callback ran for an unsigned request, and the membership check
 *     answered true.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

// The card check reads the node's /.well-known/aimeat over the network; here every node waits for its
// first signed request, as one that does not answer does (package-peer-register.ts pendingWhenUnreachable).
vi.mock('../../src/services/packages/peer/package-peer-register.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  linkPackagePeer: vi.fn(async () => ({ ok: true, registered: false, pending: true })),
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, PackageRecord, MemoryRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { signedPackageHeaders, verifyPackageNode } from '../../src/services/packages/peer/package-node-auth.js';
import { isSellerFor, addSeller, removeSeller, listSellers } from '../../src/services/packages/sale/package-sellers.js';
import { grantEntitlement, readEntitlements, type PackageEntitlement } from '../../src/services/packages/sale/package-entitlements.js';
import { writeGrant } from '../../src/services/packages/sale/package-grant-shards.js';
import { createClaim, redeemClaim } from '../../src/services/packages/sale/package-claims.js';
import { moveGrantKeys, rebindNodeGrants } from '../../src/services/packages/sale/package-grant-keys.js';
import { applyGrant } from '../../src/services/packages/distribution/distribution-grants.js';
import { memberAccountCopyAccepted } from '../../src/services/federation/member-account/forward-home.js';
import { memberAccountName } from '../../src/services/federation/member-account/lookup.js';

const REPO = 'aimeat-repo-001';
const NODE = 'aimeat-customer-001';
const G = 'kit::alice';
const SHOP = 'aimeat-shop-001';

const stores: SqliteStorage[] = [];
afterEach(() => { for (const s of stores.splice(0)) s.close(); });

/** A repository store: real memory records, and alice's one private package. */
function repo(): SqliteStorage {
  const s = new SqliteStorage(':memory:');
  stores.push(s);
  const v = { packageGroupId: G, version: '1.0.0', status: 'published', visibility: 'private', author: 'alice', createdAt: '2026-01-01T00:00:00.000Z', name: G, description: '', category: 'utility', components: [] };
  (s as unknown as { listVersions: Storage['listVersions'] }).listVersions = (async (groupId: string) =>
    (groupId === G ? { versions: [v as unknown as PackageRecord], total: 1 } : { versions: [], total: 0 })) as Storage['listVersions'];
  (s as unknown as { listPackages: Storage['listPackages'] }).listPackages = (async (q: { author?: string }) =>
    ({ packages: [], total: q.author === 'alice' ? 1 : 0 })) as unknown as Storage['listPackages'];
  return s;
}

const peer = (nodeId: string, publicKey: string, shareCatalogue = true): PeerInfo => ({
  nodeId, url: `https://${nodeId}.example`, publicKey, status: 'active', shareCatalogue,
} as unknown as PeerInfo);
const ALICE = { owner: 'alice', isOperator: false };
const deps = (s: Storage, peers: Map<string, PeerInfo>) => ({ storage: s, peers, config: { packageRepository: true, federationTimeoutMs: 100, nodeId: REPO } });

describe('F-4c1fb31321 and C4: a node id is looked up as itself', () => {
  it('ATTACK: "constructor" and "toString" are nobody\'s seller, with or without a seller list', async () => {
    const s = repo();
    expect(await isSellerFor(s, 'alice', 'constructor')).toBe(false);
    expect(await isSellerFor(s, 'alice', 'toString')).toBe(false);
    const a = await generateKeyPair();
    const peers = new Map([[SHOP, peer(SHOP, a.publicKey)]]);
    expect((await addSeller(deps(s, peers), { owner: 'alice' }, { nodeId: SHOP })).ok).toBe(true);
    expect(await isSellerFor(s, 'alice', 'constructor')).toBe(false);
    expect(await isSellerFor(s, 'alice', 'valueOf')).toBe(false);
    expect((await removeSeller(s, { owner: 'alice' }, 'constructor')).ok).toBe(false);
  });

  it('ATTACK: a new seller or a new grant named "constructor" is refused by the node id rule, and nothing is written', async () => {
    const s = repo();
    const a = await generateKeyPair();
    const seller = await addSeller(deps(s, new Map()), { owner: 'alice' }, { nodeId: 'constructor', node: { url: 'https://constructor.example', public_key: a.publicKey } });
    expect(seller.ok === false && seller.code).toBe('INVALID_INPUT');
    expect(await listSellers(s, 'alice')).toEqual([]);
    const grant = await grantEntitlement(s, ALICE, { groupId: G, nodeId: 'constructor', node: { url: 'https://constructor.example', public_key: a.publicKey } },
      new Map(), { repository: true, timeoutMs: 100 });
    expect(grant.ok === false && grant.code).toBe('INVALID_INPUT');
    expect(await readEntitlements(s, G)).toEqual([]);
  });

  it('USE KEPT: a named seller sells, is listed and is removed; a grant to a peer under the node id rule is made', async () => {
    const s = repo();
    const a = await generateKeyPair();
    const peers = new Map([[SHOP, peer(SHOP, a.publicKey)], [NODE, peer(NODE, a.publicKey)]]);
    expect((await addSeller(deps(s, peers), { owner: 'alice' }, { nodeId: SHOP, note: 'the shop' })).ok).toBe(true);
    expect(await isSellerFor(s, 'alice', SHOP)).toBe(true);
    expect((await listSellers(s, 'alice')).map(x => x.nodeId)).toEqual([SHOP]);
    const grant = await grantEntitlement(s, ALICE, { groupId: G, nodeId: NODE }, peers);
    expect(grant.ok && grant.entitlement.nodeKey).toBe(a.publicKey);
    expect((await removeSeller(s, { owner: 'alice' }, SHOP)).ok).toBe(true);
    expect(await isSellerFor(s, 'alice', SHOP)).toBe(false);
  });
});

describe('F-a912f8ee70: the seller list is written on its version', () => {
  it('ATTACK: a removal that lands while an add is being written stays removed; the add lands too', async () => {
    const s = repo();
    const a = await generateKeyPair();
    const OTHER = 'aimeat-shop-002';
    const peers = new Map([[SHOP, peer(SHOP, a.publicKey)], [OTHER, peer(OTHER, a.publicKey)]]);
    expect((await addSeller(deps(s, peers), { owner: 'alice' }, { nodeId: SHOP })).ok).toBe(true);
    // The removal runs right before the add's write reaches the store.
    let armed = true;
    const hook = async (rec: MemoryRecord): Promise<void> => {
      if (armed && rec.key === 'sellers.alice' && Object.keys((rec.value as { nodes: object }).nodes).includes(OTHER)) {
        armed = false;
        expect((await removeSeller(s, { owner: 'alice' }, SHOP)).ok).toBe(true);
      }
    };
    const setMemory = s.setMemory.bind(s);
    const setIfVersion = s.setMemoryIfVersion.bind(s);
    s.setMemory = (async (rec: MemoryRecord) => { await hook(rec); return setMemory(rec); }) as typeof s.setMemory;
    s.setMemoryIfVersion = (async (rec: MemoryRecord, v: number) => { await hook(rec); return setIfVersion(rec, v); }) as typeof s.setMemoryIfVersion;
    expect((await addSeller(deps(s, peers), { owner: 'alice' }, { nodeId: OTHER })).ok).toBe(true);
    expect(armed).toBe(false);
    expect((await listSellers(s, 'alice')).map(x => x.nodeId)).toEqual([OTHER]);
    expect(await isSellerFor(s, 'alice', SHOP)).toBe(false);
  });
});

describe('F-1a53725d29: another\'s grant bound to no key', () => {
  const keyless = (s: Storage) => writeGrant<PackageEntitlement>(s, G, NODE, { nodeId: NODE, updatesUntil: '2027-01-01T00:00:00.000Z', grantedAt: 'x', grantedBy: 'alice', updatedAt: 'x' });

  it('ATTACK: a seller naming its own key is refused GRANT_KEY_MISMATCH, and the grant stays as it was', async () => {
    const s = repo();
    const c = await generateKeyPair();
    await keyless(s);
    const out = await grantEntitlement(s, ALICE, { groupId: G, nodeId: NODE, updatesUntil: '2027-06-01T00:00:00.000Z', node: { url: 'https://customer.example', public_key: c.publicKey } },
      new Map(), { seller: SHOP, repository: true, timeoutMs: 100 });
    expect(out.ok === false && out.code).toBe('GRANT_KEY_MISMATCH');
    expect(out.ok === false && out.message).toContain('/rebind');
    const [g] = await readEntitlements(s, G);
    expect(g?.nodeKey).toBeUndefined();
    expect(g?.updatesUntil).toBe('2027-01-01T00:00:00.000Z');
  });

  it('USE KEPT: a seller extends another\'s grant under the key it holds; the author binds a keyless grant', async () => {
    const s = repo();
    const a = await generateKeyPair();
    await grantEntitlement(s, ALICE, { groupId: G, nodeId: NODE, updatesUntil: '2027-01-01T00:00:00.000Z' }, new Map([[NODE, peer(NODE, a.publicKey)]]));
    const ext = await grantEntitlement(s, ALICE, { groupId: G, nodeId: NODE, updatesUntil: '2027-06-01T00:00:00.000Z', node: { url: 'https://customer.example', public_key: a.publicKey } },
      new Map(), { seller: SHOP, repository: true, timeoutMs: 100 });
    expect(ext.ok && ext.entitlement.updatesUntil).toBe('2027-06-01T00:00:00.000Z');
    const s2 = repo();
    await keyless(s2);
    const own = await grantEntitlement(s2, ALICE, { groupId: G, nodeId: NODE, node: { url: 'https://customer.example', public_key: a.publicKey } }, new Map(), { repository: true, timeoutMs: 100 });
    expect(own.ok && own.entitlement.nodeKey).toBe(a.publicKey);
  });
});

describe('F-b635c6bf69: a claim code names a node that holds a grant', () => {
  it('ATTACK: the claimant\'s key does not replace the node\'s key; the code is given back; the node itself redeems it', async () => {
    const s = repo();
    const a = await generateKeyPair();
    const c = await generateKeyPair();
    // The victim's grant, sold by the same seller and bound to the victim's key A.
    await grantEntitlement(s, ALICE, { groupId: G, nodeId: NODE, updatesUntil: '2027-01-01T00:00:00.000Z', node: { url: 'https://customer.example', public_key: a.publicKey } },
      new Map(), { seller: SHOP, repository: true, timeoutMs: 100 });
    const claim = await createClaim(s, { groupId: G, seller: SHOP, updatesUntil: '2027-12-01T00:00:00.000Z' });
    if (!claim.ok) throw new Error('claim');
    const rd = { storage: s, peers: new Map<string, PeerInfo>(), timeoutMs: 100, repository: true };
    const attack = await redeemClaim(rd, { groupId: G, author: 'alice', code: claim.claim_code, nodeId: NODE, node: { url: 'https://attacker.example', public_key: c.publicKey } });
    expect(attack.ok === false && attack.code).toBe('GRANT_KEY_MISMATCH');
    const [after] = await readEntitlements(s, G);
    expect(after?.nodeKey).toBe(a.publicKey);
    expect(after?.updatesUntil).toBe('2027-01-01T00:00:00.000Z');
    // USE KEPT: the node itself, signing with its own key, redeems the code it was given.
    const own = await redeemClaim(rd, { groupId: G, author: 'alice', code: claim.claim_code, nodeId: NODE, node: { url: 'https://customer.example', public_key: a.publicKey } });
    expect(own.ok && own.entitlement.updatesUntil).toBe('2027-12-01T00:00:00.000Z');
    expect((await readEntitlements(s, G))[0]?.nodeKey).toBe(a.publicKey);
  });

  it('USE KEPT: a code redeemed for a node that holds no grant here grants it under the redeemer\'s key', async () => {
    const s = repo();
    const a = await generateKeyPair();
    const claim = await createClaim(s, { groupId: G, seller: SHOP });
    if (!claim.ok) throw new Error('claim');
    const out = await redeemClaim({ storage: s, peers: new Map(), timeoutMs: 100, repository: true },
      { groupId: G, author: 'alice', code: claim.claim_code, nodeId: NODE, node: { url: 'https://customer.example', public_key: a.publicKey } });
    expect(out.ok && out.entitlement.nodeKey).toBe(a.publicKey);
  });
});

describe('F-c778e006e3: a packages-only peer is asked what it holds after its signature', () => {
  async function signedBy(keys: { publicKey: string; privateKey: string }): Promise<Record<string, string>> {
    const nodeStore = { getNodeKey: async () => keys } as unknown as Storage;
    return signedPackageHeaders(nodeStore, { nodeId: NODE } as AimeatConfig, G, REPO, 'https://repo.example/v1/federation/packages');
  }

  it('ATTACK: an unsigned request naming the peer is refused 401 and reads no grant', async () => {
    const a = await generateKeyPair();
    const peers = new Map([[NODE, peer(NODE, a.publicKey, false)]]);
    const entitled = vi.fn(async () => true);
    const forged = { 'x-source-node': NODE, 'x-timestamp': new Date().toISOString(), 'x-signature': 'AAAA', 'x-audience': REPO, 'x-nonce': 'n1' };
    const out = await verifyPackageNode(forged, peers, G, REPO, Date.now(), entitled);
    expect(out).toMatchObject({ ok: false, status: 401, code: 'UNAUTHORIZED' });
    expect(entitled).not.toHaveBeenCalled();
  });

  it('USE KEPT: a signed request of an entitled peer is heard; one that holds nothing is refused POLICY_DENIED', async () => {
    const a = await generateKeyPair();
    const peers = new Map([[NODE, peer(NODE, a.publicKey, false)]]);
    const yes = vi.fn(async () => true);
    expect(await verifyPackageNode(await signedBy(a), peers, G, REPO, Date.now(), yes)).toEqual({ ok: true, nodeId: NODE, publicKey: a.publicKey });
    expect(yes).toHaveBeenCalledWith(NODE);
    const no = vi.fn(async () => false);
    expect(await verifyPackageNode(await signedBy(a), peers, G, REPO, Date.now(), no)).toMatchObject({ ok: false, code: 'POLICY_DENIED' });
  });
});

describe('F-7a8f84936d: a grant changed from what was read before', () => {
  /** Run `during` right before the first write of G's grant shard that `when` picks reaches the store. */
  function beforeShardWrite(s: SqliteStorage, when: (rec: MemoryRecord) => boolean, during: () => Promise<void>): () => boolean {
    let armed = true;
    const hook = async (rec: MemoryRecord): Promise<void> => {
      if (armed && rec.key.startsWith(`entitlement-shards.${G}.`) && when(rec)) { armed = false; await during(); }
    };
    const setMemory = s.setMemory.bind(s);
    const setIfVersion = s.setMemoryIfVersion.bind(s);
    s.setMemory = (async (rec: MemoryRecord) => { await hook(rec); return setMemory(rec); }) as typeof s.setMemory;
    s.setMemoryIfVersion = (async (rec: MemoryRecord, v: number) => { await hook(rec); return setIfVersion(rec, v); }) as typeof s.setMemoryIfVersion;
    return () => !armed;
  }
  const grantIn = (rec: MemoryRecord) => (rec.value as { nodes?: Record<string, PackageEntitlement> }).nodes?.[NODE];

  it('ATTACK: a group change that lands with a key rotation keeps the rotated key, and its own date', async () => {
    const s = repo();
    const a = await generateKeyPair();
    const c = await generateKeyPair();
    const peers = new Map([[NODE, peer(NODE, a.publicKey)]]);
    expect((await grantEntitlement(s, ALICE, { groupId: G, nodeId: NODE, updatesUntil: '2027-01-01T00:00:00.000Z' }, peers)).ok).toBe(true);
    const [membership] = await s.listDistributionMembershipsOfNode(NODE);
    const [dist] = (await s.listDistributionPackages([membership!.groupId])).filter(d => d.packageGroupId === G);
    await s.putDistributionPackage({ ...dist!, updatesUntil: '2027-09-01T00:00:00.000Z', updatedAt: new Date().toISOString() });
    // The node rotates its key while the group change is being written.
    const fired = beforeShardWrite(s, rec => grantIn(rec)?.updatesUntil === '2027-09-01T00:00:00.000Z', async () => {
      expect(await moveGrantKeys(s, NODE, a.publicKey, c.publicKey)).toBe(1);
    });
    await applyGrant(s, G, NODE, { mode: 'end', actor: 'alice' });
    expect(fired()).toBe(true);
    const [g] = await readEntitlements(s, G);
    expect(g?.nodeKey).toBe(c.publicKey);
    expect(g?.keyBoundVia).toBe('rotation');
    expect(g?.updatesUntil).toBe('2027-09-01T00:00:00.000Z');
  });

  it('ATTACK: a rebind that lands with a group change keeps the group\'s new date', async () => {
    const s = repo();
    const a = await generateKeyPair();
    const c = await generateKeyPair();
    const peers = new Map([[NODE, peer(NODE, a.publicKey)]]);
    expect((await grantEntitlement(s, ALICE, { groupId: G, nodeId: NODE, updatesUntil: '2027-01-01T00:00:00.000Z' }, peers)).ok).toBe(true);
    const [membership] = await s.listDistributionMembershipsOfNode(NODE);
    const [dist] = (await s.listDistributionPackages([membership!.groupId])).filter(d => d.packageGroupId === G);
    // The group's change is written while the rebind is being written.
    const fired = beforeShardWrite(s, rec => grantIn(rec)?.keyBoundVia === 'rebind', async () => {
      await s.putDistributionPackage({ ...dist!, updatesUntil: '2027-09-01T00:00:00.000Z', updatedAt: new Date().toISOString() });
      await applyGrant(s, G, NODE, { mode: 'end', actor: 'alice' });
    });
    const out = await rebindNodeGrants({ storage: s, peers: new Map(), timeoutMs: 100 }, ALICE, { nodeId: NODE, publicKey: c.publicKey });
    expect(out.ok && out.data.rebound).toEqual([G]);
    expect(fired()).toBe(true);
    const [g] = await readEntitlements(s, G);
    expect(g?.nodeKey).toBe(c.publicKey);
    expect(g?.updatesUntil).toBe('2027-09-01T00:00:00.000Z');
  });

  it('USE KEPT: a group change alone moves the date and keeps the key; a rotation alone moves the key', async () => {
    const s = repo();
    const a = await generateKeyPair();
    const c = await generateKeyPair();
    const peers = new Map([[NODE, peer(NODE, a.publicKey)]]);
    expect((await grantEntitlement(s, ALICE, { groupId: G, nodeId: NODE, updatesUntil: '2027-01-01T00:00:00.000Z' }, peers)).ok).toBe(true);
    const later = await grantEntitlement(s, ALICE, { groupId: G, nodeId: NODE, updatesUntil: '2027-03-01T00:00:00.000Z' }, peers);
    expect(later.ok && later.entitlement).toMatchObject({ nodeKey: a.publicKey, updatesUntil: '2027-03-01T00:00:00.000Z' });
    expect(await moveGrantKeys(s, NODE, a.publicKey, c.publicKey)).toBe(1);
    expect((await readEntitlements(s, G))[0]).toMatchObject({ nodeKey: c.publicKey, updatesUntil: '2027-03-01T00:00:00.000Z' });
    expect(await moveGrantKeys(s, NODE, a.publicKey, c.publicKey)).toBe(0);
  });
});

describe('C6: the membership map is read as its own entries', () => {
  it('ATTACK: a copy from a peer named "constructor" is not taken for a node the person is a member of', async () => {
    const home = 'alice@aimeat-test-001-home';
    const storage = { getMemory: async () => null, getGHII: async () => ({ ghii: home }) } as unknown as Storage;
    const account = `${memberAccountName(home)}@constructor`;
    expect(await memberAccountCopyAccepted(storage, 'aimeat-test-001-home', 'constructor', { memberAccount: account, recipientGhii: account, deliveryGhii: home })).toBe(false);
  });

  it('USE KEPT: a copy from a node on the person\'s map is taken', async () => {
    const home = 'alice@aimeat-test-001-home';
    const other = 'aimeat-test-002-club';
    const map = { nodes: { [other]: { organisms: [], updated_at: 'x' } } };
    // The person lets that server sign them in, as everyone whose map names a server has done.
    const signIn = { scope: 'auth', dataPattern: '_identity', recipient: `node:${other}`, expires: null, status: 'active' };
    const storage = { getMemory: async () => ({ value: map }), getGHII: async () => ({ ghii: home }), listConsents: async () => [signIn] } as unknown as Storage;
    const account = `${memberAccountName(home)}@${other}`;
    expect(await memberAccountCopyAccepted(storage, 'aimeat-test-001-home', other, { memberAccount: account, recipientGhii: account, deliveryGhii: home })).toBe(true);
  });
});

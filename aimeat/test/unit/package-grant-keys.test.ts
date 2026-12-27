/**
 * @file test/unit/package-grant-keys.test.ts
 * @description A package grant is bound to the node's key (secaudit2026nov26; developer decision
 *   2026-11-28), against real SQLite for the grant records:
 *   - the grant record: a grant to an id that is not a peer names node.public_key or is refused
 *     NODE_KEY_REQUIRED; a grant to a peer copies the peer's key; a later change keeps the bound key;
 *     a seller may not bind another's grant to another key;
 *   - the pull: a request verified with the peer's key is served only when that is the grant's key, so
 *     a node id registered again under another key gets GRANT_KEY_MISMATCH and an empty listing;
 *   - a signed key rotation moves the bound grants; a rebind binds the author's own grants, or every
 *     grant of the node for an operator;
 *   - the start step binds the grants from before on positive evidence only and names the rest.
 * @usage pnpm exec vitest run test/unit/package-grant-keys.test.ts
 * @version-history
 *   v1.0.0 — 2026-11-28 — Initial (secaudit2026nov26). Against the code before the fix the grant to an
 *     unknown id was granted, the grant held no key, and the pull signed with the second key was served.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, PackageRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { signedPackageHeaders } from '../../src/services/packages/peer/package-node-auth.js';
import {
  grantEntitlement, readEntitlements, listEntitlements, resolveNodeRead, repositoryListing, type PackageEntitlement,
} from '../../src/services/packages/sale/package-entitlements.js';
import { writeGrant } from '../../src/services/package-grants/package-grant-shards.js';
import { moveGrantKeys, rebindNodeGrants } from '../../src/services/packages/sale/package-grant-keys.js';
import { bindPackageGrantKeysOnce, migrationKeyFor } from '../../src/services/packages/sale/package-grant-key-migration.js';
import { recordPeerOrigin } from '../../src/services/peer/origin.js';
import { listSecurityIncidents } from '../../src/services/security-incident.js';
import { packageTools } from '../../src/tool-dispatch/tool-call-defs-packages.js';

const REPO = 'aimeat-repo-001';
const NODE = 'aimeat-customer-001';
const G = 'kit::alice';
const G2 = 'other::bob';

const stores: SqliteStorage[] = [];
afterEach(() => { for (const s of stores.splice(0)) s.close(); });

/** A repository store: real memory records, and each package group's one private version. */
function repo(authors: Record<string, string> = { [G]: 'alice', [G2]: 'bob' }): SqliteStorage {
  const s = new SqliteStorage(':memory:');
  stores.push(s);
  (s as unknown as { listVersions: Storage['listVersions'] }).listVersions = (async (groupId: string) => {
    const author = authors[groupId];
    if (!author) return { versions: [], total: 0 };
    const v = { packageGroupId: groupId, version: '1.0.0', status: 'published', visibility: 'private', author, createdAt: '2026-01-01T00:00:00.000Z', name: groupId, description: '', category: 'utility', components: [] };
    return { versions: [v as unknown as PackageRecord], total: 1 };
  }) as Storage['listVersions'];
  return s;
}

const peer = (publicKey: string, status = 'active'): PeerInfo => ({
  nodeId: NODE, url: 'https://customer.example', publicKey, status, shareCatalogue: true,
} as unknown as PeerInfo);

const ALICE = { owner: 'alice', isOperator: false };
const BOB = { owner: 'bob', isOperator: false };
const OPERATOR = { owner: 'op', isOperator: true };

/** Headers a node holding `keys` signs a package request with, for the repository. */
async function signedBy(keys: { publicKey: string; privateKey: string }, groupId: string): Promise<Record<string, string>> {
  const nodeStore = { getNodeKey: async () => keys } as unknown as Storage;
  return signedPackageHeaders(nodeStore, { nodeId: NODE } as AimeatConfig, groupId, REPO, 'https://repo.example/v1/federation/packages');
}
const repoConfig = { packageRepository: true, nodeId: REPO, federationTimeoutMs: 100 };

describe('the grant record holds the node key', () => {
  it('a grant to an id that is not a peer, without node.public_key, is refused and writes nothing', async () => {
    const s = repo();
    const out = await grantEntitlement(s, ALICE, { groupId: G, nodeId: NODE }, new Map(), { repository: true });
    expect(out.ok === false && out.code).toBe('NODE_KEY_REQUIRED');
    expect(out.ok === false && out.message).toContain('node: { url, public_key }');
    expect(await readEntitlements(s, G)).toEqual([]);
  });

  it('a grant to a peer copies the peer\'s key; a later change keeps it after the peer\'s key changed', async () => {
    const s = repo();
    const a = await generateKeyPair();
    const c = await generateKeyPair();
    const peers = new Map([[NODE, peer(a.publicKey)]]);
    const first = await grantEntitlement(s, ALICE, { groupId: G, nodeId: NODE, note: 'order 1' }, peers);
    expect(first.ok && first.entitlement).toMatchObject({ nodeKey: a.publicKey, keyBoundVia: 'peer' });
    peers.set(NODE, peer(c.publicKey));
    const change = await grantEntitlement(s, ALICE, { groupId: G, nodeId: NODE, channel: 'beta' }, peers);
    expect(change.ok && change.entitlement.nodeKey).toBe(a.publicKey);
    const listed = await listEntitlements(s, ALICE, G, peers);
    expect(listed.ok && listed.entitlements[0]).toMatchObject({ keyState: 'needs_rebind', needsRebind: true });
  });

  it('a seller may not bind a grant it did not make to another key', async () => {
    const s = repo();
    const a = await generateKeyPair();
    const c = await generateKeyPair();
    await grantEntitlement(s, ALICE, { groupId: G, nodeId: NODE, updatesUntil: '2027-01-01T00:00:00.000Z' }, new Map([[NODE, peer(a.publicKey)]]));
    const out = await grantEntitlement(s, ALICE, { groupId: G, nodeId: NODE, updatesUntil: '2027-06-01T00:00:00.000Z', node: { url: 'https://customer.example', public_key: c.publicKey } },
      new Map(), { seller: 'shop-node', repository: true });
    expect(out.ok === false && out.code).toBe('GRANT_KEY_MISMATCH');
    expect((await readEntitlements(s, G))[0]?.nodeKey).toBe(a.publicKey);
  });

  it('a change to a grant bound to no key asks for the key', async () => {
    const s = repo();
    const a = await generateKeyPair();
    await writeGrant<PackageEntitlement>(s, G, NODE, { nodeId: NODE, updatesUntil: null, grantedAt: 'x', grantedBy: 'alice', updatedAt: 'x' });
    const out = await grantEntitlement(s, ALICE, { groupId: G, nodeId: NODE, note: 'renamed' }, new Map([[NODE, peer(a.publicKey)]]));
    expect(out.ok === false && out.code).toBe('NODE_KEY_REQUIRED');
  });
});

describe('the pull serves a grant only to its key', () => {
  it('a node id registered again under another key gets GRANT_KEY_MISMATCH and an empty listing; the bound key is served', async () => {
    const s = repo();
    const a = await generateKeyPair();
    const c = await generateKeyPair();
    const peers = new Map([[NODE, peer(a.publicKey)]]);
    await grantEntitlement(s, ALICE, { groupId: G, nodeId: NODE }, peers);
    // The peer is removed and another owner registers the id under key C.
    peers.set(NODE, peer(c.publicKey));
    const byC = await resolveNodeRead(s, repoConfig, peers, await signedBy(c, G), G);
    expect(byC).toMatchObject({ kind: 'refused', status: 403, code: 'GRANT_KEY_MISMATCH' });
    expect((await repositoryListing(s, NODE, { includePublic: false, nodeKey: c.publicKey })).map(r => r.group_id)).toEqual([]);
    peers.set(NODE, peer(a.publicKey));
    const byA = await resolveNodeRead(s, repoConfig, peers, await signedBy(a, G), G);
    expect(byA.kind).toBe('served');
    expect((await repositoryListing(s, NODE, { includePublic: false, nodeKey: a.publicKey })).map(r => r.group_id)).toEqual([G]);
  });

  it('a grant bound to no key is not served', async () => {
    const s = repo();
    const a = await generateKeyPair();
    await writeGrant<PackageEntitlement>(s, G, NODE, { nodeId: NODE, updatesUntil: null, grantedAt: 'x', grantedBy: 'alice', updatedAt: 'x' });
    const out = await resolveNodeRead(s, repoConfig, new Map([[NODE, peer(a.publicKey)]]), await signedBy(a, G), G);
    expect(out).toMatchObject({ kind: 'refused', code: 'GRANT_KEY_MISMATCH' });
  });
});

describe('rotation and rebind', () => {
  it('a signed rotation moves the grants bound to the old key and no other', async () => {
    const s = repo();
    const a = await generateKeyPair();
    const b = await generateKeyPair();
    const c = await generateKeyPair();
    await writeGrant<PackageEntitlement>(s, G, NODE, { nodeId: NODE, nodeKey: a.publicKey, updatesUntil: null, grantedAt: 'x', grantedBy: 'alice', updatedAt: 'x' });
    await writeGrant<PackageEntitlement>(s, G2, NODE, { nodeId: NODE, nodeKey: c.publicKey, updatesUntil: null, grantedAt: 'x', grantedBy: 'bob', updatedAt: 'x' });
    expect(await moveGrantKeys(s, NODE, a.publicKey, b.publicKey)).toBe(1);
    expect((await readEntitlements(s, G))[0]).toMatchObject({ nodeKey: b.publicKey, keyBoundVia: 'rotation' });
    expect((await readEntitlements(s, G2))[0]?.nodeKey).toBe(c.publicKey);
  });

  it('an author rebinds only their own grants; an operator rebinds every grant of the node', async () => {
    const s = repo();
    const a = await generateKeyPair();
    const b = await generateKeyPair();
    for (const [g, by] of [[G, 'alice'], [G2, 'bob']] as const) {
      await writeGrant<PackageEntitlement>(s, g, NODE, { nodeId: NODE, nodeKey: a.publicKey, updatesUntil: null, grantedAt: 'x', grantedBy: by, updatedAt: 'x' });
    }
    const deps = { storage: s, peers: new Map([[NODE, peer(b.publicKey)]]), timeoutMs: 100, thisNodeId: REPO };
    const own = await rebindNodeGrants(deps, ALICE, { nodeId: NODE, publicKey: b.publicKey });
    expect(own).toMatchObject({ ok: true, data: { rebound: [G], peer_key: 'matches' } });
    expect((await readEntitlements(s, G2))[0]?.nodeKey).toBe(a.publicKey);
    const none = await rebindNodeGrants(deps, { owner: 'carol', isOperator: false }, { nodeId: NODE, publicKey: b.publicKey });
    expect(none.ok === false && none.code).toBe('NOT_FOUND');
    const all = await rebindNodeGrants(deps, OPERATOR, { nodeId: NODE, publicKey: b.publicKey });
    expect(all).toMatchObject({ ok: true, data: { rebound: [G2], unchanged: 1 } });
    const bad = await rebindNodeGrants(deps, OPERATOR, { nodeId: NODE, publicKey: 'not-a-key' });
    expect(bad.ok === false && bad.code).toBe('INVALID_PEER_KEY');
    void BOB;
  });
});

describe('the CLI dispatch of aimeat_package_entitlements { action: "rebind" }', () => {
  it('posts node.public_key and node.url to the rebind route', async () => {
    const def = packageTools.find(t => t.name === 'aimeat_package_entitlements')!;
    const sent: Array<{ method: string; path: string; body: unknown }> = [];
    const record = (method: string) => async (path: string, body?: unknown) => { sent.push({ method, path, body }); return { ok: true, data: {} }; };
    const client = { get: record('GET'), post: record('POST'), put: record('PUT'), delete: record('DELETE'), patch: record('PATCH') };
    await def.handler({ client, config: {}, agentPath: '' } as never, { action: 'rebind', node_id: NODE, node: { public_key: 'KEY', url: 'https://customer.example' } });
    expect(sent).toEqual([{ method: 'POST', path: `/v1/package-entitlements/${NODE}/rebind`, body: { public_key: 'KEY', url: 'https://customer.example' } }]);
  });
});

describe('the start step binds the grants from before on positive evidence only', () => {
  const grant = { nodeId: NODE, grantedAt: '2026-10-01T00:00:00.000Z' };
  const origin = (by: string, provenAt: string, groupId?: string) => ({
    nodeId: NODE, source: 'package-grant' as const, by, ...(groupId ? { groupId } : {}), url: 'https://x.example', publicKey: 'k', proof: 'node-card' as const, requestedAt: provenAt, provenAt,
  });

  it('the rule: an active peer with no origin, the same author, or registered before the grant binds; another author after the grant does not', async () => {
    const k = (await generateKeyPair()).publicKey;
    const active = { status: 'active', publicKey: k };
    expect(migrationKeyFor(grant, G, 'alice', { peer: active, originIsAuthorsSeller: false })).toEqual({ key: k });
    expect(migrationKeyFor(grant, G, 'alice', { peer: active, origin: origin('alice', '2026-11-01T00:00:00.000Z'), originIsAuthorsSeller: false })).toEqual({ key: k });
    expect(migrationKeyFor(grant, G, 'alice', { peer: active, origin: origin('bob', '2026-09-01T00:00:00.000Z', G2), originGroupAuthor: 'bob', originIsAuthorsSeller: false })).toEqual({ key: k });
    expect(migrationKeyFor(grant, G, 'alice', { peer: active, origin: origin('shop-node', '2026-11-01T00:00:00.000Z'), originIsAuthorsSeller: true })).toEqual({ key: k });
    expect(migrationKeyFor(grant, G, 'alice', { peer: active, origin: origin('bob', '2026-11-01T00:00:00.000Z', G2), originGroupAuthor: 'bob', originIsAuthorsSeller: false })).toHaveProperty('reason');
    expect(migrationKeyFor(grant, G, 'alice', { peer: { status: 'suspended', publicKey: k }, originIsAuthorsSeller: false })).toHaveProperty('reason');
    expect(migrationKeyFor(grant, G, 'alice', { originIsAuthorsSeller: false })).toHaveProperty('reason');
  });

  it('binds what it can, names the rest on the Security page, and runs once', async () => {
    const s = repo({ [G]: 'alice', [G2]: 'bob', 'third::alice': 'alice' });
    const a = await generateKeyPair();
    const other = 'aimeat-customer-002';
    await s.saveFederationPeer({ ...peer(a.publicKey), addedAt: 'x', lastSeen: 'x' } as never);
    await s.saveFederationPeer({ ...peer(a.publicKey), nodeId: other, addedAt: 'x', lastSeen: 'x' } as never);
    // `other` was registered by bob's grant after alice's grant was made.
    await recordPeerOrigin(s, { ...origin('bob', '2026-11-01T00:00:00.000Z', G2), nodeId: other, publicKey: a.publicKey });
    const legacy = (nodeId: string): PackageEntitlement => ({ nodeId, updatesUntil: null, grantedAt: grant.grantedAt, grantedBy: 'alice', updatedAt: 'x' });
    await writeGrant(s, G, NODE, legacy(NODE));
    await writeGrant(s, G, other, legacy(other));
    await writeGrant(s, 'third::alice', 'aimeat-gone-003', legacy('aimeat-gone-003'));
    const out = await bindPackageGrantKeysOnce(s, { nodeId: REPO });
    expect(out?.bound).toBe(1);
    expect(out?.unbound.map(u => u.nodeId).sort()).toEqual(['aimeat-customer-002', 'aimeat-gone-003']);
    const byNode = Object.fromEntries((await readEntitlements(s, G)).map(e => [e.nodeId, e]));
    expect(byNode[NODE]).toMatchObject({ nodeKey: a.publicKey, keyBoundVia: 'migration' });
    expect(byNode[other]?.nodeKey).toBeUndefined();
    const incidents = await listSecurityIncidents(s, { nodeId: REPO } as AimeatConfig);
    expect(incidents.items.some(i => i.type === 'package_grants_unbound' && i.detail.includes('aimeat-gone-003'))).toBe(true);
    expect(await bindPackageGrantKeysOnce(s, { nodeId: REPO })).toBeNull();
  });
});

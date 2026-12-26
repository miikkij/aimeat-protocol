/**
 * @file test/unit/federation-anchor-bad-publication.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an anchor publishes wrongly harms only what that anchor vouches for
 *   (anchor/operations.ts, anchor/store.ts; security review portion 46):
 *   1. A signed revocation list in the wrong form is that anchor's error: the anchors after it are read
 *      and the links a network made still get their relations again.
 *   2. A publication without the list this node has seen, or with an older one, keeps the held list.
 *   3. An anchor's vouch for a network it runs itself counts for nothing; another anchor's does.
 *   4. No ceiling, and no relation, across an agreement this node cannot read.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-anchor-bad-publication.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 46: F-90d21429d4, F-e1cb9592a7, F-a3abf909b8).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
/** What each stubbed anchor answers at GET /v1/federation/anchor, by its address. */
const net = new Map<string, unknown>();
vi.mock('../../src/utils/peer-fetch-named.js', async () => ({ peerFetchNamed: (await import('../../src/utils/peer-fetch.js')).peerFetch }));
vi.mock('../../src/utils/peer-fetch.js', async () => ({
  PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
  peerFetch: async (url: string) => {
    const json = { success: true, data: net.get(new URL(url).hostname) };
    return { ok: true, status: 200, headers: new Headers(), text: JSON.stringify(json), json };
  },
}));
vi.mock('../../src/utils/url-validator.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/utils/url-validator.js')>()),
  validateOutboundUrl: async () => ({ valid: true }),
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { MEMBERSHIP_KIND, RULES_KIND, signDocument, type MembershipCredential, type NetworkRules } from '../../src/services/federation/network/documents.js';
import { saveMembership, type Membership } from '../../src/services/federation/network/store.js';
import { acceptConnection } from '../../src/services/federation/network/member.js';
import { ANCHOR_REVOCATIONS_KIND, NETWORK_VOUCH_KIND, type NetworkVouch } from '../../src/services/federation/anchor/internal/documents.js';
import { ANCHOR_NS, cappedForMembership, ceilingForMembership, networkVouchTier, readCache, writeTrusted } from '../../src/services/federation/anchor/internal/store.js';
import { anchorStatus, syncAnchors } from '../../src/services/federation/anchor/operations.js';

type Keys = { publicKey: string; privateKey: string };
const day = 86_400_000;
const at = (days: number) => new Date(Date.now() + days * day).toISOString();
const A = 'anchor-a';
const B = 'anchor-b';
const HUB = 'aimeat-bad-hub';
const X = 'aimeat-bad-xavier';
const keys: Record<string, Keys> = {};
let storage: Storage;
const peers = new Map<string, PeerInfo>();
const base = { nodeId: 'aimeat-bad-self', baseUrl: 'https://self.test', federationTimeoutMs: 1000, genesisUrl: null };
const member = { ...base, federationUnvouchedNetworkTier: 'member' as const };
const contact = { ...base, federationUnvouchedNetworkTier: 'contact' as const };
const ref = { network: 'pnet', hub: HUB, hubKey: 'hub-key' };

const signedBy = async (who: string, doc: object) => signDocument({ getNodeKey: async () => keys[who] } as never, doc as never);
const vouch = (anchor: string, over: Partial<NetworkVouch> = {}): NetworkVouch => ({
  kind: NETWORK_VOUCH_KIND, serial: `v-${anchor}`, anchor, network: ref.network, hub: ref.hub, hub_key: ref.hubKey, tier: 'member', issued_at: at(-3), valid_until: at(30), ...over,
});
const list = (anchor: string, serials: unknown, issued_at: string) => signedBy(anchor, { kind: ANCHOR_REVOCATIONS_KIND, anchor, serials, issued_at });
const publish = (anchor: string, vouches: unknown[], revocations: unknown) => { net.set(`${anchor}.test`, { node_id: anchor, vouches, revocations }); };
const sync = (config: object = contact) => syncAnchors({ storage, config: config as never, peers }, { force: true });

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  for (const id of [A, B]) keys[id] = await generateKeyPair();
}, 60_000);
beforeEach(async () => {
  net.clear();
  for (const r of await storage.listMemory(ANCHOR_NS, { limit: 100 })) await storage.deleteMemory(ANCHOR_NS, r.key);
  await writeTrusted(storage, () => ({
    seeded: true, anchors: [A, B].map(id => ({ node_id: id, url: `https://${id}.test`, public_key: keys[id].publicKey, pq_public_key: null, added_at: at(-9), source: 'operator' as const })),
  }));
});
afterAll(async () => { await (storage as unknown as { close?: () => void | Promise<void> }).close?.(); });

describe('one anchor whose revocation list is in the wrong form', () => {
  it('does not stop the anchor after it, and shows its own error', async () => {
    publish(A, [], await list(A, null, at(0)));
    publish(B, [await signedBy(B, vouch(B))], null);
    const first = await sync();
    expect(first).toMatchObject({ ran: true, fetched: [B], failed: [A] });
    expect(await networkVouchTier(storage, ref)).toEqual({ tier: 'member', by: [B] });

    // B takes its vouch back; that arrives here although A is still broken.
    publish(B, [await signedBy(B, vouch(B))], await list(B, [`v-${B}`], at(0)));
    await sync();
    expect(await networkVouchTier(storage, ref)).toBeNull();
    const shown = (await anchorStatus({ storage, config: contact as never })).anchors as Array<{ node_id: string; error: string | null }>;
    expect(shown.find(a => a.node_id === A)?.error).toMatch(/not in the right form/);
    expect(shown.find(a => a.node_id === B)?.error).toBeNull();
  });

  it('does not stop the links of a network from getting their relations again', async () => {
    const hub = await generateKeyPair();
    const rules: NetworkRules = {
      kind: RULES_KIND, network: 'pnet', hub: HUB, hub_url: `https://${HUB}.test`, name: 'pnet', version: 1, issued_at: at(0),
      roles: [{ id: 'sisainen', name: 'Sisainen', tier: 'member', ttl_days: 30, connects_to: '*', flags: { shareCatalogue: true, replicateMemory: true, allowRouting: true, allowMessaging: true } }],
    } as NetworkRules;
    const text = JSON.stringify(rules);
    const m = await saveMembership(storage, {
      network: 'pnet', hub: HUB, hubUrl: `https://${HUB}.test`, hubPublicKey: hub.publicKey, role: 'sisainen', serial: 's-1', expiresAt: at(9), credential: { text: '{}', signature: 'x' },
      rulesVersion: 1, rules: { text, signature: await sign(hub.privateKey, text) }, revocationsVersion: 1, joinedAt: at(0), connections: [],
    } as Membership);
    const credential = {
      kind: MEMBERSHIP_KIND, network: 'pnet', hub: HUB, node_id: X, node_url: `https://${X}.test`, public_key: `${X}-key`, role: 'sisainen', tags: [], serial: 'c-1', rules_version: 1, issued_at: at(0), expires_at: at(9),
    } as MembershipCredential;
    expect((await acceptConnection({ storage, peers, config: member }, { membership: m, rules, credential })).ok).toBe(true);
    expect(peers.get(X)).toMatchObject({ tier: 'member', allowRouting: true });

    // The operator lowers the tier of a network nobody vouches for, while anchor A is broken.
    publish(A, [], await list(A, { length: 1 }, at(0)));
    publish(B, [], null);
    const out = await sync(contact);
    expect(out.reapplied).toBe(1);
    expect(peers.get(X)).toMatchObject({ tier: 'contact', allowRouting: false });
  });
});

describe('a publication without the revocation list held here', () => {
  it('keeps what the anchor took back, and shows an error, until a list as new as the held one comes', async () => {
    const v = await signedBy(A, vouch(A));
    const old = await list(A, [], at(-2));
    publish(B, [], null);
    publish(A, [v], await list(A, [`v-${A}`], at(-1)));
    await sync();
    expect(await networkVouchTier(storage, ref)).toBeNull();

    for (const replay of [null, old]) {
      publish(A, [v], replay);
      expect((await sync()).failed).toEqual([A]);
      expect(await networkVouchTier(storage, ref)).toBeNull();
      expect((await readCache(storage, A))?.revoked).toEqual([`v-${A}`]);
      expect((await readCache(storage, A))?.error).toMatch(/list of vouches it took back/);
    }

    // The anchor's own newer list and a new vouch: read as before.
    publish(A, [await signedBy(A, vouch(A, { serial: 'v-new' }))], await list(A, [`v-${A}`], at(0)));
    expect((await sync()).fetched).toEqual([A, B]);
    expect(await networkVouchTier(storage, ref)).toEqual({ tier: 'member', by: [A] });
    expect((await readCache(storage, A))?.error).toBeUndefined();
  });

  it('is no error from an anchor that never took a vouch back', async () => {
    publish(A, [await signedBy(A, vouch(A))], null);
    publish(B, [], null);
    for (let i = 0; i < 2; i++) expect((await sync()).fetched).toEqual([A, B]);
    expect(await networkVouchTier(storage, ref)).toEqual({ tier: 'member', by: [A] });
  });
});

describe('a vouch for a network the anchor runs itself', () => {
  it('counts for nothing; the vouch of another anchor for the same network counts', async () => {
    const own = { network: 'anet', hub: A, hub_key: keys[A].publicKey };
    const ownRef = { network: 'anet', hub: A, hubKey: keys[A].publicKey };
    publish(A, [await signedBy(A, vouch(A, own)), await signedBy(A, vouch(A, { serial: 'v-other' }))], null);
    publish(B, [], null);
    await sync();
    expect(await networkVouchTier(storage, ownRef)).toBeNull();
    expect(await networkVouchTier(storage, ref)).toEqual({ tier: 'member', by: [A] });

    publish(B, [await signedBy(B, vouch(B, own))], null);
    await sync();
    expect(await networkVouchTier(storage, ownRef)).toEqual({ tier: 'member', by: [B] });
  });

  it('counts for nothing from a cache an earlier version kept', async () => {
    const v = vouch(A, { network: 'anet', hub: A, hub_key: 'k' });
    await storage.setMemory({ key: `cache.${A}`, ownerGaii: ANCHOR_NS, value: { node_id: A, fetched_at: at(0), good_at: at(0), network_vouches: [v], anchor_vouches: [], revoked: [] }, visibility: 'private', tags: ['t'], version: 1, createdAt: at(0), updatedAt: at(0) } as never);
    expect(await networkVouchTier(storage, { network: 'anet', hub: A, hubKey: 'k' })).toBeNull();
  });
});

describe('a relation across an agreement this node cannot read', () => {
  it('has no ceiling and is not given; a relation inside the own network is', async () => {
    const m = { network: 'pnet', hub: HUB, hubPublicKey: 'hub-key', agreements: [{ id: 'agr-1', signed: { text: '{', signatures: {} } }] } as unknown as Membership;
    const relation = { tier: 'contact' as const, flags: { allowMessaging: true } as never };
    for (const id of ['agr-1', 'agr-gone']) {
      expect(await ceilingForMembership(storage, member, m, id)).toBeNull();
      expect(await cappedForMembership(storage, member, m, relation, id)).toBeNull();
    }
    expect(await ceilingForMembership(storage, member, m)).toBe('member');
    expect(await cappedForMembership(storage, member, m, relation)).toEqual(relation);
  });
});

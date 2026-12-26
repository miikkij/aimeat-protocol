/**
 * @file test/unit/federation-anchor-ceiling-prover.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Change-prover run on federation phase 5.5 (anchors), held as regression tests. A lower ceiling
 *   reaches the links a network already made (anchor/operations.ts: each round gives every link a network made
 *   its relation again):
 *   1. The operator lowers federation.unvouched_network_tier: the links of an unvouched network follow.
 *   2. The vouch for the PARTNER network of an agreement goes away: a link across that agreement follows.
 *   3. A connect across an agreement to a node another network already linked holds the partner network's
 *      ceiling (relations.ts takes the agreement of the relation being added).
 *   SQLite by default; with DATABASE_URL set, PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-anchor-ceiling-prover.test.ts
 * @version-history
 *   v1.1.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.1.0 — 2026-12-15 — The three cases held after the fix; test 3's rows are cleaned up too.
 *   v1.0.0 — 2026-12-15 — Initial (change-prover run on federation phase 5.5).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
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
import type { PeerInfo } from '../../src/services/federation.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { RULES_KIND, MEMBERSHIP_KIND, signDocument, type NetworkRules, type MembershipCredential } from '../../src/services/federation/network/documents.js';
import { AGREEMENT_KIND, type NetworkAgreement } from '../../src/services/federation/network/agreement.js';
import { NETWORK_GAII, saveMembership, type Membership } from '../../src/services/federation/network/store.js';
import { acceptConnection } from '../../src/services/federation/network/member.js';
import { NETWORK_VOUCH_KIND, type NetworkVouch } from '../../src/services/federation/anchor/internal/documents.js';
import { ANCHOR_NS, ceilingForMembership, networkCeiling, writeTrusted } from '../../src/services/federation/anchor/internal/store.js';
import { syncAnchors } from '../../src/services/federation/anchor/operations.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('federation-anchor-ceiling-prover');

const SQLITE_PATH = `./test/.federation-anchor-ceiling-prover-${process.pid}.db`;
let storage: Storage;
const THIS = 'aimeat-cp-self';
const ANCHOR = 'aimeat-cp-anchor';
const X = 'aimeat-cp-xavier';
const Y = 'aimeat-cp-yara';
const HUB_P = 'aimeat-cp-hub-p';
const HUB_Q = 'aimeat-cp-hub-q';
const HUB_Z = 'aimeat-cp-hub-z';
const AGR = 'agr-cp-1';
const day = 86_400_000;
const expires = () => new Date(Date.now() + day).toISOString();
const role = { id: 'sisainen', name: 'Sisainen', tier: 'member' as const, ttl_days: 30, connects_to: '*' as const,
  flags: { shareCatalogue: true, replicateMemory: true, allowRouting: true, allowMessaging: true } };

async function signed(privateKey: string, doc: object) {
  const text = JSON.stringify(doc);
  return { text, signature: await sign(privateKey, text) };
}

async function membershipOf(hub: string, network: string, keys: { publicKey: string; privateKey: string }, agreements?: Membership['agreements']): Promise<{ m: Membership; rules: NetworkRules }> {
  const rules: NetworkRules = {
    kind: RULES_KIND, network, hub, hub_url: `https://${hub}.test`, name: network, version: 1, issued_at: new Date().toISOString(), roles: [role],
  };
  const m: Membership = {
    network, hub, hubUrl: `https://${hub}.test`, hubPublicKey: keys.publicKey, role: 'sisainen', serial: `s-${hub}`,
    expiresAt: expires(), credential: { text: '{}', signature: 'x' },
    rulesVersion: 1, rules: await signed(keys.privateKey, rules), revocationsVersion: 1,
    joinedAt: new Date().toISOString(), connections: [], ...(agreements ? { agreements } : {}),
  };
  return { m: await saveMembership(storage, m), rules };
}

const credOf = (node: string, hub: string, network: string): MembershipCredential => ({
  kind: MEMBERSHIP_KIND, network, hub, node_id: node, node_url: `https://${node}.test`, public_key: `${node}-key`,
  role: 'sisainen', tags: [], serial: `c-${node}`, rules_version: 1, issued_at: new Date().toISOString(), expires_at: expires(),
});

const baseConfig = { nodeId: THIS, baseUrl: 'https://self.test', federationTimeoutMs: 1000, genesisUrl: null };

beforeAll(async () => {
  storage = process.env.DATABASE_URL
    ? await createStorage({ provider: 'postgres-kysely', dbUrl: process.env.DATABASE_URL })
    : await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
}, 60_000);

afterAll(async () => {
  for (const k of [`network.member.${HUB_P}.pnet`, `network.member.${HUB_Q}.qnet`, `network.applied.${X}`, `network.applied.${Y}`, 'network.member.aimeat-cp-hub-r.rnet', 'network.member.aimeat-cp-hub-q2.q2net', 'network.applied.aimeat-cp-wendy']) await storage.deleteMemory(NETWORK_GAII, k).catch(() => {});
  for (const k of ['trusted', 'synced', `cache.${ANCHOR}`]) await storage.deleteMemory(ANCHOR_NS, k).catch(() => {});
  for (const id of [X, Y, 'aimeat-cp-wendy']) await storage.deleteFederationPeer(id).catch(() => {});
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* scratch */ } }
});

describe('a lower ceiling reaches the links a network made', () => {
  it('1. the operator lowers federation.unvouched_network_tier to contact: the link of an unvouched network follows', async () => {
    const peers = new Map<string, PeerInfo>();
    const p = await membershipOf(HUB_P, 'pnet', await generateKeyPair());
    const before = { ...baseConfig, federationUnvouchedNetworkTier: 'member' as const };
    const made = await acceptConnection({ storage, peers, config: before }, { membership: p.m, rules: p.rules, credential: credOf(X, HUB_P, 'pnet') });
    expect(made.ok).toBe(true);
    expect(peers.get(X)?.tier).toBe('member');

    // The operator sets federation.unvouched_network_tier = contact; the next round runs with it.
    const after = { ...baseConfig, federationUnvouchedNetworkTier: 'contact' as const };
    await syncAnchors({ storage, config: after as never, peers }, { force: true });
    expect((await networkCeiling(storage, after, { network: 'pnet', hub: HUB_P, hubKey: p.m.hubPublicKey })).tier).toBe('contact');
    expect({ tier: peers.get(X)?.tier, allowRouting: peers.get(X)?.allowRouting }).toEqual({ tier: 'contact', allowRouting: false });
  });

  it('2. the vouch for the partner network of an agreement goes away: the link across it follows', async () => {
    const peers = new Map<string, PeerInfo>();
    const anchorKeys = await generateKeyPair();
    const qKeys = await generateKeyPair();
    const zKeys = await generateKeyPair();
    await writeTrusted(storage, () => ({ seeded: true, anchors: [{ node_id: ANCHOR, url: 'https://anchor.test', public_key: anchorKeys.publicKey, pq_public_key: null, added_at: new Date().toISOString(), source: 'operator' }] }));
    const doc: NetworkAgreement = {
      kind: AGREEMENT_KIND, id: AGR, version: 1, valid_until: new Date(Date.now() + 30 * day).toISOString(), at: new Date().toISOString(),
      sides: [
        { network: 'qnet', hub: HUB_Q, hub_url: `https://${HUB_Q}.test`, hub_key: qKeys.publicKey, hub_pq_key: null, map: { sisainen: 'sisainen' } },
        { network: 'znet', hub: HUB_Z, hub_url: `https://${HUB_Z}.test`, hub_key: zKeys.publicKey, hub_pq_key: null, map: { sisainen: 'sisainen' } },
      ],
    } as NetworkAgreement;
    const text = JSON.stringify(doc);
    const agreement = { text, signatures: { [HUB_Q]: { signature: await sign(qKeys.privateKey, text) }, [HUB_Z]: { signature: await sign(zKeys.privateKey, text) } } };
    const q = await membershipOf(HUB_Q, 'qnet', qKeys, [{ id: AGR, signed: agreement }] as Membership['agreements']);

    const live = { issued_at: new Date(Date.now() - day).toISOString(), valid_until: new Date(Date.now() + 30 * day).toISOString() };
    const vouch = (network: string, hub: string, hub_key: string): NetworkVouch => ({ kind: NETWORK_VOUCH_KIND, serial: `v-${network}`, anchor: ANCHOR, network, hub, hub_key, tier: 'member', ...live });
    const signer = { getNodeKey: async () => anchorKeys } as never;
    const qVouch = await signDocument(signer, vouch('qnet', HUB_Q, qKeys.publicKey));
    const zVouch = await signDocument(signer, vouch('znet', HUB_Z, zKeys.publicKey));
    const config = { ...baseConfig, federationUnvouchedNetworkTier: 'contact' as const };

    // The anchor vouches for both networks at member: the link across the agreement is member.
    net.publication = { node_id: ANCHOR, vouches: [qVouch, zVouch], revocations: null };
    await syncAnchors({ storage, config: config as never, peers }, { force: true });
    const made = await acceptConnection({ storage, peers, config }, { membership: q.m, rules: q.rules, credential: credOf(Y, HUB_Q, 'qnet'), agreement: { id: AGR, partnerRole: 'sisainen' } });
    expect(made.ok).toBe(true);
    expect(peers.get(Y)?.tier).toBe('member');

    // The anchor stops vouching for the partner network; the own network keeps its vouch.
    net.publication = { node_id: ANCHOR, vouches: [qVouch], revocations: null };
    await syncAnchors({ storage, config: config as never, peers }, { force: true });
    expect(await ceilingForMembership(storage, config, q.m, AGR)).toBe('contact');
    expect({ tier: peers.get(Y)?.tier, allowRouting: peers.get(Y)?.allowRouting }).toEqual({ tier: 'contact', allowRouting: false });
  });

  it('3. a connect across an agreement to a node another network already linked: the partner ceiling holds', async () => {
    const peers = new Map<string, PeerInfo>();
    const anchorKeys = await generateKeyPair();
    const q2Keys = await generateKeyPair();
    const z2Keys = await generateKeyPair();
    await writeTrusted(storage, () => ({ seeded: true, anchors: [{ node_id: ANCHOR, url: 'https://anchor.test', public_key: anchorKeys.publicKey, pq_public_key: null, added_at: new Date().toISOString(), source: 'operator' }] }));
    const doc = {
      kind: AGREEMENT_KIND, id: 'agr-cp-2', version: 1, valid_until: new Date(Date.now() + 30 * day).toISOString(), at: new Date().toISOString(),
      sides: [
        { network: 'q2net', hub: 'aimeat-cp-hub-q2', hub_url: 'https://q2.test', hub_key: q2Keys.publicKey, hub_pq_key: null, map: { sisainen: 'sisainen' } },
        { network: 'z2net', hub: 'aimeat-cp-hub-z2', hub_url: 'https://z2.test', hub_key: z2Keys.publicKey, hub_pq_key: null, map: { sisainen: 'sisainen' } },
      ],
    };
    const text = JSON.stringify(doc);
    const agreement = { text, signatures: { 'aimeat-cp-hub-q2': { signature: await sign(q2Keys.privateKey, text) }, 'aimeat-cp-hub-z2': { signature: await sign(z2Keys.privateKey, text) } } };
    const q2 = await membershipOf('aimeat-cp-hub-q2', 'q2net', q2Keys, [{ id: 'agr-cp-2', signed: agreement }] as Membership['agreements']);
    const r = await membershipOf('aimeat-cp-hub-r', 'rnet', await generateKeyPair());

    // The anchor vouches for q2net only: q2net gets member, z2net and rnet the setting, contact.
    const live = { issued_at: new Date(Date.now() - day).toISOString(), valid_until: new Date(Date.now() + 30 * day).toISOString() };
    const v: NetworkVouch = { kind: NETWORK_VOUCH_KIND, serial: 'v-q2net', anchor: ANCHOR, network: 'q2net', hub: 'aimeat-cp-hub-q2', hub_key: q2Keys.publicKey, tier: 'member', ...live };
    net.publication = { node_id: ANCHOR, vouches: [await signDocument({ getNodeKey: async () => anchorKeys } as never, v)], revocations: null };
    const config = { ...baseConfig, federationUnvouchedNetworkTier: 'contact' as const };
    await syncAnchors({ storage, config: config as never, peers }, { force: true });

    // Network rnet links W first, at contact.
    const W = 'aimeat-cp-wendy';
    expect((await acceptConnection({ storage, peers, config }, { membership: r.m, rules: r.rules, credential: credOf(W, 'aimeat-cp-hub-r', 'rnet') })).ok).toBe(true);
    expect(peers.get(W)?.tier).toBe('contact');

    // W, also a member of z2net, connects across the agreement: z2net is unvouched, so the part is contact.
    const across = await acceptConnection({ storage, peers, config }, { membership: q2.m, rules: q2.rules, credential: credOf(W, 'aimeat-cp-hub-q2', 'q2net'), agreement: { id: 'agr-cp-2', partnerRole: 'sisainen' } });
    expect(across.ok && across.answer.tier).toBe('contact');
    expect({ tier: peers.get(W)?.tier, allowRouting: peers.get(W)?.allowRouting }).toEqual({ tier: 'contact', allowRouting: false });
  });
});

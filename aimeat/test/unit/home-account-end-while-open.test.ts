/**
 * @file test/unit/home-account-end-while-open.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The end of a connected home account, or the erasure of the account at home, while an answer of
 *   the joined AIMEAT is on its way: the late answer writes nothing on the person's membership map
 *   (services/home-link/home-account.ts, services/federation-acts/forward.ts), and the erasure leaves
 *   no record that names the person in the bin.
 * @usage cd aimeat && pnpm exec vitest run test/unit/home-account-end-while-open.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { PeerInfo } from '../../src/services/federation.js';
import type { Storage } from '../../src/storage/interface.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';

const HOME = 'aimeat-unit-home';
const ONLINE = 'aimeat-unit-online';
const TEAM = { id: 'org-secret-team', name: 'Secret team', role: 'member' };

type Answer = { ok: true; status: number; json: unknown };
let answer: (url: string, body: Record<string, unknown>) => Promise<Answer>;
vi.mock('../../src/utils/peer-fetch.js', async (orig) => ({
  ...(await orig<object>()),
  peerFetch: (url: string, init: { body: string }) => answer(url, JSON.parse(init.body) as Record<string, unknown>),
}));

const { forwardToolCall } = await import('../../src/services/federation-acts/forward.js');
const { inputHash, signReceipt } = await import('../../src/services/federation/member-act/wire.js');
const { MEMBERSHIPS_KEY, readMemberships } = await import('../../src/services/member-account/memberships.js');
const { recordMembershipsWhile, sameAccount } = await import('../../src/services/federation/member-act/memberships.js');
const { endAccountLink, forgetLinkedAccount, refreshAccountLink } = await import('../../src/services/home-link/home-account.js');
const { changeAccountLink } = await import('../../src/services/home-link-record/link-store.js');
const { registerHomeLinks } = await import('../../src/services/home-link-record/registry.js');
const { forgetHomeComputersOf } = await import('../../src/services/home-link/ops.js');
const { NS_PEER_ORIGIN, recordPeerOrigin } = await import('../../src/services/peer/origin.js');
const { deriveTierFlags } = await import('../../src/services/federation-record/tiers.js');
const { eraseOwner } = await import('../../src/services/owner/erasure.js');

requirePostgresWhenAsked('home-account-end-while-open');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: HOME, registrationMode: 'open' } as AimeatConfig;
let online: { publicKey: string; privateKey: string };
beforeAll(async () => { const k = await generateKeyPair(); await initNodeKeys(k.publicKey, k.privateKey); setThisNodeId(HOME); online = await generateKeyPair(); });

const now = () => new Date().toISOString();
async function register(s: Storage, name: string): Promise<void> {
  await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now() });
  await s.createGHII({ ghii: `${name}@${HOME}`, username: name, nodeId: HOME, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: now(), updatedAt: now() });
}
const none = { ok: true as const, status: 200, json: { data: { enabled: true, account: null, organisms: [] } } };

describe.each(names)('the end while an answer is on its way (%s)', (provider) => {
  async function linked(): Promise<{ s: Storage; name: string; ghii: string }> {
    const s = storageOf(provider);
    const k = await generateKeyPair();
    if (!await s.getNodeKey()) await s.setNodeKey(k.publicKey, k.privateKey);
    const name = `alice${Math.random().toString(36).slice(2, 10)}`;
    await register(s, name);
    const ghii = `${name}@${HOME}`;
    const created = new Date((await s.getGHII(ghii))!.createdAt).toISOString();
    await changeAccountLink({ storage: s, config }, null, () => ({
      try_id: name, state: 'linked', ghii, created_at: created, url: 'http://online.test', node_id: ONLINE, asked_at: now(),
      account: `alice@${ONLINE}`, rights: { write: true, notes: true, messages: false }, linked_at: now(),
    }));
    return { s, name, ghii };
  }

  it('the person ends it during a call: the map at home has nothing of the other AIMEAT', async () => {
    const { s, ghii } = await linked();
    const deps = { storage: s, config };
    answer = async (url, b) => {
      if (!url.endsWith('/v1/federation/act')) return none;
      await endAccountLink(deps);
      const receipt = await signReceipt(online.privateKey, {
        request_id: String(b.request_id), node: ONLINE, home: HOME, ghii, agent: String(b.agent), tool: String(b.tool), status: 200, result_hash: inputHash({ done: true }), at: now(),
      });
      return { ok: true, status: 200, json: { data: { ok: true, status: 200, result: { done: true }, memberships: [TEAM], receipt } } };
    };
    const peers = new Map([[ONLINE, { nodeId: ONLINE, url: 'http://online.test', status: 'active', publicKey: online.publicKey, tier: 'member' } as unknown as PeerInfo]]);
    const out = await forwardToolCall({ ...deps, peers }, { principal: ghii, ownerGhii: ghii, scopes: ['*'] }, { node: ONLINE, tool: 'aimeat_organism_list', input: {} });
    expect(out.ok, JSON.stringify(out)).toBe(true);
    expect((await readMemberships(s, ghii)).nodes).toEqual({});
  });

  it('the account is erased while this node asks how it stands: the next account of the name finds no map', async () => {
    const { s, name, ghii } = await linked();
    const deps = { storage: s, config };
    registerHomeLinks(HOME, { closeForNode: () => {}, closeForOwner: () => {}, leaveJoined: async () => false, forgetAccount: g => forgetLinkedAccount(deps, g) });
    let erased: Promise<unknown> = Promise.resolve();
    answer = async (_url, b) => {
      if (b.ask !== 'status') return none;
      // The erasure runs while the answer is on its way; it ends when the account's rows are gone.
      erased = eraseOwner(s, HOME, name, config);
      for (let i = 0; i < 400 && await s.getOwner(name); i++) await new Promise(r => { setTimeout(r, 10); });
      expect(await s.getOwner(name), 'the account is erased').toBeNull();
      return { ok: true, status: 200, json: { data: { enabled: true, account: { ghii: `alice@${ONLINE}`, rights: { write: true, notes: true, messages: false }, allowed_at: now() }, organisms: [TEAM] } } };
    };
    await refreshAccountLink(deps);
    await erased;
    await register(s, name);
    expect((await readMemberships(s, ghii)).nodes).toEqual({});
    // Nothing waits in the bin either: a restore finds no record.
    expect(await s.restoreMemory(`system@${HOME}`, 'home.account'), 'the connection is not in the bin').toBe(false);
    expect(await s.restoreMemory(ghii, MEMBERSHIPS_KEY), 'the map is not in the bin').toBe(false);
  });

  it('an answer for an account erased while it was written leaves no map', async () => {
    const { s, name, ghii } = await linked();
    const made = (await s.getGHII(ghii))!.createdAt;
    let asked = 0;
    await recordMembershipsWhile(s, ghii, ONLINE, [TEAM], async () => {
      if (++asked === 2) await eraseOwner(s, HOME, name, config);
      return sameAccount(s, ghii, made);
    });
    expect(asked).toBe(2);
    expect(await s.getMemory(ghii, MEMBERSHIPS_KEY)).toBeNull();
    await register(s, name);
    expect(await sameAccount(s, ghii, made), 'the next account of the name is another one').toBe(false);
  });

  it('the account there is erased: the origin of its home computer is not in the bin', async () => {
    const { s, ghii } = await linked();
    const id = `aimeat-unit-laptop-${Math.random().toString(36).slice(2, 10)}`;
    const peer = { nodeId: id, url: 'https://hc-0123456789abcdef.home.invalid', publicKey: 'pk', status: 'offline', addedAt: now(), lastSeen: now(), ...deriveTierFlags('home'), tier: 'home' } as PeerInfo;
    await s.saveFederationPeer(peer);
    await recordPeerOrigin(s, { nodeId: id, source: 'home-computer', by: ghii, url: peer.url, publicKey: 'pk', proof: 'signed-request', provenAt: now(), requestedAt: now() } as never);
    await forgetHomeComputersOf({ config, storage: s, peers: new Map([[id, peer]]) }, ghii);
    expect(await s.getFederationPeer(id)).toBeNull();
    expect(await s.restoreMemory(NS_PEER_ORIGIN, `origin.${id}`)).toBe(false);
  });
});

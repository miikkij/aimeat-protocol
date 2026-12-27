/**
 * @file test/unit/prover-ft3b-handover-crossing.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One handover per agreement (security review portion 47; agreement-handover.ts, handover-ask.ts)
 *   beside what the version before left or does: a handover its version did not write down as untold, a
 *   handover crossing with one of a hub of that version, and a member that tried the handover that went.
 *   Two real hubs and one member, with a storage each.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-ft3b-handover-crossing.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** Hubs that are away, hubs of the version before, and something that runs after a message arrived, before its answer does. */
const net: { down: Set<string>; older: Set<string>; after: { path: string; run: () => Promise<unknown> } | null } = { down: new Set(), older: new Set(), after: null };
vi.mock('../../src/utils/peer-fetch-named.js', async () => ({ peerFetchNamed: (await import('../../src/utils/peer-fetch.js')).peerFetch }));
vi.mock('../../src/utils/peer-fetch.js', () => ({
  PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
  peerFetch: vi.fn(async (url: string, init: { body?: string; headers?: Record<string, string> } = {}) => {
    const hub = Object.values(hubs).find(h => url.startsWith(`${h.config.baseUrl}/`));
    if (!hub || net.down.has(hub.config.nodeId)) return { ok: false, reason: 'unreachable', message: 'no answer' };
    const path = url.slice(hub.config.baseUrl.length);
    const out = await deliver(hub, path, JSON.parse(init.body ?? '{}') as Record<string, unknown>, init.headers ?? {});
    if (net.after && path.endsWith(net.after.path)) { const { run } = net.after; net.after = null; await run(); }
    if (!out.ok) return { ok: true, status: out.status, json: { error: { code: out.code, message: out.message } } };
    return { ok: true, status: 200, json: { data: out } };
  }),
}));
vi.mock('../../src/services/node/card.js', () => ({
  readNodeCard: vi.fn(async (url: string) => {
    const hub = Object.values(hubs).find(h => h.config.baseUrl === url.replace(/\/+$/, ''));
    return hub ? { ok: true, nodeId: hub.config.nodeId, publicKey: hub.publicKey, pqPublicKey: null } : { ok: false, reason: 'unreachable', detail: 'no answer' };
  }),
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { createNetwork, getHubNetwork, issueCredential, saveMembership, updateMembershipDocuments } from '../../src/services/federation/network/store.js';
import { defaultRoles } from '../../src/services/federation/network/documents.js';
import { getAgreement, handedWay, moveAgreement } from '../../src/services/federation/network/agreement.js';
import {
  agreementMessageRefusal, agreementsForMembers, approveAgreement, proposeAgreement, receiveAnswer, receiveEnd, receiveProposal,
} from '../../src/services/federation/network/agreement-hub.js';
import { followHandovers, handOver, receiveHandover } from '../../src/services/federation/network/agreement-handover.js';
import { receiveHandoverAnswer, tellHandovers } from '../../src/services/federation/network/handover-ask.js';
import { networkStatus } from '../../src/services/federation-admin/network-operations.js';
import type { PeerInfo } from '../../src/services/federation.js';

interface Hub { storage: Storage; config: { nodeId: string; baseUrl: string; federationTimeoutMs: number }; publicKey: string; privateKey: string }
const hubs: Record<string, Hub> = {};
type Answer = { ok: true } & Record<string, unknown> | { ok: false; status: number; code: string; message: string };
async function deliver(hub: Hub, path: string, body: Record<string, unknown>, headers: Record<string, string>): Promise<Answer> {
  const deps = { storage: hub.storage, config: hub.config };
  const m = await agreementMessageRefusal(deps, headers, body);
  if (!m.ok) return m;
  if (path.endsWith('/proposal')) return receiveProposal(deps, m.message);
  if (path.endsWith('/answer')) return receiveAnswer(deps, m.message);
  if (path.endsWith('/handover')) {
    if (!net.older.has(hub.config.nodeId)) return receiveHandover(deps, m.message);
    // What the version before does: the handover that arrives is stored, whatever was there.
    await moveAgreement(hub.storage, m.message.record!.id, cur => ({ ...cur!, handover: body.handover as never }));
    return { ok: true, state: 'handed-over' };
  }
  if (path.endsWith('/handover-answer')) return receiveHandoverAnswer(deps, m.message);
  return receiveEnd(deps, m.message);
}

async function node(name: string, network?: string): Promise<Hub> {
  const storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  const key = await generateKeyPair();
  await storage.setNodeKey(key.publicKey, key.privateKey);
  const h: Hub = { storage, config: { nodeId: `node-${name}`, baseUrl: `https://${name}.example`, federationTimeoutMs: 1000 }, ...key };
  if (network) { await createNetwork(storage, h.config, { id: network, name: network, createdBy: 'alice', roles: defaultRoles() }); hubs[name] = h; }
  return h;
}

const MAP = { sisainen: 'kumppani' };
const LATER = () => Date.now() + 10 * 60_000;
let a: Hub; let b: Hub;
beforeEach(async () => {
  net.down.clear(); net.older.clear(); net.after = null;
  for (const k of Object.keys(hubs)) delete hubs[k];
  a = await node('a', 'neta');
  b = await node('b', 'netb');
}, 30_000);
async function agreed(): Promise<string> {
  const p = await proposeAgreement(b, { network: 'netb', partnerUrl: a.config.baseUrl, partnerNetwork: 'neta', map: MAP, validDays: 90 }, 'bob');
  if (!p.ok) throw new Error(p.message);
  const out = await approveAgreement(a, p.agreement.id, MAP, 'alice');
  if (!out.ok) throw new Error(out.message);
  return p.agreement.id;
}
const way = async (h: Hub, id: string) => handedWay((await getAgreement(h.storage, id))!.handover, h.config.nodeId);
const ways = async (id: string) => [await way(a, id), await way(b, id)].map(String).sort();

describe('one handover per agreement, beside the version before', () => {
  it('a handover that version sent while the partner was away: the partner\'s own handover leaves one that both hold', async () => {
    const id = await agreed();
    net.down.add('node-b');
    await handOver(a, id, 'alice');
    net.down.clear();
    // The record that version wrote: it kept the handover, and nothing said that the partner had not taken it.
    await moveAgreement(a.storage, id, cur => { const old = { ...cur! }; delete old.handover_untold; return old; });
    await handOver(b, id, 'bob');
    for (let round = 0; round < 3; round++) { await tellHandovers(a, LATER()); await tellHandovers(b, LATER()); }
    expect(await ways(id)).toEqual(['in', 'out']);
  });

  it('a handover that crosses with one of a hub of that version leaves one that both hold', async () => {
    const id = await agreed();
    net.older.add('node-b');
    // netb, on the version before, signs its handover first; it is still on its way when neta hands over.
    const text = JSON.stringify({ kind: 'aimeat.network-handover/v1', id, from: { network: 'netb', hub: 'node-b' }, to: { network: 'neta', hub: 'node-a' }, at: new Date().toISOString() });
    const handover = { text, signature: await sign(b.privateKey, text) };
    await moveAgreement(b.storage, id, cur => ({ ...cur!, handover }));
    await new Promise(r => setTimeout(r, 5));
    // neta's handover arrived at netb, which stored it over its own; netb's arrives here before that answer does.
    net.after = { path: '/v1/federation/agreements/handover', run: async () => receiveHandover(a, { kind: 'handover', from: 'node-b', body: { handover }, record: (await getAgreement(a.storage, id))! }) };
    await handOver(a, id, 'alice');
    for (let round = 0; round < 3; round++) await tellHandovers(a, LATER());
    expect(await ways(id)).toEqual(['in', 'out']);
  });
});

describe('a member that tried the handover that went', () => {
  it('no longer says that it did not move', async () => {
    const id = await agreed();
    const m = await node('m');
    const issued = await issueCredential(a.storage, a.config, 'neta', { nodeId: m.config.nodeId, nodeUrl: m.config.baseUrl, publicKey: m.publicKey, role: 'sisainen' });
    net.down.add('node-a'); net.down.add('node-b');
    await handOver(b, id, 'bob');
    await new Promise(r => setTimeout(r, 5));
    await handOver(a, id, 'alice');
    const hub = (await getHubNetwork(a.storage, 'neta'))!;
    await saveMembership(m.storage, {
      network: 'neta', hub: 'node-a', hubUrl: a.config.baseUrl, hubPublicKey: a.publicKey, role: 'sisainen', serial: issued.member.serial, expiresAt: issued.member.expiresAt,
      credential: issued.credential, rulesVersion: 1, rules: hub.rules, revocationsVersion: 1, revocations: hub.revocations, joinedAt: new Date().toISOString(),
      agreements: await agreementsForMembers(a.storage, 'neta'),
    });
    const deps = { storage: m.storage, config: m.config, peers: new Map<string, PeerInfo>() } as never;
    const shown = async () => (await networkStatus(deps)).member[0]!.agreements[0] as { handover_refused?: { code: string } };
    await followHandovers(deps);
    expect((await shown()).handover_refused?.code).toBe('HUB_UNREACHABLE');
    // Both hubs are back: netb's was signed first, so neta stays, and its member has nowhere to move.
    net.down.clear();
    await tellHandovers(b, LATER());
    expect(await way(a, id)).toBe('in');
    await updateMembershipDocuments(m.storage, { network: 'neta', hub: 'node-a' }, { agreements: await agreementsForMembers(a.storage, 'neta') });
    await followHandovers(deps);
    expect((await shown()).handover_refused).toBeUndefined();
  });
});

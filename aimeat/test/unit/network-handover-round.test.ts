/**
 * @file test/unit/network-handover-round.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The member's handover round (services/federation/network/agreement-handover.ts,
 *   followHandovers) with two networks that both handed themselves over: the new hub of one signs rules
 *   this node cannot read, and the node still moves with the other. Four real hubs and one member, with a
 *   storage each.
 * @usage cd aimeat && pnpm exec vitest run test/unit/network-handover-round.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 77).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const warn = vi.hoisted(() => vi.fn());
vi.mock('../../src/utils/logger.js', () => ({ logger: { warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
/** The hub whose rules have no roles, or null when every hub answers as it should. */
const wire: { badRules: string | null } = { badRules: null };
vi.mock('../../src/utils/peer-fetch-named.js', async () => ({ peerFetchNamed: (await import('../../src/utils/peer-fetch.js')).peerFetch }));
vi.mock('../../src/utils/peer-fetch.js', () => ({
  PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
  peerFetch: vi.fn(async (url: string, init: { body?: string; headers?: Record<string, string> } = {}) => {
    const hub = Object.values(hubs).find(h => url.startsWith(`${h.config.baseUrl}/`));
    if (!hub) return { ok: false, reason: 'unreachable', message: 'no answer' };
    const out = await deliver(hub, url.slice(hub.config.baseUrl.length), JSON.parse(init.body ?? '{}') as Record<string, unknown>, init.headers ?? {});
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
import { generateKeyPair } from '../../src/auth/keypair.js';
import { createNetwork, getHubNetwork, getMembership, issueCredential, listMemberships, saveMembership } from '../../src/services/federation/network/store.js';
import { defaultRoles, signDocument } from '../../src/services/federation/network/documents.js';
import {
  agreementMessageRefusal, agreementsForMembers, approveAgreement, proposeAgreement, receiveAnswer, receiveEnd, receiveProposal,
} from '../../src/services/federation/network/agreement-hub.js';
import { admitByHandover, followHandovers, handOver, handoverJoinRefusal, receiveHandover } from '../../src/services/federation/network/agreement-handover.js';
import { receiveHandoverAnswer } from '../../src/services/federation/network/handover-ask.js';
import type { PeerInfo } from '../../src/services/federation.js';

interface Hub { storage: Storage; network: string; config: { nodeId: string; baseUrl: string; federationTimeoutMs: number }; publicKey: string; privateKey: string }
const hubs: Record<string, Hub> = {};
type Answer = { ok: true } & Record<string, unknown> | { ok: false; status: number; code: string; message: string };
async function deliver(hub: Hub, path: string, body: Record<string, unknown>, headers: Record<string, string>): Promise<Answer> {
  const deps = { storage: hub.storage, config: hub.config };
  if (path.endsWith('/revocations')) return { ok: true, revocations: (await getHubNetwork(hub.storage, hub.network))!.revocations };
  if (path.endsWith('/moved')) return { ok: true, moved_to: body.moved_to };
  if (path.endsWith('/handover-join')) {
    const checked = await handoverJoinRefusal(deps, headers, body);
    if (!checked.ok) return checked;
    const admitted = await admitByHandover({ ...deps, peers: new Map<string, PeerInfo>() }, checked.join);
    if (!admitted.ok || wire.badRules !== hub.config.nodeId) return admitted;
    const doc = JSON.parse((admitted.rules as { text: string }).text) as { kind: string; roles?: unknown };
    delete doc.roles;
    return { ...admitted, rules: await signDocument(hub.storage, doc) };
  }
  const m = await agreementMessageRefusal(deps, headers, body);
  if (!m.ok) return m;
  if (path.endsWith('/proposal')) return receiveProposal(deps, m.message);
  if (path.endsWith('/answer')) return receiveAnswer(deps, m.message);
  if (path.endsWith('/handover')) return receiveHandover(deps, m.message);
  if (path.endsWith('/handover-answer')) return receiveHandoverAnswer(deps, m.message);
  return receiveEnd(deps, m.message);
}

async function node(name: string, network = ''): Promise<Hub> {
  const storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  const key = await generateKeyPair();
  await storage.setNodeKey(key.publicKey, key.privateKey);
  const h: Hub = { storage, network, config: { nodeId: `node-${name}`, baseUrl: `https://${name}.example`, federationTimeoutMs: 1000 }, ...key };
  if (network) { await createNetwork(storage, h.config, { id: network, name: network, createdBy: 'alice', roles: defaultRoles() }); hubs[name] = h; }
  return h;
}

const MAP = { sisainen: 'kumppani' };
/** `from` hands its network over to `to`, and `member` belongs to it with the documents its hub gives. */
async function handedOver(from: Hub, to: Hub, member: Hub): Promise<void> {
  const p = await proposeAgreement(from, { network: from.network, partnerUrl: to.config.baseUrl, partnerNetwork: to.network, map: MAP, validDays: 90 }, 'bob');
  if (!p.ok) throw new Error(p.message);
  const yes = await approveAgreement(to, p.agreement.id, MAP, 'alice');
  if (!yes.ok) throw new Error(yes.message);
  const out = await handOver(from, p.agreement.id, 'bob');
  if (!out.ok) throw new Error(out.message);
  const issued = await issueCredential(from.storage, from.config, from.network, { nodeId: member.config.nodeId, nodeUrl: member.config.baseUrl, publicKey: member.publicKey, role: 'sisainen' });
  await saveMembership(member.storage, {
    network: from.network, hub: from.config.nodeId, hubUrl: from.config.baseUrl, hubPublicKey: from.publicKey, role: 'sisainen', serial: issued.member.serial, expiresAt: issued.member.expiresAt,
    credential: issued.credential, rulesVersion: 1, rules: issued.network.rules, revocationsVersion: 1, revocations: issued.network.revocations, joinedAt: new Date().toISOString(),
    agreements: await agreementsForMembers(from.storage, from.network),
  });
}

describe('the round of a member whose two networks handed themselves over', () => {
  let member: Hub;
  let to: Record<string, Hub>;
  beforeEach(async () => {
    warn.mockClear(); wire.badRules = null;
    for (const k of Object.keys(hubs)) delete hubs[k];
    const [a, b, c, d] = [await node('a', 'neta'), await node('b', 'netb'), await node('c', 'netc'), await node('d', 'netd')];
    member = await node('m');
    await handedOver(b, a, member);
    await handedOver(d, c, member);
    to = { netb: a, netd: c };
  }, 30_000);
  const round = () => followHandovers({ storage: member.storage, config: member.config, peers: new Map<string, PeerInfo>() } as never);
  const joined = async (h: Hub) => !!(await getMembership(member.storage, h.network, h.config.nodeId));

  it('moves with the second when the first cannot be followed, and says which could not', async () => {
    const first = (await listMemberships(member.storage))[0]!.network;
    const bad = to[first]!;
    const good = Object.values(to).find(h => h !== bad)!;
    wire.badRules = bad.config.nodeId;
    await expect(round()).resolves.toBeUndefined();
    expect(await joined(good)).toBe(true);
    expect(await joined(bad)).toBe(false);
    expect(warn).toHaveBeenCalledWith('Following a network handover failed', expect.objectContaining({ network: first }));
    // The hub signs rules that can be read again: the next round finishes the move.
    wire.badRules = null;
    await round();
    expect(await joined(bad)).toBe(true);
  });

  it('moves with both when both can be followed', async () => {
    await round();
    expect([await joined(to.netb!), await joined(to.netd!)]).toEqual([true, true]);
  });
});

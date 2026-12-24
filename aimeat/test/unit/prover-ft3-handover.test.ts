/**
 * @file test/unit/prover-ft3-handover.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A handover beside another decision on the same agreement (security review portion 47;
 *   services/federation/network/handover-ask.ts, agreement-handover.ts, agreement-hub.ts): both networks hand
 *   over, an approval finished by a second try, and an agreement that ends while a server is joining.
 *   Two real hubs and one member, with a storage each.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-ft3-handover.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** What a test does to the wire: a hub that is away, an answer that is lost, something that runs while a message is on its way. */
const net: { down: Set<string>; loseAnswerOf: string | null; before: { path: string; run: () => Promise<unknown> } | null } = { down: new Set(), loseAnswerOf: null, before: null };
vi.mock('../../src/utils/peer-fetch-named.js', async () => ({ peerFetchNamed: (await import('../../src/utils/peer-fetch.js')).peerFetch }));
vi.mock('../../src/utils/peer-fetch.js', () => ({
  PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
  peerFetch: vi.fn(async (url: string, init: { body?: string; headers?: Record<string, string> } = {}) => {
    const hub = Object.values(hubs).find(h => url.startsWith(`${h.config.baseUrl}/`));
    if (!hub || net.down.has(hub.config.nodeId)) return { ok: false, reason: 'unreachable', message: 'no answer' };
    const path = url.slice(hub.config.baseUrl.length);
    if (net.before && path.endsWith(net.before.path)) { const { run } = net.before; net.before = null; await run(); }
    if (path.endsWith('/revocations')) return { ok: true, status: 200, json: { data: { revocations: (await getHubNetwork(hub.storage, 'netb'))!.revocations } } };
    const out = await deliver(hub, path, JSON.parse(init.body ?? '{}') as Record<string, unknown>, init.headers ?? {});
    if (net.loseAnswerOf && path.endsWith(net.loseAnswerOf)) { net.loseAnswerOf = null; return { ok: false, reason: 'timeout', message: 'timed out' }; }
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
import { signNodeRequest } from '../../src/services/signed-node-request.js';
import { createNetwork, getHubNetwork, issueCredential } from '../../src/services/federation/network/store.js';
import { defaultRoles } from '../../src/services/federation/network/documents.js';
import { agreementListView, getAgreement, handedWay, moveAgreement } from '../../src/services/federation/network/agreement.js';
import {
  agreementMessageRefusal, approveAgreement, endAgreement, proposeAgreement, receiveAnswer, receiveEnd, receiveProposal,
} from '../../src/services/federation/network/agreement-hub.js';
import { admitByHandover, handOver, handoverJoinRefusal, receiveHandover } from '../../src/services/federation/network/agreement-handover.js';
import { receiveHandoverAnswer, tellHandovers } from '../../src/services/federation/network/handover-ask.js';
import { listOwnerNotificationRecords } from '../../src/services/notifications/sweeps.js';
import type { PeerInfo } from '../../src/services/federation.js';

interface Hub { storage: Storage; config: { nodeId: string; baseUrl: string; federationTimeoutMs: number }; publicKey: string }
const hubs: Record<string, Hub> = {};
type Answer = { ok: true } & Record<string, unknown> | { ok: false; status: number; code: string; message: string };
async function deliver(hub: Hub, path: string, body: Record<string, unknown>, headers: Record<string, string>): Promise<Answer> {
  const deps = { storage: hub.storage, config: hub.config };
  const m = await agreementMessageRefusal(deps, headers, body);
  if (!m.ok) return m;
  if (path.endsWith('/proposal')) return receiveProposal(deps, m.message);
  if (path.endsWith('/answer')) return receiveAnswer(deps, m.message);
  if (path.endsWith('/handover')) return receiveHandover(deps, m.message);
  if (path.endsWith('/handover-answer')) return receiveHandoverAnswer(deps, m.message);
  return receiveEnd(deps, m.message);
}

async function node(name: string, network?: string): Promise<Hub> {
  const storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  const key = await generateKeyPair();
  await storage.setNodeKey(key.publicKey, key.privateKey);
  const h: Hub = { storage, config: { nodeId: `node-${name}`, baseUrl: `https://${name}.example`, federationTimeoutMs: 1000 }, publicKey: key.publicKey };
  if (network) { await createNetwork(storage, h.config, { id: network, name: network, createdBy: 'alice', roles: defaultRoles() }); hubs[name] = h; }
  return h;
}

const MAP = { sisainen: 'kumppani' };
let a: Hub; let b: Hub;
beforeEach(async () => {
  net.down.clear(); net.loseAnswerOf = null; net.before = null;
  for (const k of Object.keys(hubs)) delete hubs[k];
  a = await node('a', 'neta');
  b = await node('b', 'netb');
}, 30_000);

const proposed = async (): Promise<string> => {
  const p = await proposeAgreement(b, { network: 'netb', partnerUrl: a.config.baseUrl, partnerNetwork: 'neta', map: MAP, validDays: 90 }, 'bob');
  if (!p.ok) throw new Error(p.message);
  return p.agreement.id;
};
async function agreed(ask = false): Promise<string> {
  const id = await proposed();
  const out = await approveAgreement(a, id, MAP, 'alice', ask);
  if (!out.ok) throw new Error(out.message);
  return id;
}
const row = async (h: Hub, network: string, id: string) => (await agreementListView(h.storage, network, h.config.nodeId)).find(x => x.id === id)!;

describe('both networks of an agreement hand over', () => {
  it('no answer is sent for a handover that nobody decided', async () => {
    const id = await agreed(true);
    expect(await handOver(b, id, 'bob')).toMatchObject({ ok: true, partner_told: true });
    expect((await row(b, 'netb', id)).handover_answer?.state).toBe('waiting');
    // A record of neta that still says something is to be told, as one left from its own handover said.
    await moveAgreement(a.storage, id, cur => ({ ...cur!, handover_untold: { next: new Date(0).toISOString(), tries: 1 } }));
    await tellHandovers(a, Date.now() + 10 * 60_000);
    expect((await row(a, 'neta', id)).handover_decision).toBeUndefined();
    expect((await row(b, 'netb', id)).handover_answer?.state).toBe('waiting');
  });

  it('a handover of the partner does not take the place of the one this network made', async () => {
    const id = await agreed();
    net.down.add('node-b');
    await handOver(a, id, 'alice');
    net.down.clear();
    expect((await row(a, 'neta', id)).handed).toBe('out');
    // netb's decider is told in the answer that neta's handover stands, and netb was not handed over.
    expect(await handOver(b, id, 'bob')).toMatchObject({ ok: false, status: 409, code: 'HANDOVER_CROSSED' });
    expect((await row(a, 'neta', id)).handed).toBe('out');
    await tellHandovers(a, Date.now() + 10 * 60_000);
    expect((await row(b, 'netb', id)).handed).toBe('in');
    // And once it is here, a handover the other way answers the same and changes nothing.
    expect(await handOver(b, id, 'bob')).toMatchObject({ ok: false, status: 409, code: 'HANDOVER_CROSSED' });
    expect([(await row(a, 'neta', id)).handed, (await row(b, 'netb', id)).handed]).toEqual(['out', 'in']);
  });

  it('of two made while neither hub reached the other, the one signed first stands on both, whoever sends first', async () => {
    for (const first of ['a', 'b'] as const) {
      const id = await agreed();
      const [early, late] = first === 'a' ? [a, b] : [b, a];
      net.down.add('node-a'); net.down.add('node-b');
      expect(await handOver(early, id, 'alice')).toMatchObject({ ok: true, partner_told: false });
      await new Promise(r => setTimeout(r, 5));
      expect(await handOver(late, id, 'bob')).toMatchObject({ ok: true, partner_told: false });
      net.down.clear();
      // The later one is sent first: it is refused, and goes. Then the earlier one arrives.
      await tellHandovers(late, Date.now() + 10 * 60_000);
      await tellHandovers(early, Date.now() + 10 * 60_000);
      const way = async (h: Hub) => (await getAgreement(h.storage, id))!;
      expect(handedWay((await way(early)).handover, early.config.nodeId)).toBe('out');
      expect(handedWay((await way(late)).handover, late.config.nodeId)).toBe('in');
      expect((await way(early)).handover_untold).toBeUndefined();
      expect((await way(late)).handover_untold).toBeUndefined();
      await endAgreement(a, id, 'alice');
    }
  });

  it('the earlier one takes the place of a later one that waits to be sent', async () => {
    const id = await agreed();
    net.down.add('node-a'); net.down.add('node-b');
    await handOver(b, id, 'bob');
    await new Promise(r => setTimeout(r, 5));
    await handOver(a, id, 'alice');
    net.down.clear();
    await tellHandovers(b, Date.now() + 10 * 60_000);
    expect([(await row(a, 'neta', id)).handed, (await row(b, 'netb', id)).handed]).toEqual(['in', 'out']);
    expect((await row(b, 'netb', id)).handover_answer?.state).toBe('accepted');
    expect(await tellHandovers(a, Date.now() + 10 * 60_000), 'neta has nothing left to send').toBe(0);
  });

  it('at the same moment: one of the two stands, so its members have a handover to follow', async () => {
    const id = await agreed();
    net.before = { path: '/v1/federation/agreements/handover', run: () => handOver(b, id, 'bob') };
    await handOver(a, id, 'alice');
    const ways = [(await row(a, 'neta', id)).handed, (await row(b, 'netb', id)).handed];
    expect(ways.sort()).toEqual(['in', 'out']);
  });
});

describe('the deciders of a network whose own handover gave way', () => {
  const gone = async (h: Hub): Promise<string[]> => (await listOwnerNotificationRecords(h.storage, `carol@${h.config.nodeId}`))
    .map(r => r.value as { type?: string; body?: string }).filter(n => n.type === 'network_handover_gone').map(n => String(n.body));
  beforeEach(async () => {
    for (const h of [a, b]) await h.storage.createOwner({ name: 'carol', displayName: 'carol', publicKey: `pk-${h.config.nodeId}`, roles: ['owner', 'operator'], createdAt: new Date().toISOString() });
  });

  it.each([['the later one is sent first', 'late'], ['the earlier one arrives first', 'early']] as const)('are told once: %s', async (_name, sender) => {
    const id = await agreed();
    net.down.add('node-a'); net.down.add('node-b');
    await handOver(b, id, 'bob');
    await new Promise(r => setTimeout(r, 5));
    await handOver(a, id, 'alice');
    net.down.clear();
    for (const h of sender === 'late' ? [a, b, a] : [b, a, b]) await tellHandovers(h, Date.now() + 10 * 60_000);
    expect(await gone(a)).toHaveLength(1);
    expect((await gone(a))[0]).toContain('The servers of neta stay where they are');
    expect(await gone(b)).toEqual([]);
  });
});

describe('the choice "ask me before a handover"', () => {
  it('made in an approval whose answer was lost, it holds when the approval is finished as the message says', async () => {
    const id = await proposed();
    net.loseAnswerOf = '/answer';
    const first = await approveAgreement(a, id, MAP, 'alice', true);
    expect(first).toMatchObject({ ok: false });
    expect((first as { message: string }).message).toContain('Your approval is kept: approve again with the same role map to finish');
    expect(await approveAgreement(a, id, MAP, 'alice')).toMatchObject({ ok: true });
    expect((await getAgreement(a.storage, id))!.ask_handover).toBe(true);
  });
});

describe('an agreement that ends while a server is joining by its handover', () => {
  it('no server joins after the end', async () => {
    const id = await agreed();
    const m = await node('m');
    const issued = await issueCredential(b.storage, b.config, 'netb', { nodeId: m.config.nodeId, nodeUrl: m.config.baseUrl, publicKey: m.publicKey, role: 'sisainen' });
    await handOver(b, id, 'bob');
    // neta reads netb's withdrawals before it admits; its decider ends the agreement in that moment.
    net.before = { path: '/revocations', run: () => endAgreement(a, id, 'alice') };
    const headers = await signNodeRequest(m.storage, m.config, a.config.nodeId, { network: 'neta', agreement: id, serial: issued.member.serial });
    const read = await handoverJoinRefusal(a, headers, { agreement: id, credential: issued.credential });
    const out = read.ok ? await admitByHandover({ ...a, peers: new Map<string, PeerInfo>() } as never, read.join) : read;
    expect((await getAgreement(a.storage, id))!.state).toBe('ended');
    expect(out.ok).toBe(false);
    expect((await getHubNetwork(a.storage, 'neta'))!.members).toEqual([]);
  });
});

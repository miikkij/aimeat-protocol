/**
 * @file test/unit/network-handover-asks-first.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The choice "ask me before a handover" on a network agreement (security review portion 47;
 *   services/federation/network/handover-ask.ts): with it on, no server joins before this network's decider
 *   said yes, the decider sees how many would join in which roles and is asked once, and the other hub
 *   learns the answer. Without it a handover is taken at once. Two real hubs with a storage each: neta is
 *   asked, netb hands over.
 * @usage cd aimeat && pnpm exec vitest run test/unit/network-handover-asks-first.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** Hubs that do not answer, and hubs of a version that has no route for the answer to a handover. */
const down = new Set<string>();
const older = new Set<string>();
vi.mock('../../src/utils/peer-fetch-named.js', async () => ({ peerFetchNamed: (await import('../../src/utils/peer-fetch.js')).peerFetch }));
vi.mock('../../src/utils/peer-fetch.js', () => ({
  PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
  peerFetch: vi.fn(async (url: string, init: { body?: string; headers?: Record<string, string> } = {}) => {
    const hub = Object.values(hubs).find(h => url.startsWith(`${h.config.baseUrl}/`));
    if (!hub || down.has(hub.config.nodeId)) return { ok: false, reason: 'unreachable', message: 'no answer' };
    const path = url.slice(hub.config.baseUrl.length);
    if (older.has(hub.config.nodeId) && path.endsWith('/handover-answer')) return { ok: true, status: 404, json: { error: { code: 'NOT_FOUND', message: 'No such route.' } } };
    const out = await deliver(hub, path, JSON.parse(init.body ?? '{}') as Record<string, unknown>, init.headers ?? {});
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
import type { OrganismRecord, Storage } from '../../src/storage/interface.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { createNetwork, getHubNetwork, issueCredential } from '../../src/services/federation/network/store.js';
import { MEMBERSHIP_KIND, defaultRoles } from '../../src/services/federation/network/documents.js';
import { agreementListView, getAgreement, putAgreement } from '../../src/services/federation/network/agreement.js';
import {
  agreementMessageRefusal, approveAgreement, endAgreement, proposeAgreement, receiveAnswer, receiveEnd, receiveProposal,
} from '../../src/services/federation/network/agreement-hub.js';
import { admitByHandover, handOver, receiveHandover } from '../../src/services/federation/network/agreement-handover.js';
import { decideHandover, receiveHandoverAnswer, setHandoverChoice, tellHandovers } from '../../src/services/federation/network/handover-ask.js';
import { listOwnerNotificationRecords } from '../../src/services/notifications/sweeps.js';
import type { PeerInfo } from '../../src/services/federation.js';

interface Hub { storage: Storage; config: { nodeId: string; baseUrl: string; federationTimeoutMs: number }; publicKey: string; privateKey: string }
const hubs: Record<string, Hub> = {};
const MAP = { sisainen: 'kumppani', asiakas: 'asiakas' };
const DAY = 86_400_000;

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

async function hub(name: string, network: string): Promise<Hub> {
  const storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  const key = await generateKeyPair();
  await storage.setNodeKey(key.publicKey, key.privateKey);
  const h: Hub = { storage, config: { nodeId: `node-${name}`, baseUrl: `https://${name}.example`, federationTimeoutMs: 1000 }, ...key };
  const now = new Date().toISOString();
  // The operator, and an owner of the network's organism who is not one.
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk-a', roles: ['owner', 'operator'], createdAt: now });
  await storage.createOwner({ name: 'carol', displayName: 'carol', publicKey: 'pk-c', roles: ['owner'], createdAt: now });
  await storage.createOrganism({
    id: `org-${name}`, name: network, description: 'x', type: 'project', interests: [], creatorGhii: 'carol', createdBy: 'carol', owners: ['carol'],
    admins: [], members: ['carol'], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.org-${name}`, createdAt: now, updatedAt: now,
  } as OrganismRecord);
  await createNetwork(storage, h.config, { id: network, name: network, createdBy: 'alice', roles: defaultRoles(), organismId: `org-${name}` });
  hubs[name] = h;
  return h;
}

let a: Hub; let b: Hub;
beforeEach(async () => {
  down.clear(); older.clear();
  for (const k of Object.keys(hubs)) delete hubs[k];
  a = await hub('a', 'neta');
  b = await hub('b', 'netb');
  for (const [id, role] of [['node-m1', 'sisainen'], ['node-m2', 'sisainen'], ['node-m3', 'asiakas'], ['node-m4', 'lahettilas']] as const) {
    await issueCredential(b.storage, b.config, 'netb', { nodeId: id, nodeUrl: `https://${id}.example`, publicKey: `key-${id}`, role });
  }
}, 30_000);

/** An agreement of the two networks; `ask` is neta's choice. netb proposes, so neta approves. */
async function agreed(ask?: boolean): Promise<string> {
  const p = await proposeAgreement(b, { network: 'netb', partnerUrl: a.config.baseUrl, partnerNetwork: 'neta', map: { sisainen: 'sisainen' }, validDays: 90 }, 'alice');
  if (!p.ok) throw new Error(p.message);
  const out = await approveAgreement(a, p.agreement.id, MAP, 'alice', ask);
  if (!out.ok) throw new Error(out.message);
  return p.agreement.id;
}
/** The server `nodeId` of netb asks neta for its membership, its credential checked already (handoverJoinRefusal). */
const join = async (id: string, nodeId: string, role = 'sisainen') => {
  const agreement = (await getAgreement(a.storage, id))!;
  return admitByHandover({ ...a, peers: new Map<string, PeerInfo>() } as never, {
    agreement, role: agreement.our_map[role]!, nodeUrl: `https://${nodeId}.example`,
    credential: { kind: MEMBERSHIP_KIND, network: 'netb', hub: 'node-b', node_id: nodeId, node_url: `https://${nodeId}.example`, public_key: `key-${nodeId}`, role,
      serial: `s-${nodeId}`, issued_at: new Date(Date.now() - DAY).toISOString(), expires_at: new Date(Date.now() + DAY).toISOString() } as never,
  });
};
const membersOfA = async (): Promise<string[]> => (await getHubNetwork(a.storage, 'neta'))!.members.map(m => m.nodeId).sort();
type Note = { type: string; body: string; ref?: string; link?: string; actions?: Array<{ endpoint?: string }>; answered?: { outcome: string } };
const notices = async (who: string): Promise<Note[]> => (await listOwnerNotificationRecords(a.storage, `${who}@node-a`))
  .map(r => r.value as unknown as Note).filter(v => v.type === 'network_handover_ask');
const row = async (h: Hub, network: string, id: string) => (await agreementListView(h.storage, network, h.config.nodeId)).find(x => x.id === id)!;

describe('an agreement that asks before a handover', () => {
  it('ATTACK: no server joins before the yes, and the members of the network stay as they were', async () => {
    const id = await agreed(true);
    expect(await handOver(b, id, 'bob')).toMatchObject({ ok: true, partner_told: true });
    const out = await join(id, 'node-m1');
    expect(out).toMatchObject({ ok: false, status: 409, code: 'HANDOVER_WAITS' });
    expect(await membersOfA()).toEqual([]);
  });

  it('the decider sees how many servers would join, with which roles, and is asked once', async () => {
    const id = await agreed(true);
    await handOver(b, id, 'bob');
    expect((await row(a, 'neta', id)).handover_waits).toMatchObject({
      counted_from: 'hub', joining: 3,
      servers: [{ their_role: 'sisainen', role: 'kumppani', count: 2 }, { their_role: 'asiakas', role: 'asiakas', count: 1 }, { their_role: 'lahettilas', role: null, count: 1 }],
    });
    // The same handover once more, as a hub that missed the answer sends it.
    const rec = (await getAgreement(b.storage, id))!;
    await putAgreement(b.storage, id, cur => ({ ...cur!, handover: rec.handover, handover_untold: { next: new Date(0).toISOString(), tries: 1 } }));
    expect(await tellHandovers(b)).toBe(1);
    await join(id, 'node-m1');
    for (const who of ['alice', 'carol']) {
      const got = await notices(who);
      expect(got).toHaveLength(1);
      expect(got[0]!.body).toContain('Partner: 2, Customer: 1');
      expect(got[0]!.actions!.map(x => x.endpoint)).toEqual([`/v1/federation/agreements/${id}/handover-refuse`, `/v1/federation/agreements/${id}/handover-accept`]);
    }
  });

  it('after the yes the servers join in the mapped roles, both hubs show it, and the question is closed', async () => {
    const id = await agreed(true);
    await handOver(b, id, 'bob');
    expect((await row(b, 'netb', id)).handover_answer?.state).toBe('waiting');
    expect(await decideHandover(a, id, 'accept', 'alice@node-a')).toMatchObject({ ok: true, partner_told: true });
    expect(await join(id, 'node-m1')).toMatchObject({ ok: true, role: 'kumppani' });
    expect(await membersOfA()).toEqual(['node-m1']);
    expect((await row(b, 'netb', id)).handover_answer?.state).toBe('accepted');
    expect((await row(a, 'neta', id))).toMatchObject({ handover_waits: null, handover_decision: { state: 'accepted', by: 'alice@node-a' } });
    expect((await notices('carol'))[0]!.answered?.outcome).toBe('allowed');
    // A yes is final: the way to stop after it is the end of the agreement.
    expect(await decideHandover(a, id, 'refuse', 'alice@node-a')).toMatchObject({ ok: false, code: 'HANDOVER_DECIDED' });
  });

  it('a no is told to the other hub and to its servers in words, and can become a yes', async () => {
    const id = await agreed(true);
    await handOver(b, id, 'bob');
    expect(await decideHandover(a, id, 'refuse', 'alice@node-a')).toMatchObject({ ok: true, partner_told: true });
    const out = await join(id, 'node-m2');
    expect(out).toMatchObject({ ok: false, status: 403, code: 'HANDOVER_REFUSED' });
    expect((out as { message: string }).message).toContain('did not accept the handover of netb');
    expect(await membersOfA()).toEqual([]);
    expect((await row(b, 'netb', id)).handover_answer?.state).toBe('refused');
    expect(await decideHandover(a, id, 'accept', 'alice@node-a')).toMatchObject({ ok: true, partner_told: true });
    expect((await row(b, 'netb', id)).handover_answer?.state).toBe('accepted');
    expect((await join(id, 'node-m2')).ok).toBe(true);
  });

  it('a hub that names no numbers: the servers that asked so far are counted, each once', async () => {
    const id = await agreed(true);
    const text = JSON.stringify({ kind: 'aimeat.network-handover/v1', id, from: { network: 'netb', hub: 'node-b' }, to: { network: 'neta', hub: 'node-a' }, at: new Date().toISOString() });
    const handover = { text, signature: await sign(b.privateKey, text) };
    expect(await receiveHandover(a, { kind: 'handover', from: 'node-b', body: { handover }, record: (await getAgreement(a.storage, id))! })).toMatchObject({ ok: true, state: 'waiting' });
    for (const [n, r] of [['node-m1', 'sisainen'], ['node-m1', 'sisainen'], ['node-m3', 'asiakas']] as const) await join(id, n, r);
    expect((await row(a, 'neta', id)).handover_waits).toMatchObject({
      counted_from: 'asked', joining: 2, servers: [{ their_role: 'sisainen', role: 'kumppani', count: 1 }, { their_role: 'asiakas', role: 'asiakas', count: 1 }],
    });
    expect((await notices('alice'))[0]!.body).toContain('did not say how many');
    // What the hub keeps to itself is not in the list.
    expect(await row(a, 'neta', id)).not.toHaveProperty('handover_asked');
  });

  it('a decision the other hub did not take is told again in the round, and an older hub holds nobody up', async () => {
    const id = await agreed(true);
    await handOver(b, id, 'bob');
    older.add('node-b');
    expect(await decideHandover(a, id, 'accept', 'alice@node-a')).toMatchObject({ ok: true, partner_told: false });
    expect((await join(id, 'node-m1')).ok).toBe(true);
    expect(await tellHandovers(a)).toBe(0);
    older.clear();
    expect(await tellHandovers(a, Date.now() + 10 * 60_000)).toBe(1);
    expect((await row(b, 'netb', id)).handover_answer?.state).toBe('accepted');
  });

  it('a handover sent while this hub was away is sent again, and asks then', async () => {
    const id = await agreed(true);
    down.add('node-a');
    expect(await handOver(b, id, 'bob')).toMatchObject({ ok: true, partner_told: false });
    down.clear();
    expect(await handOver(b, id, 'bob')).toMatchObject({ ok: true, partner_told: false });
    expect(await tellHandovers(b, Date.now() + 10 * 60_000)).toBe(1);
    expect((await row(a, 'neta', id)).handover_waits?.joining).toBe(3);
    expect(await notices('alice')).toHaveLength(1);
  });

  it('the end of the agreement closes the question', async () => {
    const id = await agreed(true);
    await handOver(b, id, 'bob');
    expect((await endAgreement(b, id, 'bob')).ok).toBe(true);
    expect((await notices('alice'))[0]!.answered?.outcome).toBe('outdated');
    expect(await decideHandover(a, id, 'accept', 'alice@node-a')).toMatchObject({ ok: false, status: 404 });
  });
});

describe('the choice itself', () => {
  it('USE KEPT: without the choice a handover is taken at once and nobody is asked', async () => {
    const id = await agreed();
    expect(await handOver(b, id, 'bob')).toMatchObject({ ok: true, partner_told: true });
    expect(await join(id, 'node-m1')).toMatchObject({ ok: true, role: 'kumppani' });
    expect(await membersOfA()).toEqual(['node-m1']);
    expect(await notices('alice')).toEqual([]);
    expect((await row(b, 'netb', id)).handover_answer?.state).toBe('accepted');
  });

  it('USE KEPT: an agreement from before the choice existed takes a handover at once', async () => {
    const id = await agreed();
    await putAgreement(a.storage, id, cur => { const old = { ...cur! }; delete old.ask_handover; return old; });
    await handOver(b, id, 'bob');
    expect((await join(id, 'node-m1')).ok).toBe(true);
  });

  it('is made or taken back on an active agreement until a handover arrives, and is not told to the other side', async () => {
    const id = await agreed();
    expect(await setHandoverChoice(a, id, true)).toMatchObject({ ok: true, agreement: { ask_handover: true } });
    expect((await getAgreement(b.storage, id))!.ask_handover).toBeUndefined();
    await handOver(b, id, 'bob');
    expect(await setHandoverChoice(a, id, false)).toMatchObject({ ok: false, status: 409, code: 'HANDOVER_WAITS' });
    expect(await join(id, 'node-m1')).toMatchObject({ ok: false, code: 'HANDOVER_WAITS' });
    await decideHandover(a, id, 'accept', 'alice@node-a');
    expect(await setHandoverChoice(a, id, false)).toMatchObject({ ok: false, status: 409, code: 'HANDOVER_DECIDED' });
  });

  it('is made by the network that proposes as well', async () => {
    const p = await proposeAgreement(a, { network: 'neta', partnerUrl: b.config.baseUrl, partnerNetwork: 'netb', map: MAP, validDays: 90, askHandover: true }, 'alice');
    if (!p.ok) throw new Error(p.message);
    expect((await approveAgreement(b, p.agreement.id, { sisainen: 'sisainen' }, 'alice')).ok).toBe(true);
    await handOver(b, p.agreement.id, 'bob');
    expect(await join(p.agreement.id, 'node-m1')).toMatchObject({ ok: false, code: 'HANDOVER_WAITS' });
  });

  it('a handover that was not asked about, or never came, has nothing to decide', async () => {
    const id = await agreed();
    expect(await decideHandover(a, id, 'accept', 'alice@node-a')).toMatchObject({ ok: false, code: 'NO_HANDOVER' });
    await handOver(b, id, 'bob');
    expect(await decideHandover(a, id, 'refuse', 'alice@node-a')).toMatchObject({ ok: false, code: 'HANDOVER_DECIDED' });
    // The hub that handed over does not answer its own handover.
    expect(await decideHandover(b, id, 'accept', 'bob@node-b')).toMatchObject({ ok: false, code: 'NO_HANDOVER' });
  });
});

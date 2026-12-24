/**
 * @file test/unit/network-agreement-overtaking.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Agreement proposals whose messages overtake each other or are lost (security review portion
 *   47): the room of one hub, a refusal while the proposing hub does not answer, and an approval beside one
 *   of a process on the version before. Two real hubs with a storage each.
 * @usage cd aimeat && pnpm exec vitest run test/unit/network-agreement-overtaking.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

type Wire = { url: string; path: string; body: Record<string, unknown> };
/** What a test does to the network: run something while a request is on its way, lose an answer, or take a hub down. */
const net: { during: ((w: Wire) => Promise<void>) | null; loseAnswerOf: string | null; down: Set<string>; lookupDelays: number[] } = { during: null, loseAnswerOf: null, down: new Set(), lookupDelays: [] };

vi.mock('../../src/utils/peer-fetch-named.js', async () => ({ peerFetchNamed: (await import('../../src/utils/peer-fetch.js')).peerFetch }));
vi.mock('../../src/utils/peer-fetch.js', () => ({
  PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
  peerFetch: vi.fn(async (url: string, init: { body?: string; headers?: Record<string, string> } = {}) => {
    // The hub of a third network hub B is a member of: it knows no such node, and answers when it answers.
    if (url.startsWith('https://third.example/')) {
      await new Promise(r => setTimeout(r, net.lookupDelays.shift() ?? 0));
      return { ok: true, status: 404, json: { error: { code: 'MEMBER_NOT_FOUND' } } };
    }
    const hub = Object.values(hubs).find(h => url.startsWith(`${h.config.baseUrl}/`));
    if (!hub || net.down.has(hub.config.nodeId)) return { ok: false, reason: 'unreachable', message: 'no answer' };
    const path = url.slice(hub.config.baseUrl.length);
    const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>;
    const out = await deliver(hub, path, body, init.headers ?? {});
    const during = net.during;
    net.during = null;
    await during?.({ url, path, body });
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

import { createHash } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { createNetwork, saveMembership, type Membership } from '../../src/services/federation/network/store.js';
import { defaultRoles } from '../../src/services/federation/network/documents.js';
import {
  AGREEMENT_KIND, agreementHolds, agreementListView, getAgreement, putAgreement, signAgreement, type NetworkAgreement, type SignedAgreement,
} from '../../src/services/federation/network/agreement.js';
import {
  agreementMessageRefusal, approveAgreement, endAgreement, proposeAgreement, receiveAnswer, receiveEnd, receiveProposal, refuseAgreement, tellRefusals,
} from '../../src/services/federation/network/agreement-hub.js';
import { signNodeRequest } from '../../src/services/signed-node-request.js';

interface Hub { storage: Storage; config: { nodeId: string; baseUrl: string; federationTimeoutMs: number }; publicKey: string }
const hubs: Record<string, Hub> = {};

type Answer = { ok: true } & Record<string, unknown> | { ok: false; status: number; code: string; message: string };
async function deliver(hub: Hub, path: string, body: Record<string, unknown>, headers: Record<string, string>): Promise<Answer> {
  const deps = { storage: hub.storage, config: hub.config };
  const m = await agreementMessageRefusal(deps, headers, body);
  if (!m.ok) return m;
  if (path.endsWith('/proposal')) return receiveProposal(deps, m.message);
  if (path.endsWith('/answer')) return receiveAnswer(deps, m.message);
  return receiveEnd(deps, m.message);
}
async function hub(name: string, network: string): Promise<Hub> {
  const storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  const key = await generateKeyPair();
  await storage.setNodeKey(key.publicKey, key.privateKey);
  const h: Hub = { storage, config: { nodeId: `node-${name}`, baseUrl: `https://${name}.example`, federationTimeoutMs: 1000 }, publicKey: key.publicKey };
  await createNetwork(storage, h.config, { id: network, name: network, createdBy: 'alice', roles: defaultRoles() });
  hubs[name] = h;
  return h;
}

const DAY = 86_400_000;
const MAP = { sisainen: 'sisainen' };
const ask = (from: Hub, network: string, to: Hub, partnerNetwork: string) =>
  proposeAgreement(from, { network, partnerUrl: to.config.baseUrl, partnerNetwork, map: MAP, validDays: 90 }, 'alice');
const signedTo = (from: Hub, to: Hub, body: Record<string, unknown>) =>
  signNodeRequest(from.storage, from.config, to.config.nodeId, { agreement_id: String(body.agreement_id), body_hash: createHash('sha256').update(JSON.stringify(body)).digest('hex') });
async function rawProposal(from: Hub, to: Hub, id: string) {
  const full = { kind: 'proposal', agreement_id: id, network: 'neta', hub_url: from.config.baseUrl, partner_network: 'netb', map: MAP, valid_until: new Date(Date.now() + 90 * DAY).toISOString() };
  return deliver(to, '/v1/federation/agreements/proposal', full, await signedTo(from, to, full));
}
const waitingAt = async (h: Hub, network: string) => (await agreementListView(h.storage, network, h.config.nodeId)).filter(x => x.state === 'asked');
const codeOf = (out: { ok: boolean } & Partial<{ code: string }>): string => (out.ok ? 'ok' : out.code!);
const states = async (id: string) => [(await getAgreement(a.storage, id))!.state, (await getAgreement(b.storage, id))!.state];
const proposed = async (): Promise<string> => { const p = await ask(a, 'neta', b, 'netb'); if (!p.ok) throw new Error(p.code); return p.agreement.id; };

let a: Hub; let b: Hub;
beforeEach(async () => {
  net.during = null; net.loseAnswerOf = null; net.down.clear(); net.lookupDelays = [];
  for (const k of Object.keys(hubs)) delete hubs[k];
  a = await hub('a', 'neta');
  b = await hub('b', 'netb');
}, 30_000);

describe('the room of one hub, when its requests overtake each other', () => {
  it('one hub that sends 40 proposals at once holds five places, and another hub still finds one', async () => {
    // B is in one more network, so it asks that network's hub whose key node-a is (hubKeyRefusal), and the
    // answers come back in another order than the questions went out.
    await saveMembership(b.storage, {
      network: 'third', hub: 'node-third', hubUrl: 'https://third.example', hubPublicKey: 'k', role: 'sisainen', serial: 's', expiresAt: new Date(Date.now() + DAY).toISOString(),
      credential: { text: '{}', signature: '' }, rulesVersion: 1, rules: { text: '{}', signature: '' }, revocationsVersion: 0, joinedAt: new Date().toISOString(),
    } as unknown as Membership);
    net.lookupDelays = Array.from({ length: 40 }, (_, i) => 200 + ((i * 17) % 40) * 10);
    const out = await Promise.all(Array.from({ length: 40 }, (_, i) => rawProposal(a, b, `agr-overtaking${String(i).padStart(3, '0')}`)));
    const c = await hub('c', 'netc');
    const other = codeOf(await ask(c, 'netc', b, 'netb'));
    expect({ taken: out.filter(x => x.ok).length, waiting: (await waitingAt(b, 'netb')).filter(x => x.partner.hub === 'node-a').length, other }).toEqual({ taken: 5, waiting: 5, other: 'ok' });
  }, 30_000);
});

describe('one state on both hubs', () => {
  it('a refusal ends what the proposer holds also when the proposer does not answer at that moment', async () => {
    const id = await proposed();
    net.loseAnswerOf = '/answer';
    // "Your approval is kept: approve again with the same role map to finish, or refuse the proposal."
    expect(codeOf(await approveAgreement(b, id, MAP, 'bob'))).toBe('HUB_UNREACHABLE');
    net.down.add('node-a');
    const refusal = await refuseAgreement(b, id, 'bob');
    net.down.clear();
    expect(refusal).toMatchObject({ ok: true, partner_told: false, agreement: { state: 'refused' } });
    // Decided here: nothing of B's decider is left to do, and the hub's own round tells A when it is back.
    expect([await refuseAgreement(b, id, 'bob'), await endAgreement(b, id, 'bob'), await approveAgreement(b, id, MAP, 'bob')].map(codeOf)).toEqual(['NOT_FOUND', 'NOT_FOUND', 'NOT_FOUND']);
    expect(await tellRefusals(b, Date.now() + 10 * 60_000)).toBe(1);
    expect({ holdsAtA: agreementHolds((await getAgreement(a.storage, id))!), atB: (await getAgreement(b.storage, id))!.state }).toEqual({ holdsAtA: false, atB: 'refused' });
  });

  it('an approval beside one of a process on the version before leaves one state', async () => {
    const id = await proposed();
    // The process on the version before: it signs, sends, and writes the answer with no claim and no condition.
    const rec = (await getAgreement(b.storage, id))!;
    const doc: NetworkAgreement = {
      kind: AGREEMENT_KIND, id, version: 1, valid_until: rec.valid_until, at: new Date(Date.now() - 5).toISOString(),
      sides: [
        { network: 'neta', hub: 'node-a', hub_url: rec.partner.hub_url, hub_key: a.publicKey, hub_pq_key: null, map: rec.their_map! },
        { network: 'netb', hub: 'node-b', hub_url: b.config.baseUrl, hub_key: b.publicKey, hub_pq_key: null, map: MAP },
      ],
    };
    const text = JSON.stringify(doc);
    const mine = (await signAgreement(b.storage, text))!;
    const body = { kind: 'answer', agreement_id: id, decision: 'approve', text, ...mine };
    const answered = await deliver(a, '/v1/federation/agreements/answer', body, await signedTo(b, a, body)) as { ok: true; signature: string; pq_signature: string };
    expect(answered.ok).toBe(true);
    const signed: SignedAgreement = { text, signatures: { 'node-b': mine, 'node-a': { signature: answered.signature, pq_signature: answered.pq_signature } } };
    // The new process approves the same proposal before the first one has written, which it does meanwhile.
    net.during = async () => { await putAgreement(b.storage, id, cur => ({ ...cur!, state: 'active', our_map: MAP, signed, decided_at: doc.at, by: 'carol' })); };
    const out = await approveAgreement(b, id, MAP, 'bob');
    const [atA, atB] = await states(id);
    expect({ answer: codeOf(out), atA, atB }).toMatchObject({ atA: 'active', atB: 'active' });
  });
});

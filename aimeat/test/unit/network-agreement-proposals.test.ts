/**
 * @file test/unit/network-agreement-proposals.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A proposed network agreement between its arrival and its decision (security review
 *   portion 47): the approval answers the proposal that was read, a hub known by one key is not taken
 *   under another, a waiting proposal has a bound for each hub and an end in time, and an approval and a
 *   refusal at the same moment leave one state on both hubs. Two real hubs with a storage each; only the
 *   network between them is replaced: a request goes to the other hub's own verifier and service function.
 * @usage cd aimeat && pnpm exec vitest run test/unit/network-agreement-proposals.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

type Wire = { url: string; path: string; body: Record<string, unknown> };
/** What a test does to the network: run something while a request is on its way, or lose the answer. */
const net: { during: ((w: Wire) => Promise<void>) | null; loseAnswerOf: string | null; before: ((w: Wire) => { status: number; json: unknown } | null) | null } = { during: null, loseAnswerOf: null, before: null };

vi.mock('../../src/utils/peer-fetch-named.js', async () => ({ peerFetchNamed: (await import('../../src/utils/peer-fetch.js')).peerFetch }));
vi.mock('../../src/utils/peer-fetch.js', () => ({
  PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
  peerFetch: vi.fn(async (url: string, init: { body?: string; headers?: Record<string, string> }) => {
    const hub = Object.values(hubs).find(h => url.startsWith(`${h.config.baseUrl}/`));
    if (!hub) return { ok: false, reason: 'unreachable' };
    const path = url.slice(hub.config.baseUrl.length);
    const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>;
    const early = net.before?.({ url, path, body });
    if (early) return { ok: true, status: early.status, json: early.json };
    const out = await deliver(hub, path, body, init.headers ?? {});
    const during = net.during;
    net.during = null;
    await during?.({ url, path, body });
    if (net.loseAnswerOf && path.endsWith(net.loseAnswerOf)) { net.loseAnswerOf = null; return { ok: false, reason: 'timeout' }; }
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
import type { FederationPeerRecord, Storage } from '../../src/storage/interface.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { createNetwork } from '../../src/services/federation/network/store.js';
import { defaultRoles } from '../../src/services/federation/network/documents.js';
import { agreementHolds, agreementListView, getAgreement, listAgreements, putAgreement, type AgreementRecord } from '../../src/services/federation/network/agreement.js';
import {
  agreementMessageRefusal, agreementsForMembers, approveAgreement, endAgreement, proposeAgreement, receiveAnswer, receiveEnd, receiveProposal, refuseAgreement,
} from '../../src/services/federation/network/agreement-hub.js';
import { signNodeRequest } from '../../src/services/signed-node-request.js';
import { createHash } from 'node:crypto';

interface Hub { storage: Storage; config: { nodeId: string; baseUrl: string; federationTimeoutMs: number }; publicKey: string; privateKey: string }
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

/** A hub `name` at its own address; `nodeId` differs from the name when its card claims another node's id. */
async function hub(name: string, network: string, nodeId = `node-${name}`, baseUrl = `https://${name}.example`): Promise<Hub> {
  const storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  const key = await generateKeyPair();
  await storage.setNodeKey(key.publicKey, key.privateKey);
  const h: Hub = { storage, config: { nodeId, baseUrl, federationTimeoutMs: 1000 }, publicKey: key.publicKey, privateKey: key.privateKey };
  await createNetwork(storage, h.config, { id: network, name: network, createdBy: 'alice', roles: defaultRoles() });
  hubs[name] = h;
  return h;
}

const DAY = 86_400_000;
const MAP = { sisainen: 'sisainen' };
/** `from` asks the hub at `to` for an agreement with `partnerNetwork`. */
const ask = (from: Hub, network: string, to: Hub, partnerNetwork: string) =>
  proposeAgreement(from, { network, partnerUrl: to.config.baseUrl, partnerNetwork, map: MAP, validDays: 90 }, 'alice');
/** A proposal sent by hand, as a hub that chooses its own id and content sends it. */
async function rawProposal(from: Hub, to: Hub, body: Record<string, unknown>) {
  const full: Record<string, unknown> = { kind: 'proposal', network: 'neta', hub_url: from.config.baseUrl, partner_network: 'netb', map: MAP, valid_until: new Date(Date.now() + 90 * DAY).toISOString(), ...body };
  const headers = await signNodeRequest(from.storage, from.config, to.config.nodeId, { agreement_id: String(full.agreement_id), body_hash: createHash('sha256').update(JSON.stringify(full)).digest('hex') });
  return deliver(to, '/v1/federation/agreements/proposal', full, headers);
}
const waitingAt = async (h: Hub, network: string) => (await agreementListView(h.storage, network, h.config.nodeId)).filter(a => a.state === 'asked');
const codeOf = (out: { ok: boolean } & Partial<{ code: string }>): string => (out.ok ? 'ok' : out.code!);

let a: Hub; let b: Hub;
beforeEach(async () => {
  net.during = null; net.loseAnswerOf = null; net.before = null;
  for (const k of Object.keys(hubs)) delete hubs[k];
  a = await hub('a', 'neta');
  b = await hub('b', 'netb');
}, 30_000);
afterEach(() => { vi.useRealTimers(); });

describe('the approval answers the proposal that was read', () => {
  it('the designed use: proposed, approved, and both hubs hold the same active agreement', async () => {
    const p = await ask(a, 'neta', b, 'netb');
    expect(codeOf(p)).toBe('ok');
    const [waiting] = await waitingAt(b, 'netb');
    const out = await approveAgreement(b, waiting.id, MAP, 'bob');
    expect(codeOf(out)).toBe('ok');
    const atA = (await getAgreement(a.storage, waiting.id))!;
    const atB = (await getAgreement(b.storage, waiting.id))!;
    expect([agreementHolds(atA), agreementHolds(atB)]).toEqual([true, true]);
    expect(atA.signed).toEqual(atB.signed);
    expect('approving' in atB).toBe(false);
    expect((await agreementsForMembers(b.storage, 'netb')).map(x => x.id)).toEqual([waiting.id]);
  });

  it('a second proposal under an id that waits changes nothing', async () => {
    expect(codeOf(await rawProposal(a, b, { agreement_id: 'agr-readbyalice01' }))).toBe('ok');
    const read = (await getAgreement(b.storage, 'agr-readbyalice01'))!;
    const changed = await rawProposal(a, b, { agreement_id: 'agr-readbyalice01', map: { sisainen: 'sisainen', kumppani: 'sisainen' }, settlement: { period_days: 366, cap_morsels: 1_000_000 }, valid_until: new Date(Date.now() + 3000 * DAY).toISOString() });
    expect(changed).toMatchObject({ ok: false, status: 409, code: 'AGREEMENT_EXISTS' });
    expect(await getAgreement(b.storage, 'agr-readbyalice01')).toEqual(read);
  });

  it('the same proposal sent again is answered as the one that waits', async () => {
    const valid_until = new Date(Date.now() + 90 * DAY).toISOString();
    expect(codeOf(await rawProposal(a, b, { agreement_id: 'agr-sentagain0001', valid_until }))).toBe('ok');
    expect(await rawProposal(a, b, { agreement_id: 'agr-sentagain0001', valid_until })).toEqual({ ok: true, state: 'asked' });
    expect(await waitingAt(b, 'netb')).toHaveLength(1);
  });
});

describe('a hub this node knows by one key is not taken under another', () => {
  const link = (h: Hub, nodeId: string, publicKey: string) => h.storage.saveFederationPeer({
    nodeId, url: `https://${nodeId}.example`, publicKey, status: 'active', addedAt: new Date().toISOString(), lastSeen: new Date().toISOString(),
    shareCatalogue: true, replicateMemory: false, allowRouting: false, allowMessaging: true, allowBroadcast: false, allowSettlement: false,
    peerMode: 'federation', allowFederatedAuth: false, federationAuthScopes: [], tier: 'member',
  } as unknown as FederationPeerRecord);

  it('a proposal whose card claims the id of a directly linked node is refused', async () => {
    await link(b, 'node-carol', (await generateKeyPair()).publicKey);
    const stranger = await hub('stranger', 'neta', 'node-carol');
    expect(await rawProposal(stranger, b, { agreement_id: 'agr-namedcarol001' })).toMatchObject({ ok: false, status: 409, code: 'PEER_KEY_MISMATCH' });
    expect(await listAgreements(b.storage, 'netb')).toEqual([]);
  });

  it('nor one that claims this node\'s own id', async () => {
    const stranger = await hub('stranger', 'neta', 'node-b');
    expect(await rawProposal(stranger, b, { agreement_id: 'agr-namedyourself' })).toMatchObject({ ok: false, status: 400 });
    expect(await listAgreements(b.storage, 'netb')).toEqual([]);
  });

  it('nor one that claims the hub of an agreement that holds', async () => {
    const p = await ask(a, 'neta', b, 'netb');
    if (!p.ok) throw new Error(p.code);
    expect(codeOf(await approveAgreement(b, p.agreement.id, MAP, 'bob'))).toBe('ok');
    const stranger = await hub('stranger', 'neta', 'node-a');
    expect(await rawProposal(stranger, b, { agreement_id: 'agr-secondkeyofa1' })).toMatchObject({ ok: false, status: 409, code: 'PEER_KEY_MISMATCH' });
    expect(await waitingAt(b, 'netb')).toEqual([]);
  });

  it('a proposal is not sent to a hub whose card shows another key than the linked one', async () => {
    await link(a, 'node-b', (await generateKeyPair()).publicKey);
    expect(await ask(a, 'neta', b, 'netb')).toMatchObject({ ok: false, status: 409, code: 'PEER_KEY_MISMATCH' });
    expect(await listAgreements(b.storage, 'netb')).toEqual([]);
  });

  it('a proposal that waited from before the check is not approved under the other key', async () => {
    const p = await ask(a, 'neta', b, 'netb');
    if (!p.ok) throw new Error(p.code);
    await link(b, 'node-a', (await generateKeyPair()).publicKey);
    expect(await approveAgreement(b, p.agreement.id, MAP, 'bob')).toMatchObject({ ok: false, status: 409, code: 'PEER_KEY_MISMATCH' });
    expect((await getAgreement(a.storage, p.agreement.id))!.state).toBe('proposed');
  });

  it('the linked node itself, with the key this node holds, proposes and is approved', async () => {
    await link(b, 'node-a', a.publicKey);
    const p = await ask(a, 'neta', b, 'netb');
    if (!p.ok) throw new Error(p.code);
    expect(codeOf(await approveAgreement(b, p.agreement.id, MAP, 'bob'))).toBe('ok');
  });
});

describe('a waiting proposal has a bound for each hub, and an end', () => {
  it('one hub holds five places, and another hub still finds one', async () => {
    for (let i = 0; i < 5; i++) expect(codeOf(await ask(a, 'neta', b, 'netb'))).toBe('ok');
    expect(await ask(a, 'neta', b, 'netb')).toMatchObject({ ok: false, status: 429, code: 'TOO_MANY_PROPOSALS' });
    expect(await waitingAt(b, 'netb')).toHaveLength(5);
    const c = await hub('c', 'netc');
    expect(codeOf(await ask(c, 'netc', b, 'netb'))).toBe('ok');
    expect(await waitingAt(b, 'netb')).toHaveLength(6);
  });

  it('a new key at the same address does not get five more', async () => {
    for (let i = 0; i < 5; i++) expect(codeOf(await ask(a, 'neta', b, 'netb'))).toBe('ok');
    const again = await hub('again', 'neta', 'node-again', 'https://a.example/second');
    expect(await rawProposal(again, b, { agreement_id: 'agr-newkeysamehost' })).toMatchObject({ ok: false, status: 429, code: 'TOO_MANY_PROPOSALS' });
  });

  it('a decided proposal frees its place', async () => {
    for (let i = 0; i < 5; i++) expect(codeOf(await ask(a, 'neta', b, 'netb'))).toBe('ok');
    const [first] = await waitingAt(b, 'netb');
    expect(codeOf(await refuseAgreement(b, first.id, 'bob'))).toBe('ok');
    expect(codeOf(await ask(a, 'neta', b, 'netb'))).toBe('ok');
  });

  it('proposals sent at the same moment stay inside the bound', async () => {
    const out = await Promise.all(Array.from({ length: 12 }, (_, i) => rawProposal(a, b, { agreement_id: `agr-samemoment${String(i).padStart(3, '0')}` })));
    expect(out.filter(x => x.ok)).toHaveLength(5);
    expect(await waitingAt(b, 'netb')).toHaveLength(5);
  });

  /** Set back the arrival of every waiting proposal at `h`. */
  const age = async (h: Hub, days: number) => {
    for (const r of await listAgreements(h.storage)) await putAgreement(h.storage, r.id, cur => ({ ...(cur as AgreementRecord), proposed_at: new Date(Date.parse(cur!.proposed_at) - days * DAY).toISOString() }));
  };

  it('a proposal waits 30 days: then it holds no place, is not listed and is not approved', async () => {
    for (let i = 0; i < 5; i++) expect(codeOf(await ask(a, 'neta', b, 'netb'))).toBe('ok');
    const [old] = await waitingAt(b, 'netb');
    await age(b, 30.5);
    expect(await waitingAt(b, 'netb')).toEqual([]);
    expect(await approveAgreement(b, old.id, MAP, 'bob')).toMatchObject({ ok: false, status: 409, code: 'PROPOSAL_EXPIRED' });
    expect((await getAgreement(a.storage, old.id))!.state).toBe('proposed');
    expect(codeOf(await ask(a, 'neta', b, 'netb'))).toBe('ok');
    expect(await waitingAt(b, 'netb')).toHaveLength(1);
  });

  it('a proposal waited out is removed when the next one arrives; a decided agreement stays', async () => {
    const p = await ask(a, 'neta', b, 'netb');
    if (!p.ok) throw new Error(p.code);
    expect(codeOf(await approveAgreement(b, p.agreement.id, MAP, 'bob'))).toBe('ok');
    const q = await ask(a, 'neta', b, 'netb');
    if (!q.ok) throw new Error(q.code);
    await age(b, 40);
    const r = await ask(a, 'neta', b, 'netb');
    if (!r.ok) throw new Error(r.code);
    expect((await listAgreements(b.storage, 'netb')).map(x => x.id).sort()).toEqual([p.agreement.id, r.agreement.id].sort());
  });
});

describe('an approval and a refusal at the same moment leave one state on both hubs', () => {
  const states = async (id: string) => [(await getAgreement(a.storage, id))!.state, (await getAgreement(b.storage, id))!.state];
  const proposed = async (): Promise<string> => { const p = await ask(a, 'neta', b, 'netb'); if (!p.ok) throw new Error(p.code); return p.agreement.id; };

  it('a refusal while the approval is on its way', async () => {
    const id = await proposed();
    let refusal: unknown;
    net.during = async () => { refusal = await refuseAgreement(b, id, 'carol'); };
    expect(codeOf(await approveAgreement(b, id, MAP, 'bob'))).toBe('ok');
    expect(refusal).toMatchObject({ ok: false, status: 409, code: 'AGREEMENT_BEING_DECIDED' });
    expect(await states(id)).toEqual(['active', 'active']);
  });

  it('two approvals with different role maps: one is taken', async () => {
    const id = await proposed();
    const out = await Promise.all([approveAgreement(b, id, MAP, 'bob'), approveAgreement(b, id, { sisainen: 'kumppani' }, 'carol')]);
    expect(out.map(codeOf).sort()).toEqual(['AGREEMENT_BEING_DECIDED', 'ok']);
    expect(await states(id)).toEqual(['active', 'active']);
    expect((await getAgreement(a.storage, id))!.signed!.text).toBe((await getAgreement(b.storage, id))!.signed!.text);
  });

  it('a refusal and an approval started together', async () => {
    const id = await proposed();
    await Promise.all([refuseAgreement(b, id, 'carol'), approveAgreement(b, id, MAP, 'bob')]);
    const [atA, atB] = await states(id);
    expect(atA).toBe(atB);
  });

  it('an approval whose answer was lost is finished by approving again', async () => {
    const id = await proposed();
    net.loseAnswerOf = '/answer';
    expect(await approveAgreement(b, id, MAP, 'bob')).toMatchObject({ ok: false, status: 502, code: 'HUB_UNREACHABLE' });
    expect(await states(id)).toEqual(['active', 'asked']);
    // Another role map would be another text than the one the proposer may hold already.
    expect(await approveAgreement(b, id, { sisainen: 'kumppani' }, 'bob')).toMatchObject({ ok: false, status: 409, code: 'APPROVAL_SENT' });
    expect(codeOf(await approveAgreement(b, id, MAP, 'bob'))).toBe('ok');
    expect(await states(id)).toEqual(['active', 'active']);
    expect((await getAgreement(a.storage, id))!.signed).toEqual((await getAgreement(b.storage, id))!.signed);
  });

  it('or ended by a refusal', async () => {
    const id = await proposed();
    net.loseAnswerOf = '/answer';
    expect(codeOf(await approveAgreement(b, id, MAP, 'bob'))).toBe('HUB_UNREACHABLE');
    expect(codeOf(await refuseAgreement(b, id, 'bob'))).toBe('ok');
    expect(await states(id)).toEqual(['ended', 'refused']);
    expect(agreementHolds((await getAgreement(a.storage, id))!)).toBe(false);
  });

  it('a proposer of an older version answers the second approval with AGREEMENT_DECIDED: nothing stays active on one side only', async () => {
    const id = await proposed();
    net.loseAnswerOf = '/answer';
    expect(codeOf(await approveAgreement(b, id, MAP, 'bob'))).toBe('HUB_UNREACHABLE');
    net.before = w => (w.path.endsWith('/answer') ? { status: 409, json: { error: { code: 'AGREEMENT_DECIDED', message: 'This agreement was decided already.' } } } : null);
    expect(await approveAgreement(b, id, MAP, 'bob')).toMatchObject({ ok: false, status: 409, code: 'AGREEMENT_DECIDED' });
    expect(await states(id)).toEqual(['ended', 'refused']);
  });

  it('an approval the proposer refuses for its content leaves the proposal open for a decision', async () => {
    const id = await proposed();
    net.before = w => (w.path.endsWith('/answer') ? { status: 409, json: { error: { code: 'AGREEMENT_CHANGED', message: 'not the one' } } } : null);
    expect(codeOf(await approveAgreement(b, id, MAP, 'bob'))).toBe('AGREEMENT_CHANGED');
    net.before = null;
    expect(codeOf(await approveAgreement(b, id, { sisainen: 'kumppani' }, 'bob'))).toBe('ok');
    expect(await states(id)).toEqual(['active', 'active']);
  });

  it('the proposer takes the first of two answers', async () => {
    const id = await proposed();
    expect(codeOf(await approveAgreement(b, id, MAP, 'bob'))).toBe('ok');
    const body = { kind: 'answer', agreement_id: id, decision: 'refuse' };
    const headers = await signNodeRequest(b.storage, b.config, a.config.nodeId, { agreement_id: id, body_hash: createHash('sha256').update(JSON.stringify(body)).digest('hex') });
    expect(await deliver(a, '/v1/federation/agreements/answer', body, headers)).toMatchObject({ ok: false, status: 409, code: 'AGREEMENT_DECIDED' });
    expect((await getAgreement(a.storage, id))!.state).toBe('active');
  });

  it('the proposer ends it before the approver has its answer: neither side keeps it', async () => {
    const id = await proposed();
    net.during = async () => { expect(codeOf(await endAgreement(a, id, 'alice'))).toBe('ok'); };
    expect(await approveAgreement(b, id, MAP, 'bob')).toMatchObject({ ok: false, status: 409, code: 'AGREEMENT_DECIDED' });
    expect(await states(id)).toEqual(['ended', 'refused']);
  });

  it('an ending signed by the partner ends an active agreement on both sides', async () => {
    const id = await proposed();
    expect(codeOf(await approveAgreement(b, id, MAP, 'bob'))).toBe('ok');
    expect(await endAgreement(a, id, 'alice')).toMatchObject({ ok: true, partner_told: true });
    expect(await states(id)).toEqual(['ended', 'ended']);
    expect(await sign(a.privateKey, 'x')).toBeTruthy();
  });
});

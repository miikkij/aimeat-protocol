/**
 * @file test/unit/network-agreement-refusal-told.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A refused proposal reaches its proposer (security review portion 47): after an approval whose
 *   answer was lost the proposer holds the agreement, so the refusal is told again until it has taken it,
 *   also when a proxy answered in its place or the sent approval is not on record, and a proposer that is
 *   gone for good holds nobody up. Two real hubs with a storage each.
 * @usage cd aimeat && pnpm exec vitest run test/unit/network-agreement-refusal-told.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

type Wire = { url: string; path: string; body: Record<string, unknown> };
/** What a test does to the network: run something while a request is on its way, lose an answer, or take a hub down. */
const net: { during: ((w: Wire) => Promise<void>) | null; loseAnswerOf: string | null; down: Set<string>; lookupDelays: number[]; page: { status: number } | null } = { page: null, during: null, loseAnswerOf: null, down: new Set(), lookupDelays: [] };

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
    // A reverse proxy in front of the hub answers with a page of its own while the hub restarts.
    if (net.page) return { ok: true, status: net.page.status, text: "404 page not found", json: undefined };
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

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { createNetwork } from '../../src/services/federation/network/store.js';
import { defaultRoles } from '../../src/services/federation/network/documents.js';
import {
  agreementHolds, agreementListView, getAgreement, putAgreement,
} from '../../src/services/federation/network/agreement.js';
import {
  agreementMessageRefusal, approveAgreement, proposeAgreement, receiveAnswer, receiveEnd, receiveProposal, refuseAgreement, tellRefusals,
} from '../../src/services/federation/network/agreement-hub.js';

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

const MAP = { sisainen: 'sisainen' };
const ask = (from: Hub, network: string, to: Hub, partnerNetwork: string) =>
  proposeAgreement(from, { network, partnerUrl: to.config.baseUrl, partnerNetwork, map: MAP, validDays: 90 }, 'alice');
const codeOf = (out: { ok: boolean } & Partial<{ code: string }>): string => (out.ok ? 'ok' : out.code!);
const proposed = async (): Promise<string> => { const p = await ask(a, 'neta', b, 'netb'); if (!p.ok) throw new Error(p.code); return p.agreement.id; };

let a: Hub; let b: Hub;
beforeEach(async () => {
  net.during = null; net.loseAnswerOf = null; net.down.clear(); net.lookupDelays = []; net.page = null;
  for (const k of Object.keys(hubs)) delete hubs[k];
  a = await hub('a', 'neta');
  b = await hub('b', 'netb');
}, 30_000);

/** The hub's round, some minutes from now. */
const round = (minutes = 10) => tellRefusals(b, Date.now() + minutes * 60_000);
const DONE = { refusal: 'ok', holdsAtA: false, atB: 'refused' };
/** What each hub holds of `id` after B's decider refused it. */
const after = async (id: string, refusal: Parameters<typeof codeOf>[0]) => ({ refusal: codeOf(refusal), holdsAtA: agreementHolds((await getAgreement(a.storage, id))!), atB: (await getAgreement(b.storage, id))!.state });
/** An approval A signed, whose answer did not reach B. */
const lostApproval = async (): Promise<string> => {
  const id = await proposed();
  net.loseAnswerOf = '/answer';
  expect(codeOf(await approveAgreement(b, id, MAP, 'bob'))).toBe('HUB_UNREACHABLE');
  expect(agreementHolds((await getAgreement(a.storage, id))!)).toBe(true);
  return id;
};

describe('the settlement terms of a proposal come back in the answer', () => {
  const withTerms = async (): Promise<string> => {
    const p = await proposeAgreement(a, { network: 'neta', partnerUrl: b.config.baseUrl, partnerNetwork: 'netb', map: MAP, validDays: 90, settlement: { period_days: 30, cap_morsels: 500 } }, 'alice');
    if (!p.ok) throw new Error(p.code);
    return p.agreement.id;
  };

  it('they are the same terms when the store gives their keys back in another order, as PostgreSQL does', async () => {
    const id = await withTerms();
    await putAgreement(a.storage, id, cur => ({ ...cur!, settlement: { cap_morsels: 500, period_days: 30 } }));
    expect(codeOf(await approveAgreement(b, id, MAP, 'bob'))).toBe('ok');
    expect(agreementHolds((await getAgreement(a.storage, id))!)).toBe(true);
  });

  it('other terms are refused still', async () => {
    const id = await withTerms();
    await putAgreement(b.storage, id, cur => ({ ...cur!, settlement: { period_days: 30, cap_morsels: 5000 } }));
    expect(codeOf(await approveAgreement(b, id, MAP, 'bob'))).toBe('AGREEMENT_CHANGED');
    expect(agreementHolds((await getAgreement(a.storage, id))!)).toBe(false);
  });
});

describe('a refusal of a proposal the proposer holds as an agreement', () => {
  it('a 404 page of the proxy in front of the proposer is not its word that it holds nothing', async () => {
    const id = await lostApproval();
    net.page = { status: 404 };
    const refusal = await refuseAgreement(b, id, 'bob');
    net.page = null;
    expect(refusal).toMatchObject({ ok: true, partner_told: false });
    expect(await round()).toBe(1);
    expect(await after(id, refusal)).toEqual(DONE);
  });

  it('nor does such a page at the second approval make the first one unsent', async () => {
    const id = await lostApproval();
    net.page = { status: 404 };
    await approveAgreement(b, id, MAP, 'bob');
    net.page = null;
    // The sent text is still on record, so another map is not taken in its place.
    expect((await getAgreement(b.storage, id))!.approving?.text).toBeTruthy();
    expect(await after(id, await refuseAgreement(b, id, 'bob'))).toEqual(DONE);
  });

  it('an approval the version before sent, which wrote nothing when its answer was lost', async () => {
    const id = await lostApproval();
    // The version before left the row as it was: waiting, with no trace of the approval.
    await putAgreement(b.storage, id, cur => ({ ...cur!, approving: undefined }));
    expect(await after(id, await refuseAgreement(b, id, 'bob'))).toEqual(DONE);
  });

  it('a proposer that is gone for good holds nobody up, and is asked more and more seldom', async () => {
    const id = await lostApproval();
    net.down.add('node-a');
    expect(await refuseAgreement(b, id, 'bob')).toMatchObject({ ok: true, partner_told: false });
    const [row] = await agreementListView(b.storage, 'netb', 'node-b');
    expect(row).toMatchObject({ id, state: 'refused' });
    expect(row).not.toHaveProperty('untold');
    const nextIn = async () => Math.round((Date.parse((await getAgreement(b.storage, id))!.untold!.next) - Date.now()) / 60_000);
    expect(await nextIn()).toBe(10);
    expect(await round(5), 'not yet due').toBe(0);
    expect(await nextIn()).toBe(10);
    expect(await round(11)).toBe(0);
    expect(await nextIn()).toBe(20);
    // It is back a day later.
    net.down.clear();
    expect(await round(24 * 60)).toBe(1);
    expect(await after(id, { ok: true })).toEqual(DONE);
    expect(await round(48 * 60), 'told once').toBe(0);
  });
});

describe('the designed use', () => {
  it('a refusal is told at once, and a term longer than an agreement may run is not taken', async () => {
    const id = await proposed();
    expect(await refuseAgreement(b, id, 'bob')).toMatchObject({ ok: true, partner_told: true, agreement: { state: 'refused' } });
    expect((await getAgreement(a.storage, id))!.state).toBe('refused');
    expect((await getAgreement(b.storage, id))!).not.toHaveProperty('untold');
    const long = await proposeAgreement(a, { network: 'neta', partnerUrl: b.config.baseUrl, partnerNetwork: 'netb', map: MAP, validDays: 3650 }, 'alice');
    expect(codeOf(long), 'the longest one').toBe('ok');
    const body = { kind: 'proposal', agreement_id: 'agr-toolong0001', network: 'neta', hub_url: a.config.baseUrl, partner_network: 'netb', map: MAP, valid_until: '9000-01-01T00:00:00.000Z' };
    expect(await receiveProposal({ storage: b.storage, config: b.config }, { kind: 'proposal', from: 'node-a', body, card: { nodeId: 'node-a', publicKey: a.publicKey } })).toMatchObject({ ok: false, status: 400 });
  });
});

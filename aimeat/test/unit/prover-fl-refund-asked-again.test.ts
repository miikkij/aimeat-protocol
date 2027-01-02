/**
 * @file test/unit/prover-fl-refund-asked-again.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A refund between two servers that is asked for again after an answer that did not come (security
 *   review portion 43, change-prover run on FL), each server with its own storage and node key; peerFetch is
 *   stubbed to call the other server's receiveWorkStep:
 *   - the other server never had a copy of the dispute: its 404 is not the word that the refund is made;
 *   - the other server turns the repeated step away before it reads it (a paused link, a rate limit): that
 *     says nothing about the first ask, so the dispute goes on waiting.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fl-refund-asked-again.test.ts
 * @version-history
 *   v1.0.1 — 2027-01-02 — The provider's share is out of the balance while the ask is out (Core 2027-01 FED-48); the
 *     old expectation had it there until the home answered.
 *   v1.0.0 — 2026-12-23 — Initial (change-prover run, security review portion 43).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const HOME = 'aimeat-unit-again-home';
const PROV = 'aimeat-unit-again-prov';
/** `up`; `lost`: the step is taken and the answer does not arrive; `silent`: nobody took it and nobody answered; `turned-away`: refused before it is read. */
type Line = 'up' | 'lost' | 'silent' | 'turned-away';
const net = { line: 'up' as Line, refusal: { status: 403, code: 'PEER_NOT_ACTIVE' }, sides: new Map<string, { storage: unknown; config: unknown; key: string }>() };

vi.mock('../../src/utils/peer-fetch.js', async () => ({
  PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
  peerFetch: async (url: string, init: RequestInit = {}) => {
    if (net.line === 'silent') return { ok: false, reason: 'timeout', message: 'no answer' };
    if (net.line === 'turned-away') {
      const json = { error: { code: net.refusal.code, message: 'Not now.' } };
      return { ok: true, status: net.refusal.status, headers: new Headers(), text: JSON.stringify(json), json };
    }
    const target = url.includes('home.test') ? HOME : PROV;
    const source = target === HOME ? PROV : HOME;
    const { receiveWorkStep } = await import('../../src/services/federation/work/receive.js');
    const at = net.sides.get(target)!;
    const body = JSON.parse(String(init.body)) as { step: unknown };
    const out = await receiveWorkStep({ storage: at.storage, config: at.config } as never, { node: source, publicKey: net.sides.get(source)!.key, via: 'peer' }, body.step);
    if (net.line === 'lost') return { ok: false, reason: 'timeout', message: 'no answer' };
    return { ok: true, status: out.status, headers: new Headers(), text: JSON.stringify(out.body), json: out.body };
  },
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, WorkRecord } from '../../src/storage/interface.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { peerRegistry } from '../../src/services/peer/registry.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { acceptFaultAcross, resolveAcross } from '../../src/services/federation/work/dispute.js';
import { runDisputeTimeoutJob } from '../../src/services/disputes/timeout.js';
import { withdrawDispute } from '../../src/services/disputes/moves.js';

let home: Storage; let prov: Storage;
let homeConfig: AimeatConfig; let provConfig: AimeatConfig;
let n = 0;

const TOLL = 10;
const ALICE = `alice@${HOME}`;                 // asked for the work, at home
const BOB = `bob@${PROV}`;                     // did it, on the provider's server
const CAROL = `carol@${HOME}`;                 // the operator at home

const person = (node: string, name: string, morselBalance: number) => {
  const now = new Date().toISOString();
  return { username: name, nodeId: node, ghii: `${name}@${node}`, displayName: name, verificationLevel: 0, ownerName: name, totpEnabled: false, morselBalance, loginCount: 0, createdAt: now, updatedAt: now } as never;
};
const balance = async (s: Storage, ghii: string) => (await s.getGHII(ghii))?.morselBalance ?? null;
const balances = async () => [await balance(home, ALICE), await balance(prov, BOB)];
const setBalance = async (s: Storage, ghii: string, want: number) => {
  const cur = (await balance(s, ghii)) ?? 0;
  if (cur > want) await s.debitBalance(ghii, cur - want);
  if (cur < want) await s.creditBalance(ghii, want - cur);
};

/** One delivered work item with its dispute at home and, unless `copy` is false, its copy on the provider's server. */
async function item(copy = true): Promise<{ tc: string; id: string }> {
  n++;
  const tc = `tc-1765000000${String(300 + n)}-ddddddd${n % 10}`;
  const id = `dispute-0123456789ac${String(1000 + n)}`;
  const at = new Date().toISOString();
  for (const [s, side] of [[home, 'requester'], [prov, 'provider']] as const) {
    const disputed = side === 'requester' || copy;
    await s.createWork({
      trackingCode: tc, status: disputed ? 'disputed' : 'delivered', actionId: 'a', providerGaii: `worker#bob@${PROV}`, requesterGaii: ALICE, input: { n: 1 },
      cost: { toll: TOLL, networkFee: 0, total: TOLL, inEscrow: 0 }, ttlExpiresAt: at, createdAt: at, updatedAt: at,
      federation: { side, peerNode: side === 'requester' ? PROV : HOME, via: 'peer', steps: [] },
    } as unknown as WorkRecord);
    if (disputed) await s.createDispute({ id, trackingCode: tc, status: 'open', openedBy: ALICE, reason: 'wrong', createdAt: at, updatedAt: at });
  }
  return { tc, id };
}
const at = async (s: Storage, tc: string) => ({ work: (await s.getWork(tc))!, dispute: (await s.getDisputeByTrackingCode(tc))! });
const rule = async (tc: string) => {
  const { work, dispute } = await at(home, tc);
  return resolveAcross({ storage: home, config: homeConfig }, work, dispute, { toRequester: TOLL, burned: 0, ruling: 'requester_wins', reason: 'wrong', actor: CAROL, event: 'operator_ruled' });
};

beforeAll(async () => {
  home = new SqliteStorage(':memory:') as unknown as Storage;
  prov = new SqliteStorage(':memory:') as unknown as Storage;
  const hk = await generateKeyPair(); const pk = await generateKeyPair();
  await home.setNodeKey(hk.publicKey, hk.privateKey);
  await prov.setNodeKey(pk.publicKey, pk.privateKey);
  homeConfig = { ...loadConfig().config, nodeId: HOME, baseUrl: 'https://home.test' } as AimeatConfig;
  provConfig = { ...loadConfig().config, nodeId: PROV, baseUrl: 'https://prov.test' } as AimeatConfig;
  net.sides.set(HOME, { storage: home, config: homeConfig, key: hk.publicKey });
  net.sides.set(PROV, { storage: prov, config: provConfig, key: pk.publicKey });
  const now = new Date().toISOString();
  const peer = (nodeId: string, url: string, publicKey: string) => ({
    nodeId, url, publicKey, status: 'active', addedAt: now, lastSeen: now, shareCatalogue: false, replicateMemory: false, allowRouting: true,
    allowMessaging: true, allowBroadcast: false, allowSettlement: true, peerMode: 'federation', allowFederatedAuth: false, federationAuthScopes: [],
  } as PeerInfo);
  peerRegistry<PeerInfo>(HOME).set(PROV, peer(PROV, 'https://prov.test', pk.publicKey));
  peerRegistry<PeerInfo>(PROV).set(HOME, peer(HOME, 'https://home.test', hk.publicKey));
  await home.createGHII(person(HOME, 'alice', 0));
  await prov.createGHII(person(PROV, 'bob', 50));
}, 60_000);

beforeEach(async () => {
  net.line = 'up';
  await setBalance(home, ALICE, 0); await setBalance(prov, BOB, 50);
});
afterAll(() => { for (const s of [home, prov]) void (s as unknown as { close?: () => void }).close?.(); });

describe('the other server holds no copy of the dispute', () => {
  it('its 404 to the refund asked again credits nobody: no provider was debited', async () => {
    const { tc } = await item(false);
    net.line = 'silent';
    expect((await rule(tc)).ok).toBe(false);
    expect(await balances()).toEqual([0, 50]);
    net.line = 'up';
    await runDisputeTimeoutJob(homeConfig, home);
    // The provider's server took nothing back, so nothing may arrive at home.
    expect(await balances()).toEqual([0, 50]);
  });
});

describe.each([{ status: 403, code: 'POLICY_DENIED' }, { status: 429, code: 'RATE_LIMITED' }])('the repeated step is turned away before it is read ($status)', (refusal) => {
  it('a ruling the provider\'s server made already still reaches the requester', async () => {
    const { tc } = await item();
    net.line = 'lost';
    expect((await rule(tc)).ok).toBe(false);
    expect(await balances()).toEqual([0, 40]);
    net.line = 'turned-away'; net.refusal = refusal;
    await runDisputeTimeoutJob(homeConfig, home);
    net.line = 'up';
    // The answer to the first ask is still not known, so a withdrawal must not end the dispute with nothing.
    await withdrawDispute({ storage: home, config: homeConfig, me: ALICE, isParty: i => i === ALICE }, tc);
    await runDisputeTimeoutJob(homeConfig, home);
    expect(await balances()).toEqual([10, 40]);
  });

  it('a fault the requester\'s server credited already is still taken from the provider', async () => {
    const { tc } = await item();
    const { work, dispute } = await at(prov, tc);
    net.line = 'lost';
    expect((await acceptFaultAcross({ storage: prov, config: provConfig }, work, dispute, BOB)).ok).toBe(false);
    // The share left the provider before the other server was asked (Core FED-48); [10, 50] was the order until 2027-01-02.
    expect(await balances()).toEqual([10, 40]);
    net.line = 'turned-away'; net.refusal = refusal;
    await runDisputeTimeoutJob(provConfig, prov);
    net.line = 'up';
    await runDisputeTimeoutJob(provConfig, prov);
    expect(await balances()).toEqual([10, 40]);
  });
});

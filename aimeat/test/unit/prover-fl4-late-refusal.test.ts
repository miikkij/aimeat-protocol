/**
 * @file test/unit/prover-fl4-late-refusal.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two calls that ask the provider's server for one refund (security review portion 43,
 *   change-prover run 4 on FL), each server with its own storage and node key. The first is refused, because
 *   the provider's balance is short, and its answer is slow. The provider gets morsels, the second call is
 *   taken and its answer is lost, and only then the first refusal arrives. That refusal was given before the
 *   second call was taken, so it says nothing about it, and the dispute goes on waiting.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fl4-late-refusal.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (change-prover run 4, security review portion 43).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const HOME = 'aimeat-unit-late-refusal-home';
const PROV = 'aimeat-unit-late-refusal-prov';
/** What happens to the other server's real answer: `slow` holds it until `before` has run, `lost` drops it. */
interface Planned { how: 'slow' | 'lost'; before?: () => Promise<void> }
const net = { plan: [] as Planned[], answers: [] as string[], sides: new Map<string, { storage: unknown; config: unknown; key: string }>() };

vi.mock('../../src/utils/peer-fetch.js', () => ({
  PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
  peerFetch: async (url: string, init: RequestInit = {}) => {
    const planned = net.plan.shift();
    const target = url.includes('home.test') ? HOME : PROV;
    const source = target === HOME ? PROV : HOME;
    const { receiveWorkStep } = await import('../../src/services/federation/work/receive.js');
    const at = net.sides.get(target)!;
    const body = JSON.parse(String(init.body)) as { step: unknown };
    const out = await receiveWorkStep({ storage: at.storage, config: at.config } as never, { node: source, publicKey: net.sides.get(source)!.key, via: 'peer' }, body.step);
    net.answers.push(`${out.status} ${(out.body as { error?: { code?: string } }).error?.code ?? 'taken'}`);
    await planned?.before?.();
    if (planned?.how === 'lost') return { ok: false, reason: 'timeout', message: 'no answer' };
    return { ok: true, status: out.status, headers: new Headers(), text: JSON.stringify(out.body), json: out.body };
  },
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, WorkRecord } from '../../src/storage/interface.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { peerRegistry } from '../../src/services/peer/registry.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { resolveAcross } from '../../src/services/federation/work/dispute.js';
import { runDisputeTimeoutJob } from '../../src/services/disputes/timeout.js';
import { withdrawDispute } from '../../src/services/disputes/moves.js';

const ALICE = `alice@${HOME}`;                 // asked for the work, at home
const BOB = `bob@${PROV}`;                     // did it, on the provider's server
const CAROL = `carol@${HOME}`;                 // the operator at home
const TC = 'tc-1765000000601-abababa1';
let home: Storage; let prov: Storage;
let homeConfig: AimeatConfig; let provConfig: AimeatConfig;

const balances = async () => [(await home.getGHII(ALICE))?.morselBalance, (await prov.getGHII(BOB))?.morselBalance];
const rule = async () => resolveAcross({ storage: home, config: homeConfig }, (await home.getWork(TC))!, (await home.getDisputeByTrackingCode(TC))!, {
  toRequester: 10, burned: 0, ruling: 'requester_wins', reason: 'wrong', actor: CAROL, event: 'operator_ruled',
});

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
  peerRegistry<PeerInfo>(HOME).set(PROV, {
    nodeId: PROV, url: 'https://prov.test', publicKey: pk.publicKey, status: 'active', addedAt: now, lastSeen: now, shareCatalogue: false,
    replicateMemory: false, allowRouting: true, allowMessaging: true, allowBroadcast: false, allowSettlement: true, peerMode: 'federation',
    allowFederatedAuth: false, federationAuthScopes: [],
  } as PeerInfo);
  for (const [s, node, name, side, morselBalance] of [[home, HOME, 'alice', 'requester', 0], [prov, PROV, 'bob', 'provider', 5]] as const) {
    await s.createGHII({ username: name, nodeId: node, ghii: `${name}@${node}`, displayName: name, verificationLevel: 0, ownerName: name, totpEnabled: false, morselBalance, loginCount: 0, createdAt: now, updatedAt: now } as never);
    await s.createWork({
      trackingCode: TC, status: 'disputed', actionId: 'a', providerGaii: `worker#bob@${PROV}`, requesterGaii: ALICE, input: { n: 1 },
      cost: { toll: 10, networkFee: 0, total: 10, inEscrow: 0 }, ttlExpiresAt: now, createdAt: now, updatedAt: now,
      federation: { side, peerNode: side === 'requester' ? PROV : HOME, via: 'peer', steps: [] },
    } as unknown as WorkRecord);
    await s.createDispute({ id: 'dispute-0123456789af1001', trackingCode: TC, status: 'open', openedBy: ALICE, reason: 'wrong', createdAt: now, updatedAt: now });
  }
}, 60_000);
afterAll(() => { for (const s of [home, prov]) void (s as unknown as { close?: () => void }).close?.(); });

describe('a refusal that arrives after a later call was taken', () => {
  it('does not end the wait for the later call, and the requester gets the refund', async () => {
    net.plan.push({
      how: 'slow',
      before: async () => {
        // Later on the clock too, as two calls of a real server are.
        await new Promise(r => setTimeout(r, 10));
        await prov.creditBalance(BOB, 45);
        net.plan.push({ how: 'lost' });
        expect((await rule()).ok).toBe(false);
      },
    });
    expect((await rule()).ok).toBe(false);
    expect(net.answers).toEqual(['409 PROVIDER_BALANCE_SHORT', '200 taken']);
    expect(await balances()).toEqual([0, 40]);
    await withdrawDispute({ storage: home, config: homeConfig, me: ALICE, isParty: i => i === ALICE }, TC);
    await runDisputeTimeoutJob(homeConfig, home);
    expect(await balances()).toEqual([10, 40]);
  });
});

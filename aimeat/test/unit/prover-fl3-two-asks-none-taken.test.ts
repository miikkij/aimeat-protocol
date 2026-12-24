/**
 * @file test/unit/prover-fl3-two-asks-none-taken.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two calls that ask the other server for one refund at the same time, and neither is taken
 *   (security review portion 43, change-prover run 3 on FL). The other server read no ask, so no refund waits
 *   for an answer: the dispute goes on, as it does after one such call. peerFetch is stubbed: it never calls
 *   the other server while the line is closed, and answers a queued move of the dispute after that.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fl3-two-asks-none-taken.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (change-prover run 3, security review portion 43).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const HOME = 'aimeat-unit-none-taken-home';
const PROV = 'aimeat-unit-none-taken-prov';
/** `no-connection`: the step never leaves this server; `paused`: the other server refuses it before it reads it. */
type Line = 'no-connection' | 'paused';
const net = { line: 'no-connection' as Line, meanwhile: null as null | (() => Promise<void>), calls: 0 };

vi.mock('../../src/utils/peer-fetch.js', () => ({
  PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
  peerFetch: async () => {
    net.calls++;
    const run = net.meanwhile;
    net.meanwhile = null;
    await run?.();
    if (net.line === 'no-connection') return { ok: false, reason: 'unreachable', message: 'no connection', notSent: true };
    const json = { error: { code: 'POLICY_DENIED', message: 'The link carries no routed work.' } };
    return { ok: true, status: 403, headers: new Headers(), text: JSON.stringify(json), json };
  },
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, WorkRecord } from '../../src/storage/interface.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { peerRegistry } from '../../src/services/peer/registry.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { resolveAcross } from '../../src/services/federation/work/dispute.js';
import { withdrawDispute } from '../../src/services/disputes/moves.js';

const ALICE = `alice@${HOME}`;                 // asked for the work, at home
const CAROL = `carol@${HOME}`;                 // the operator at home
let home: Storage;
let config: AimeatConfig;
let n = 0;

/** One delivered work item of another server's provider, with its open dispute at home. */
async function item(): Promise<string> {
  n++;
  const tc = `tc-1765000000${String(400 + n)}-eeeeeee${n}`;
  const at = new Date().toISOString();
  await home.createWork({
    trackingCode: tc, status: 'disputed', actionId: 'a', providerGaii: `worker#bob@${PROV}`, requesterGaii: ALICE, input: { n: 1 },
    cost: { toll: 10, networkFee: 0, total: 10, inEscrow: 0 }, ttlExpiresAt: at, createdAt: at, updatedAt: at,
    federation: { side: 'requester', peerNode: PROV, via: 'peer', steps: [] },
  } as unknown as WorkRecord);
  await home.createDispute({ id: `dispute-0123456789ad${String(1000 + n)}`, trackingCode: tc, status: 'open', openedBy: ALICE, reason: 'wrong', createdAt: at, updatedAt: at });
  return tc;
}
const rule = async (tc: string) => resolveAcross({ storage: home, config }, (await home.getWork(tc))!, (await home.getDisputeByTrackingCode(tc))!, {
  toRequester: 10, burned: 0, ruling: 'requester_wins', reason: 'wrong', actor: CAROL, event: 'operator_ruled',
});
const withdraw = (tc: string) => withdrawDispute({ storage: home, config, me: ALICE, isParty: i => i === ALICE }, tc);

beforeAll(async () => {
  home = new SqliteStorage(':memory:') as unknown as Storage;
  const hk = await generateKeyPair(); const pk = await generateKeyPair();
  await home.setNodeKey(hk.publicKey, hk.privateKey);
  config = { ...loadConfig().config, nodeId: HOME, baseUrl: 'https://home.test' } as AimeatConfig;
  const now = new Date().toISOString();
  peerRegistry<PeerInfo>(HOME).set(PROV, {
    nodeId: PROV, url: 'https://prov.test', publicKey: pk.publicKey, status: 'active', addedAt: now, lastSeen: now, shareCatalogue: false,
    replicateMemory: false, allowRouting: true, allowMessaging: true, allowBroadcast: false, allowSettlement: true, peerMode: 'federation',
    allowFederatedAuth: false, federationAuthScopes: [],
  } as PeerInfo);
  await home.createGHII({ username: 'alice', nodeId: HOME, ghii: ALICE, displayName: 'alice', verificationLevel: 0, ownerName: 'alice', totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: now, updatedAt: now } as never);
}, 60_000);
beforeEach(() => { net.meanwhile = null; net.calls = 0; });
afterAll(() => { void (home as unknown as { close?: () => void }).close?.(); });

describe.each(['no-connection', 'paused'] as const)('a refund the other server never read (%s)', (line) => {
  it('use kept: after one call the requester can withdraw', async () => {
    net.line = line;
    const tc = await item();
    expect((await rule(tc)).ok).toBe(false);
    expect(await withdraw(tc)).toMatchObject({ ok: true, data: { status: 'resolved' } });
  });

  it('after two calls at the same time the requester can withdraw too', async () => {
    net.line = line;
    const tc = await item();
    net.meanwhile = async () => { expect((await rule(tc)).ok).toBe(false); };
    expect((await rule(tc)).ok).toBe(false);
    expect(net.calls).toBe(2);
    expect(await withdraw(tc)).toMatchObject({ ok: true, data: { status: 'resolved' } });
  });
});

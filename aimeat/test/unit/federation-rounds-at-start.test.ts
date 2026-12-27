/**
 * @file test/unit/federation-rounds-at-start.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The timed federation rounds of a start (server-bootstrap/federation-rounds.ts). The
 *   network round applies a hub's withdrawals and expiries, so it runs whatever the cross-federation
 *   switch says; the directory book follows the switch as before. The switched-off node asks no anchor
 *   while it is in no network, so it makes no request it did not make before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-rounds-at-start.test.ts
 * @version-history
 *   2026-12-26 — The book stops on a running node when the switch goes off (portion U8, F-1effbe60ec).
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 77, F-9f8e7a3a69).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';

const ran = vi.hoisted(() => ({ calls: [] as string[], memberships: [] as unknown[] }));
const note = (name: string) => async () => { ran.calls.push(name); };
vi.mock('../../src/services/federation/book.js', async (o) => ({ ...(await o<object>()), assembleBook: note('book'), pullBook: note('book') }));
vi.mock('../../src/services/federation/network/member.js', async (o) => ({ ...(await o<object>()), syncMemberships: note('memberships') }));
vi.mock('../../src/services/federation/network/store.js', async (o) => ({ ...(await o<object>()), listMemberships: async () => ran.memberships }));
vi.mock('../../src/services/federation/network/agreement-member.js', async (o) => ({ ...(await o<object>()), syncAgreementLinks: note('agreements') }));
vi.mock('../../src/services/federation/network/agreement-handover.js', async (o) => ({ ...(await o<object>()), followHandovers: note('handovers') }));
vi.mock('../../src/services/federation/anchor/operations.js', async (o) => ({ ...(await o<object>()), syncAnchors: note('anchors') }));
vi.mock('../../src/services/federation-admin/network-distribution.js', async (o) => ({ ...(await o<object>()), syncAllNetworkGroups: note('groups') }));
vi.mock('../../src/services/federation-admin/own-nodes.js', async (o) => ({ ...(await o<object>()), sweepOwnNodes: note('own-nodes') }));
vi.mock('../../src/services/federation/network/agreement-hub.js', async (o) => ({ ...(await o<object>()), tellRefusals: note('refusals') }));
vi.mock('../../src/services/federation/network/handover-ask.js', async (o) => ({ ...(await o<object>()), tellHandovers: note('hub-handovers') }));

const { startFederationRounds, BOOK_INTERVAL_MS, NETWORK_SYNC_MS } = await import('../../src/server-bootstrap/federation-rounds.js');

const NETWORK = ['agreements', 'groups', 'handovers', 'hub-handovers', 'memberships', 'own-nodes', 'refusals'];
let storage: SqliteStorage;

async function firstRound(crossFederationEnabled: boolean): Promise<string[]> {
  const config = { ...loadConfig().config, nodeId: 'rounds-node', crossFederationEnabled } as AimeatConfig;
  startFederationRounds({ storage, config, peers: new Map() });
  await vi.advanceTimersByTimeAsync(21_000);
  return [...ran.calls].sort();
}

beforeEach(() => { ran.calls = []; ran.memberships = []; storage = new SqliteStorage(':memory:'); vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); storage.close(); });

describe('the federation rounds of a start', () => {
  it('run the network round with cross-federation off, and leave the directory book out', async () => {
    expect(await firstRound(false)).toEqual(NETWORK);
    ran.calls = [];
    await vi.advanceTimersByTimeAsync(NETWORK_SYNC_MS);
    expect(ran.calls).toContain('memberships');
  });

  it('read the anchors with it off only when the node is in a network', async () => {
    ran.memberships = [{ network: 'n', hub: 'h' }];
    expect(await firstRound(false)).toEqual(['agreements', 'anchors', ...NETWORK.slice(1)]);
  });

  it('run everything with it on, as before', async () => {
    expect(await firstRound(true)).toEqual(['agreements', 'anchors', 'book', ...NETWORK.slice(1)]);
  });

  it('leave the directory book out from the moment cross-federation is turned off on a running node', async () => {
    const config = { ...loadConfig().config, nodeId: 'rounds-node', crossFederationEnabled: true } as AimeatConfig;
    startFederationRounds({ storage, config, peers: new Map() });
    await vi.advanceTimersByTimeAsync(BOOK_INTERVAL_MS * 3);
    expect(ran.calls.filter((c) => c === 'book').length, 'on: the rounds come one after another').toBeGreaterThan(1);
    config.crossFederationEnabled = false;
    ran.calls = [];
    await vi.advanceTimersByTimeAsync(BOOK_INTERVAL_MS * 3);
    expect(ran.calls).not.toContain('book');
    expect(ran.calls, 'the network round goes on').toContain('memberships');
  });
});

/**
 * @file test/unit/federation-work-budget-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description change-prover run of federation phase 5.4: two requests for work from another server at
 *   the same moment, by one person whose day budget (federation.work.budget) admits one of them.
 *   peerFetch is stubbed: the action's toll on GET, and a signed ack of the request on POST.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-work-budget-race.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-15 — Initial (change-prover run).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const HOME = 'aimeat-unit-br-home';
const PROV = 'aimeat-unit-br-prov';
const prov = { key: null as null | { publicKey: string; privateKey: string } };

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/utils/url-validator.js')>();
  return { ...real, validateOutboundUrl: async () => ({ valid: true }) };
});

vi.mock('../../src/utils/peer-fetch.js', async () => {
  const wire = await import('../../src/services/federation/work/wire.js');
  return {
    PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
    peerFetch: async (_url: string, init: RequestInit = {}) => {
      await new Promise(r => setTimeout(r, 20));
      if (!init.method || init.method === 'GET') {
        const json = { success: true, data: { pricing: { toll_morsels: 10 } } };
        return { ok: true, status: 200, headers: new Headers(), text: JSON.stringify(json), json };
      }
      const body = JSON.parse(String(init.body)) as { step: { text: string } };
      const step = JSON.parse(body.step.text);
      const ack = await wire.ackFor({ getNodeKey: async () => prov.key } as never, PROV, { ...step, from_node: HOME } as never, 'pending');
      const json = { success: true, data: { tracking_code: step.tracking_code, ack } };
      return { ok: true, status: 200, headers: new Headers(), text: JSON.stringify(json), json };
    },
  };
});

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { peerRegistry } from '../../src/services/peer/registry.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { createRemoteWork, WORK_BUDGET_KEY } from '../../src/services/federation/work/requester.js';

const DB = `./test/.fw-budget-race-${process.pid}.db`;
let storage: Storage; let config: AimeatConfig;
const alice = `alice@${HOME}`;

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: DB });
  const hk = await generateKeyPair();
  await storage.setNodeKey(hk.publicKey, hk.privateKey);
  prov.key = await generateKeyPair();
  config = { ...loadConfig().config, nodeId: HOME, baseUrl: 'https://home.test' } as AimeatConfig;
  const now = new Date().toISOString();
  peerRegistry<PeerInfo>(HOME).set(PROV, {
    nodeId: PROV, url: 'https://prov.test', publicKey: prov.key.publicKey, status: 'active', addedAt: now, lastSeen: now,
    shareCatalogue: false, replicateMemory: false, allowRouting: true, allowMessaging: true, allowBroadcast: false,
    allowSettlement: true, peerMode: 'federation', allowFederatedAuth: false, federationAuthScopes: [],
  } as PeerInfo);
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
  await storage.createGHII({
    username: 'alice', nodeId: HOME, ghii: alice, displayName: 'alice', verificationLevel: 0,
    ownerName: 'alice', totpEnabled: false, morselBalance: 100, loginCount: 0, createdAt: now, updatedAt: now,
  } as never);
  // 15 morsels a day: one request of 11 (toll 10 + fee 1) fits, two do not.
  await storage.setMemory({ key: WORK_BUDGET_KEY, ownerGaii: alice, value: { morsels_per_day: 15 }, visibility: 'private', tags: [], version: 1, createdAt: now, updatedAt: now } as never);
}, 60_000);

afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const s of ['', '-wal', '-shm']) if (existsSync(DB + s)) { try { rmSync(DB + s); } catch { /* scratch */ } }
});

describe('a requester whose morsels do not cover it', () => {
  it('reads how to get more, for the routing fee and for the escrow (Core PACE-10), and nothing is held', async () => {
    const now = new Date().toISOString();
    for (const [name, morselBalance] of [['nil', 0], ['one', 1]] as const) {
      await storage.createOwner({ name, displayName: name, publicKey: `pk-${name}`, roles: ['owner'], createdAt: now } as never);
      await storage.createGHII({
        username: name, nodeId: HOME, ghii: `${name}@${HOME}`, displayName: name, verificationLevel: 0,
        ownerName: name, totpEnabled: false, morselBalance, loginCount: 0, createdAt: now, updatedAt: now,
      } as never);
      const out = await createRemoteWork({ storage, config }, `${name}@${HOME}`, PROV, { action_id: 'act', provider_gaii: `doer@${PROV}`, input: { n: 1 } });
      expect(out, name).toMatchObject({ status: 402, code: 'INSUFFICIENT_MORSELS' });
      expect((out as { error: string }).error, name).toContain('POST /v1/wallet/request');
      expect((await storage.getGHII(`${name}@${HOME}`))?.morselBalance, name).toBe(morselBalance);
    }
  });
});

describe('the day budget for work from other servers', () => {
  it('two requests at the same moment do not together pass the person\'s day budget', async () => {
    const body = { action_id: 'act', provider_gaii: `doer@${PROV}`, input: { n: 1 } };
    const [a, b] = await Promise.all([
      createRemoteWork({ storage, config }, alice, PROV, body),
      createRemoteWork({ storage, config }, alice, PROV, body),
    ]);
    const held = [a, b].filter(r => 'work' in r).length;
    const rows = (await storage.listWorkByRequester(alice)).filter(w => w.federation?.side === 'requester' && w.status !== 'cancelled');
    const spent = rows.reduce((n, w) => n + (w.cost.total ?? 0), 0);
    // The gate works one request at a time: a third request after the two is refused.
    const third = await createRemoteWork({ storage, config }, alice, PROV, body);
    expect.soft((third as { code?: string }).code, 'a request after the two').toBe('BUDGET_EXCEEDED');
    expect(spent, `held today against a budget of 15 (requests held: ${held}; a ${JSON.stringify(a).slice(0, 160)}; b ${JSON.stringify(b).slice(0, 160)})`).toBeLessThanOrEqual(15);
  });
});

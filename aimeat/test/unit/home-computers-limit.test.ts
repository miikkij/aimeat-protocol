/**
 * @file test/unit/home-computers-limit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How many home computers an account may have when the operator set nothing: 50. An
 *   account above it keeps its computers and joins no new one, and 0 still means no limit.
 * @usage cd aimeat && pnpm exec vitest run test/unit/home-computers-limit.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review, U9).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { CallerContext } from '../../src/services/caller-context.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { encodeJoinRequest, joinRequestText } from '../../src/services/home-link-record/contract.js';
import { approveHomeComputer, listHomeComputers } from '../../src/services/home-link/ops.js';
import { homeComputers } from '../../src/services/home-link-record/store.js';
import type { Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';

const HUB = 'aimeat-harbour';
const ENV = 'AIMEAT_HOME_COMPUTERS_MAX_PER_ACCOUNT';
const carol = { isPerson: true, via: 'session', kind: 'owner', visitor: false, anonymous: false, owner: 'carol', ownerGhii: `carol@${HUB}` } as unknown as CallerContext;

let held: string | undefined;
let st: Storage;
let peers: Map<string, PeerInfo>;

beforeAll(() => { held = process.env[ENV]; });
afterAll(() => { if (held === undefined) delete process.env[ENV]; else process.env[ENV] = held; });
beforeEach(async () => {
  st = new SqliteStorage(':memory:') as unknown as Storage;
  peers = new Map();
  await st.createOwner({ name: 'carol', displayName: 'carol', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
});

/** The node's own configuration with the setting as given, or not set. */
function configWith(limit?: string): AimeatConfig {
  if (limit === undefined) delete process.env[ENV]; else process.env[ENV] = limit;
  const { homeComputersMaxPerAccount } = loadConfig({ checkSettings: false }).config;
  return { nodeId: HUB, baseUrl: 'https://harbour.example', federationTimeoutMs: 500, homeComputersEnabled: true, homeComputersMaxPerAccount } as unknown as AimeatConfig;
}

async function join(config: AimeatConfig, nodeId: string, keys?: { publicKey: string; privateKey: string }) {
  const k = keys ?? await generateKeyPair();
  const rq = { to: HUB, node_id: nodeId, public_key: k.publicKey, name: 'Laptop', at: new Date().toISOString() };
  return approveHomeComputer({ config, storage: st, peers }, carol, encodeJoinRequest({ ...rq, signature: await sign(k.privateKey, joinRequestText(rq)) }));
}

/** Computers that joined earlier. */
async function hold(count: number): Promise<void> {
  const store = homeComputers(st);
  for (let n = 0; n < count; n++) {
    await store.create(carol.ownerGhii!, `hc_before${n}`, { id: `hc_before${n}`, name: `Computer ${n}`, node_id: `before-${n}`, approved_at: new Date().toISOString() });
  }
}

const listed = async (config: AimeatConfig): Promise<number> => {
  const out = await listHomeComputers({ config, storage: st, peers }, carol);
  return out.ok ? (out.data.computers as unknown[]).length : -1;
};

describe('home computers of one account, with no setting', () => {
  it('stop at 50: the 50th joins and the next one is refused with the number', async () => {
    const config = configWith();
    await hold(49);
    expect(await join(config, 'attic')).toMatchObject({ ok: true, status: 201 });
    expect(await join(config, 'cellar')).toMatchObject({ ok: false, status: 409, code: 'TOO_MANY_HOME_COMPUTERS', message: expect.stringContaining('50 home computers') });
    expect(await listed(config)).toBe(50);
  });

  it('keep what an account above the number has: nothing is removed, and its computer joins again', async () => {
    const keys = await generateKeyPair();
    const none = configWith('0');
    await hold(60);
    expect(await join(none, 'attic', keys)).toMatchObject({ ok: true, status: 201 });
    const config = configWith();
    expect(await listed(config)).toBe(61);
    expect(await join(config, 'attic', keys)).toMatchObject({ ok: true });
    expect(await join(config, 'cellar')).toMatchObject({ ok: false, code: 'TOO_MANY_HOME_COMPUTERS' });
    expect(await listed(config)).toBe(61);
  });
});

describe('the operator\'s setting', () => {
  it('0 is still no limit, and a number of its own is used', async () => {
    await hold(60);
    expect(await join(configWith('0'), 'attic')).toMatchObject({ ok: true, status: 201 });
    expect(await join(configWith('61'), 'cellar')).toMatchObject({ ok: false, code: 'TOO_MANY_HOME_COMPUTERS' });
    expect(await join(configWith('62'), 'cellar')).toMatchObject({ ok: true, status: 201 });
  });
});

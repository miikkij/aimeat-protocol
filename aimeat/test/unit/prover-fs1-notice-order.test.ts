/**
 * @file test/unit/prover-fs1-notice-order.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The job that sends kept account notices again never sends one that a later notice replaced
 *   while the job ran: an account opened again at home stays open on the linked server (security review
 *   portion 46, change-prover run).
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fs1-notice-order.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { it, expect, vi, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { registerAccountNoticePeers, retryAccountNotices } from '../../src/services/federation/member-account/notice.js';
import { deactivateOwner, reactivateOwner } from '../../src/services/owner/lifecycle.js';

const H = 'aimeat-unit-home-fs2';
const SLOW = 'aimeat-unit-a-slow-fs2';
const V = 'aimeat-unit-b-visit-fs2';
const T0 = '2026-01-01T00:00:00.000Z';

afterEach(() => { vi.unstubAllGlobals(); });

it.each(['with an answer', 'without an answer'])('a closing that reaches the linked server after the opening, %s, is followed by the account\'s present state', async how => {
  const storage = new SqliteStorage(':memory:') as unknown as Storage;
  const config = { nodeId: H, federationTimeoutMs: 1000 } as AimeatConfig;
  const key = await generateKeyPair();
  await storage.setNodeKey(key.publicKey, key.privateKey);
  registerAccountNoticePeers({ storage, config, peers: new Map([[V, { nodeId: V, url: `http://${V}.invalid`, publicKey: 'pk', status: 'active', tier: 'member' } as unknown as PeerInfo]]) }, H);
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: T0 } as never);
  await storage.createGHII({ username: 'alice', nodeId: H, ghii: `alice@${H}`, displayName: 'alice', verificationLevel: 0, ownerName: 'alice', totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: T0, updatedAt: T0, externalIdentities: {} } as never);
  const settle = () => new Promise(r => setTimeout(r, 100));

  /** What the linked server took, in the order it arrived. */
  const taken: string[] = [];
  let release: () => void = () => {};
  const held = new Promise<void>(r => { release = r; });
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    const { action } = JSON.parse(init.body) as { action: string };
    if (action === 'deactivated' && !taken.includes('deactivated')) {
      await held;
      taken.push(action);
      if (how === 'without an answer') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    } else taken.push(action);
    return new Response('{}', { status: 200 });
  });

  await deactivateOwner(storage, 'alice', 'op');
  await settle();
  await reactivateOwner(storage, 'alice');
  await settle();
  release();
  await settle();
  expect(taken).toEqual(['reactivated', 'deactivated']);

  const due = async () => {
    const rows = await storage.listMemory('federation-outbox', { prefix: 'notice.', limit: 50 });
    for (const r of rows) await storage.setMemory({ ...r, value: { ...(r.value as object), next_at: new Date(0).toISOString() }, version: r.version + 1 });
    return rows.length;
  };
  expect(await due()).toBe(1);
  await retryAccountNotices(H);
  expect(taken).toEqual(['reactivated', 'deactivated', 'reactivated']);
  expect(await due(), 'the notice ends when the server took it').toBe(0);
});

it('an account opened again while the job waits for another server stays open', async () => {
  const storage = new SqliteStorage(':memory:') as unknown as Storage;
  const config = { nodeId: H, federationTimeoutMs: 1000 } as AimeatConfig;
  const key = await generateKeyPair();
  await storage.setNodeKey(key.publicKey, key.privateKey);
  const peer = (nodeId: string) => [nodeId, { nodeId, url: `http://${nodeId}.invalid`, publicKey: 'pk', status: 'active', tier: 'member' } as unknown as PeerInfo] as const;
  registerAccountNoticePeers({ storage, config, peers: new Map([peer(SLOW), peer(V)]) }, H);
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: T0 } as never);
  await storage.createGHII({ username: 'alice', nodeId: H, ghii: `alice@${H}`, displayName: 'alice', verificationLevel: 0, ownerName: 'alice', totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: T0, updatedAt: T0, externalIdentities: {} } as never);

  /** What the linked server V took, in order. */
  const taken: string[] = [];
  let away = true;
  let onSlow: (() => Promise<void>) | null = null;
  vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
    if (away) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    if (String(url).includes(SLOW)) {
      const f = onSlow;
      onSlow = null;
      if (f) await f();
    } else taken.push((JSON.parse(init.body) as { action: string }).action);
    return new Response('{}', { status: 200 });
  });
  const settle = () => new Promise(r => setTimeout(r, 100));

  // Both servers are away when the operator closes the account: the notices wait.
  await deactivateOwner(storage, 'alice', 'op');
  await settle();
  for (const r of await storage.listMemory('federation-outbox', { prefix: 'notice.', limit: 50 })) {
    await storage.setMemory({ ...r, value: { ...(r.value as object), next_at: new Date(0).toISOString() }, version: r.version + 1 });
  }
  // They are back. While the job waits for the slow one, the operator opens the account again.
  away = false;
  onSlow = async () => { await reactivateOwner(storage, 'alice'); await settle(); };
  await retryAccountNotices(H);
  await settle();

  expect((await storage.getOwner('alice'))?.disabledAt ?? null).toBeNull();
  expect(taken.at(-1), `the other server was told ${taken.join(', ')}`).toBe('reactivated');
});

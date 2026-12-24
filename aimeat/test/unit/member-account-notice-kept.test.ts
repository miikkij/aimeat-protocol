/**
 * @file test/unit/member-account-notice-kept.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An account notice reaches a linked server that was away when the account changed, touches the
 *   account it is about and no newcomer's, and ends when the link is removed (security review portion 46,
 *   F-d2: an erasure spreads). Also: a member account that follows its person to an address closes a former
 *   holder's account of that address (F-d36b06abf1).
 * @usage cd aimeat && pnpm exec vitest run test/unit/member-account-notice-kept.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { registerAccountNoticePeers } from '../../src/services/federation/member-account/notice.js';
import { applyAccountNotice } from '../../src/services/federation/member-account/apply-notice.js';
import { followMemberAccount } from '../../src/services/federation/member-account/account.js';
import { FEDERATION_FORMER_KEY, FEDERATION_PROVIDER, FEDERATION_SINCE_KEY, findMemberAccount } from '../../src/services/federation/member-account/lookup.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { deactivateOwner, reactivateOwner } from '../../src/services/owner/lifecycle.js';

const H = 'aimeat-unit-home-047';
const V = 'aimeat-unit-visit-047';
const T0 = '2026-01-01T00:00:00.000Z';
const T1 = '2026-06-01T00:00:00.000Z';

let storage: Storage;
let config: AimeatConfig;
let peers: Map<string, PeerInfo>;
/** What the other server answers, and the notices it was sent. */
let status = 200;
const got: Array<{ ghii: string; action: string; account_created_at?: string }> = [];

async function account(s: Storage, node: string, name: string, createdAt = T0, extra: { managedBy?: string; ids?: Record<string, string> } = {}): Promise<void> {
  await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt } as never);
  if (extra.managedBy) await s.updateOwner(name, { managedBy: extra.managedBy });
  await s.createGHII({
    username: name, nodeId: node, ghii: `${name}@${node}`, displayName: name, verificationLevel: 0, ownerName: name,
    totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt, updatedAt: createdAt, externalIdentities: extra.ids ?? {},
  } as never);
}

/** The outbox job's part for notices, with every wait over; a version without it has none. */
async function job(): Promise<void> {
  for (const r of await storage.listMemory('federation-outbox', { prefix: 'notice.', limit: 50 })) {
    await storage.setMemory({ ...r, value: { ...(r.value as object), next_at: new Date(0).toISOString() }, version: r.version + 1 });
  }
  const m = await import('../../src/services/federation/member-account/notice.js') as unknown as { retryAccountNotices?: (n: string) => Promise<unknown> };
  await m.retryAccountNotices?.(H);
}
const settle = () => new Promise(r => setTimeout(r, 100));

beforeEach(async () => {
  got.length = 0;
  status = 200;
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { nodeId: H, federationTimeoutMs: 1000 } as AimeatConfig;
  const key = await generateKeyPair();
  await storage.setNodeKey(key.publicKey, key.privateKey);
  peers = new Map([[V, { nodeId: V, url: 'http://visit.invalid', publicKey: 'pk', status: 'active', tier: 'member' } as unknown as PeerInfo]]);
  registerAccountNoticePeers({ storage, config, peers }, H);
  await account(storage, H, 'alice');
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    if (status === 0) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    got.push(JSON.parse(init.body) as never);
    return new Response('{}', { status });
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('a notice to a linked server', () => {
  it('that was away at the erasure arrives when it is back, once', async () => {
    status = 0;
    await eraseOwner(storage, H, 'alice', config);
    await settle();
    expect(got).toEqual([]);
    status = 200;
    await job();
    expect(got).toEqual([{ ghii: `alice@${H}`, action: 'erased' }]);
    await job();
    expect(got).toHaveLength(1);
  });

  it('that was marked down at the erasure is sent when its link is active again', async () => {
    peers.get(V)!.status = 'offline';
    await eraseOwner(storage, H, 'alice', config);
    await settle();
    peers.get(V)!.status = 'active';
    await job();
    expect(got.map(g => g.action)).toContain('erased');
  });

  it('names the account\'s time when somebody else took the name meanwhile', async () => {
    status = 503;
    await eraseOwner(storage, H, 'alice', config);
    await settle();
    await account(storage, H, 'alice', T1);
    got.length = 0;
    status = 200;
    await job();
    expect(got).toEqual([{ ghii: `alice@${H}`, action: 'erased', account_created_at: T0 }]);
  });

  it('ends when the operator removed the link', async () => {
    status = 0;
    await eraseOwner(storage, H, 'alice', config);
    await settle();
    peers.delete(V);
    await job();
    expect(await storage.listMemory('federation-outbox', { prefix: 'notice.', limit: 5 })).toEqual([]);
  });

  it('USE KEPT: a closing and an opening arrive in their order, and the last one stands', async () => {
    await deactivateOwner(storage, 'alice', 'op');
    await settle();
    await reactivateOwner(storage, 'alice');
    await settle();
    expect(got.map(g => g.action)).toEqual(['deactivated', 'reactivated']);
    expect(await storage.listMemory('federation-outbox', { prefix: 'notice.', limit: 5 })).toEqual([]);
    // Away for both: only the state as it is now is told.
    got.length = 0;
    status = 0;
    await deactivateOwner(storage, 'alice', 'op');
    await settle();
    await reactivateOwner(storage, 'alice');
    await settle();
    status = 200;
    await job();
    expect(got.map(g => g.action)).toEqual(['reactivated']);
  });
});

describe('the server that holds the member account', () => {
  const visitConfig = { nodeId: V } as AimeatConfig;
  const HOME_GHII = `alice@${H}`;
  const managedBy = `federation:${H}`;

  it('a late notice about the former holder erases the former holder\'s account and not the newcomer\'s', async () => {
    const visit = new SqliteStorage(':memory:') as unknown as Storage;
    await account(visit, V, 'fx-old', T0, { managedBy, ids: { [FEDERATION_FORMER_KEY]: HOME_GHII, [FEDERATION_SINCE_KEY]: T0 } });
    await account(visit, V, 'fx-new', T1, { managedBy, ids: { [FEDERATION_PROVIDER]: HOME_GHII, [FEDERATION_SINCE_KEY]: T1 } });
    const done = await applyAccountNotice(visit, visitConfig, { ghii: HOME_GHII, action: 'erased', homeNode: H, accountCreatedAt: T0 } as never);
    expect(done.done).toBe('erased');
    expect(await visit.getOwner('fx-old')).toBeNull();
    expect(await visit.getOwner('fx-new')).not.toBeNull();
  });

  it('USE KEPT: a notice without a time erases the account of the address', async () => {
    const visit = new SqliteStorage(':memory:') as unknown as Storage;
    await account(visit, V, 'fx-one', T0, { managedBy, ids: { [FEDERATION_PROVIDER]: HOME_GHII, [FEDERATION_SINCE_KEY]: T0 } });
    expect((await applyAccountNotice(visit, visitConfig, { ghii: HOME_GHII, action: 'erased', homeNode: H })).done).toBe('erased');
    expect(await visit.getOwner('fx-one')).toBeNull();
  });

  it('an account that follows its person to an address closes a former holder\'s account of that address', async () => {
    const visit = new SqliteStorage(':memory:') as unknown as Storage;
    const old = `carol@${H}`;
    await account(visit, V, 'fx-former', T0, { managedBy, ids: { [FEDERATION_PROVIDER]: HOME_GHII, [FEDERATION_SINCE_KEY]: T0 } });
    await account(visit, V, 'fx-carol', T0, { managedBy, ids: { [FEDERATION_PROVIDER]: old } });
    const mine = (await visit.getGHII(`fx-carol@${V}`))!;
    await followMemberAccount(visit, mine, (await visit.getOwner('fx-carol'))!, H, { ghii: HOME_GHII, since: T1 });
    expect((await findMemberAccount(visit, HOME_GHII))?.ownerName).toBe('fx-carol');
    expect((await visit.getGHII(`fx-former@${V}`))?.externalIdentities?.[FEDERATION_PROVIDER]).toBeUndefined();
    expect((await visit.getOwner('fx-former'))?.disabledAt).toBeTruthy();
    expect((await visit.getOwner('fx-carol'))?.disabledAt ?? null).toBeNull();
  });
});

/**
 * @file test/unit/ecosystem-hello-request.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The hello of an ecosystem app, which anyone may send: every field is asked for its type
 *   and size before anything is stored, a name with no account stores nothing, and one sender that
 *   fills an account's waiting list stops itself and not the person's own app. The real route on SQLite.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ecosystem-hello-request.test.ts
 * @version-history
 *   2026-12-25 — Initial (security review portion 54, F-7bb79d155f).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Router } from 'express';
import { optionalAuth } from '../../src/auth/middleware.js';
import { startAdminNode, type AdminNode, type Answer } from './admin-node-harness.js';
import { ecosystemAppsRouter } from '../../src/routes/ecosystem-apps.js';
import { helloMayWait, helloRefusal, MANIFEST_MAX_BYTES, PENDING_CEILING } from '../../src/services/ecosystem/hello-request.js';
import { ecoHelloProofMessageV2 } from '../../src/services/sign-in/device-return-proof.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import type { Scheduler } from '../../src/services/scheduler.js';

let node: AdminNode;
const KEY = 'MCowBQYDK2VwAyEAappkey';

beforeAll(async () => {
  node = await startAdminNode('eco-hello', (config, storage) => [
    Router().use(optionalAuth()), // as server.ts, before every route
    ecosystemAppsRouter(config, storage, { removeJob: () => undefined } as unknown as Scheduler),
  ]);
}, 60_000);
afterAll(async () => { await node.stop(); });

const hello = (over: Record<string, unknown>, token = ''): Promise<Answer> =>
  node.call('POST', '/v1/ecosystem-apps/hello', token, { owner: 'bob', app: 'ledger', public_key: KEY, ...over });
const waiting = (owner: string) => node.storage.countPendingEcoAuthByOwner(owner);

describe('what a hello may store', () => {
  const bad: Array<[string, Record<string, unknown>, string]> = [
    ['a key that is no text', { public_key: { kty: 'OKP' } }, 'public_key'],
    ['a key that is too long', { public_key: 'k'.repeat(1001) }, 'public_key'],
    ['a name that is no text', { display_name: { a: 1 } }, 'display_name'],
    ['a description that is too long', { description: 'd'.repeat(25_001) }, 'description'],
    ['a permission word that is no text', { scopes: [{}] }, 'scopes'],
    ['too many permission words', { scopes: Array.from({ length: 501 }, (_, i) => `w:${i}`) }, 'scopes'],
    ['a data area with no rights', { data_areas: [{ area: 'organisms', pattern: '*' }] }, 'data_areas'],
    ['an account reference that is too long', { bound_ref: 'r'.repeat(2001) }, 'bound_ref'],
  ];
  it('refuses a manifest past the size limit, and takes one of the size a real app sends', () => {
    const withSchema = (chars: number) => ({ public_key: KEY, manifest: { app: 'ledger', capabilities: [{ id: 'x', inputSchema: { t: 'x'.repeat(chars) } }] } });
    expect(helloRefusal(withSchema(MANIFEST_MAX_BYTES))).toContain('manifest');
    expect(helloRefusal(withSchema(60_000))).toBeNull();
  });

  for (const [what, over, field] of bad) {
    it(`refuses ${what} and stores nothing`, async () => {
      const out = await hello(over);
      expect(out.status).toBe(400);
      expect(out.body.error?.code).toBe('INVALID_INPUT');
      expect(out.body.error?.message).toContain(field);
      expect(await waiting('bob')).toBe(0);
    });
  }

  it('answers NO_ACCOUNT for a name nobody holds, and stores nothing', async () => {
    const out = await hello({ owner: 'nobody-here' });
    expect(out.status).toBe(404);
    expect(out.body.error?.code).toBe('NO_ACCOUNT');
    expect(await waiting('nobody-here')).toBe(0);
  });

  it('takes a full hello as before, and the owner reads it', async () => {
    const out = await hello({
      owner: 'opal', display_name: 'Ledger', description: 'Keeps the books', scopes: ['memory:read'], bound_ref: 'acct-1',
      data_areas: [{ area: 'organisms', pattern: '*', rights: ['read'] }],
      manifest: { app: 'ledger', scopes: ['memory:read'], capabilities: [{ id: 'sync' }], setup: { fi: 'a'.repeat(20_000), en: 'b' } },
    });
    expect(out.status).toBe(200);
    expect(out.body.data.validation.ok).toBe(true);
    const row = (await node.storage.listPendingEcoAuthByOwner('opal'))[0]!;
    expect(row).toMatchObject({ app: 'ledger', displayName: 'Ledger', boundRef: 'acct-1', capabilities: [{ id: 'sync' }] });
  });
});

describe('how many hellos may wait', () => {
  it('one sender fills ten places and no more, also at the same time; the account\'s own request and a proven app come in', async () => {
    const keys = await generateKeyPair();
    const first = await hello({ owner: 'alice', app: 'steady', public_key: keys.publicKey });
    await node.call('POST', `/v1/ecosystem-apps/${first.body.data.user_code}/approve`, node.aliceToken, { action: 'approve' });

    const burst = await Promise.all(Array.from({ length: 25 }, (_, i) => hello({ owner: 'alice', app: `flood-${i}` })));
    expect(burst.filter(r => r.status === 200)).toHaveLength(10);
    expect(burst.filter(r => r.status === 429 && r.body.error?.code === 'RATE_LIMITED')).toHaveLength(15);
    expect(await waiting('alice')).toBe(10);

    expect((await hello({ owner: 'alice', app: 'mine' }, node.aliceToken)).status).toBe(200);
    const signed_at = new Date().toISOString();
    const proof = { signed_at, signature: await sign(keys.privateKey, ecoHelloProofMessageV2(node.nodeId, 'alice', 'steady', signed_at)) };
    const back = await hello({ owner: 'alice', app: 'steady', public_key: keys.publicKey, proof });
    expect(back.status).toBe(200);
    const row = (await node.call('GET', '/v1/ecosystem-apps/pending', node.aliceToken)).body.data.requests
      .find((r: { user_code: string }) => r.user_code === back.body.data.user_code);
    expect(row.key_proven).toBe(true);
  });

  it('another sender still gets in when one has filled the list, up to the ceiling', async () => {
    const ask = (sender: string) => helloMayWait(node.storage, { owner: 'alice', sender, windowMs: 60_000 });
    expect(await ask('198.51.100.7')).toBe(true);
    const count = node.storage.countPendingEcoAuthByOwner.bind(node.storage);
    node.storage.countPendingEcoAuthByOwner = async () => PENDING_CEILING;
    try { expect(await ask('198.51.100.8')).toBe(false); } finally { node.storage.countPendingEcoAuthByOwner = count; }
  });
});

describe('the clean-up', () => {
  it('takes every request past its time, whatever its state', async () => {
    const out = await hello({ app: 'old' });
    const code = out.body.data.device_code as string;
    const row = (await node.storage.getEcoAuthByDeviceCode(code))!;
    await node.storage.createEcoAuth({ ...row, deviceCode: 'past', userCode: 'PAST-0001', status: 'expired', expiresAt: new Date(Date.now() - 1000).toISOString() });
    await node.storage.cleanupExpiredEcoAuth();
    expect(await node.storage.getEcoAuthByDeviceCode('past')).toBeNull();
    expect(await node.storage.getEcoAuthByDeviceCode(code)).not.toBeNull();
  });
});

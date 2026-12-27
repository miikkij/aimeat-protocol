/**
 * @file test/unit/webhook-late-delivery.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A webhook delivery that ends after its agent, or the whole account, is gone writes nothing
 *   under the name: no row in the delivery log, no failure count on a later agent of the same name, and no
 *   retry of the earlier agent's event to the later agent's receiver. The delivery log and the retries of an
 *   agent that is still there work as before. A real receiver on a loopback port. On SQLite, and on
 *   PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/webhook-late-delivery.test.ts
 *   PostgreSQL too: node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/webhook-late-delivery.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 73, F-138024cf3e).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, settledOrWaiting, until, now, NODE, type People, type TestStorage } from './erasure-test-kit.js';
import type { AimeatConfig } from '../../src/config.js';
import { createWebhookDispatcher } from '../../src/services/webhook-dispatcher.js';
import { agentWebhookRouter } from '../../src/routes/agent-webhook.js';
import { resumeOutbox, OUTBOX_PREFIX, outboxOwner } from '../../src/services/webhook/outbox.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { WEBHOOK_TEST_EVENT } from '../../src/models/webhook-schemas.js';

requirePostgresWhenAsked('webhook-late-delivery');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { nodeId: NODE, baseUrl: 'https://node.example.test', encryptionKey: null, totpSecretEncryptionKey: null } as unknown as AimeatConfig;
const SECRET = 'receiver-checks-this-secret-0123456789';
const TEXT = 'the first person\'s message';

/** The receiver: what arrived at each path, the status it answers, and a gate it waits at before answering. */
const got: Array<{ path: string; raw: string }> = [];
let status = 200;
let gate: Promise<void> | null = null;
const receiver = http.createServer((req, res) => {
  let raw = '';
  req.on('data', c => { raw += String(c); });
  req.on('end', () => {
    got.push({ path: req.url ?? '', raw });
    const answer = status;
    void (gate ?? Promise.resolve()).then(() => res.writeHead(answer).end('{}'));
  });
});
let url = '';
beforeAll(async () => {
  vi.stubEnv('AIMEAT_ALLOW_PRIVATE_EGRESS', 'true');
  await new Promise<void>(r => receiver.listen(0, '127.0.0.1', () => r()));
  url = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}`;
});
afterAll(async () => { vi.unstubAllEnvs(); receiver.closeAllConnections(); await new Promise(r => receiver.close(r)); });
beforeEach(() => { got.length = 0; status = 200; gate = null; });

/** The receiver answers nothing until the function returned here is called. */
function closeGate(): () => void {
  let open!: () => void;
  gate = new Promise<void>(r => { open = r; });
  onTestFinished(open);
  return open;
}
const webhookOn = (s: TestStorage, gaii: string, path: string) =>
  s.updateAgent(gaii, { webhookUrl: `${url}${path}`, webhookSecret: SECRET, webhookEnabled: true, webhookFailCount: 0 });
const arrived = (path: string, n = 1) => until(async () => got.filter(g => g.path === path).length >= n, `a request at ${path}`);
const erase = (s: TestStorage, p: People) => eraseOwner(s, NODE, p.alice, { nodeId: NODE } as AimeatConfig);
/** Another person takes the free name and makes an agent with the same name. */
async function nextHolder(s: TestStorage, p: People, path?: string): Promise<void> {
  await new Promise(r => setTimeout(r, 5)); // the new agent is made at a later millisecond
  const at = now();
  await s.createOwner({ name: p.alice, displayName: 'Dave', publicKey: 'pk2', roles: ['owner'], createdAt: at });
  await s.createGHII({ ghii: p.aliceGhii, username: p.alice, nodeId: NODE, ownerName: p.alice, displayName: 'Dave', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  await newAgent(s, p, path);
}
async function newAgent(s: TestStorage, p: People, path?: string): Promise<void> {
  const at = now();
  await s.createAgent({ name: 'star', owner: p.alice, gaii: p.star, publicKey: 'pk2', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: ['*'], createdAt: at, lastSeen: at } as never);
  if (path) await webhookOn(s, p.star, path);
}
/** Send one event, and answer when its attempt has written what it writes. */
async function finished(s: TestStorage, work: Promise<unknown>): Promise<void> { await settledOrWaiting(work); await s.getAgent('nobody#x@y'); await new Promise(r => setTimeout(r, 60)); }
/** The test route, asked as the owner in person. */
async function pressTest(s: TestStorage, p: People): Promise<void> {
  const router = agentWebhookRouter(config, s) as unknown as { stack: Array<{ route?: { path: string; stack: Array<{ handle: (req: unknown, res: unknown) => Promise<void> }> } }> };
  const route = router.stack.find(l => l.route?.path === '/v1/agents/:name/webhook/test')!.route!;
  const res = { status: () => res, json: () => res };
  await route.stack.at(-1)!.handle({ params: { name: 'star' }, query: {}, body: {}, auth: { sub: p.alice, owner: p.alice, roles: ['owner'], scopes: [] } }, res);
}

describe.each(names)('%s: a delivery that ends after its agent is gone', name => {
  it.each(['the account is erased', 'only the agent is removed'])('leaves no row in the log when %s', async what => {
    const s = storageOf(name);
    const p = await people(s);
    const path = `/${randomUUID()}`;
    await webhookOn(s, p.star, path);
    const open = closeGate();
    await createWebhookDispatcher({ config, storage: s }).dispatchWebhookEvent(p.star, 'message.inbound', { preview: TEXT });
    await arrived(path);
    if (what === 'the account is erased') { await erase(s, p); await nextHolder(s, p); }
    else { await s.deleteAgent(p.star, (await s.getAgent(p.star))!.createdAt); await new Promise(r => setTimeout(r, 5)); await newAgent(s, p); }
    open();
    await finished(s, Promise.resolve());
    expect(JSON.stringify(await s.listDeliveryLog(p.star))).not.toContain(TEXT);
    expect(await s.listDeliveryLog(p.star)).toEqual([]);
    expect((await s.getAgent(p.star))?.webhookLastSuccess ?? null).toBeNull();
  });

  it('leaves no row when the name is still free', async () => {
    const s = storageOf(name);
    const p = await people(s);
    const path = `/${randomUUID()}`;
    await webhookOn(s, p.star, path);
    const open = closeGate();
    await createWebhookDispatcher({ config, storage: s }).dispatchWebhookEvent(p.star, 'message.inbound', { preview: TEXT });
    await arrived(path);
    await erase(s, p);
    open();
    await finished(s, Promise.resolve());
    expect(await s.listDeliveryLog(p.star)).toEqual([]);
  });

  it('leaves no row when it ends between the erasure\'s deletes and its commit', async () => {
    const s = storageOf(name);
    const p = await people(s);
    const path = `/${randomUUID()}`;
    await webhookOn(s, p.star, path);
    const open = closeGate();
    await createWebhookDispatcher({ config, storage: s }).dispatchWebhookEvent(p.star, 'message.inbound', { preview: TEXT });
    await arrived(path);
    const held = holdFirst(s, 'deleteOwner', 'after');
    onTestFinished(() => { held.release(); held.restore(); });
    const erased = erase(s, p);
    await held.began;
    open();
    await new Promise(r => setTimeout(r, 300)); // the delivery ends, and writes or waits
    held.release();
    await erased;
    await finished(s, Promise.resolve());
    expect(await s.listDeliveryLog(p.star)).toEqual([]);
  });

  it('a test press that ends late leaves no row and no count on the next agent of the name', async () => {
    const s = storageOf(name);
    const p = await people(s);
    const path = `/${randomUUID()}`;
    await webhookOn(s, p.star, path);
    status = 503;
    const open = closeGate();
    const pressed = pressTest(s, p);
    await arrived(path);
    await erase(s, p);
    await nextHolder(s, p, `${path}-next`);
    open();
    await pressed;
    expect(await s.listDeliveryLog(p.star)).toEqual([]);
    expect((await s.getAgent(p.star))?.webhookFailCount ?? 0).toBe(0);
  });

  it('a kept retry is not sent to the next agent of the name', async () => {
    const s = storageOf(name);
    const p = await people(s);
    const path = `/${randomUUID()}`;
    await webhookOn(s, p.star, path);
    status = 503;
    await createWebhookDispatcher({ config, storage: s }).dispatchWebhookEvent(p.star, 'message.inbound', { preview: TEXT });
    await arrived(path);
    const entry = await keptRetry(s, p.star);
    await erase(s, p);
    await nextHolder(s, p, `${path}-next`);
    status = 200;
    await dueNow(s, entry);
    await resumeOutbox(s, NODE);
    await until(async () => await s.getMemory(outboxOwner(NODE), entry) === null, 'the kept retry to end');
    await finished(s, Promise.resolve());
    expect(got.filter(g => g.path === `${path}-next`)).toEqual([]);
    expect(await s.listDeliveryLog(p.star)).toEqual([]);
  });
});

/** The key of the kept retry for `gaii`. */
async function keptRetry(s: TestStorage, gaii: string): Promise<string> {
  let key = '';
  await until(async () => {
    const rows = await s.listMemory(outboxOwner(NODE), { prefix: OUTBOX_PREFIX });
    key = rows.find(r => JSON.stringify(r.value).includes(gaii))?.key ?? '';
    return !!key;
  }, 'the retry to be kept');
  return key;
}
/** The kept retry is due and no process holds it, as after a restart. */
async function dueNow(s: TestStorage, key: string): Promise<void> {
  const rec = (await s.getMemory(outboxOwner(NODE), key))!;
  await s.setMemory({ ...rec, value: { ...(rec.value as object), nextAt: new Date(Date.now() - 1000).toISOString(), claim: null }, version: rec.version + 1 });
}

describe.each(names)('%s: a delivery whose agent is still there', name => {
  it('is logged, and a kept retry reaches the receiver and is logged (use kept)', async () => {
    const s = storageOf(name);
    const p = await people(s);
    const path = `/${randomUUID()}`;
    await webhookOn(s, p.star, path);
    const dispatcher = createWebhookDispatcher({ config, storage: s });
    await dispatcher.dispatchWebhookEvent(p.star, 'message.inbound', { preview: 'one' });
    await until(async () => (await s.listDeliveryLog(p.star)).length === 1, 'the first row');
    expect((await s.listDeliveryLog(p.star))[0]).toMatchObject({ status: 'success', attemptCount: 1, payload: { preview: 'one' } });

    status = 503;
    await dispatcher.dispatchWebhookEvent(p.star, 'message.inbound', { preview: 'two' });
    const entry = await keptRetry(s, p.star);
    status = 200;
    await dueNow(s, entry);
    await resumeOutbox(s, NODE);
    await until(async () => (await s.listDeliveryLog(p.star)).length === 2, 'the row of the retry');
    expect((await s.listDeliveryLog(p.star))[0]).toMatchObject({ status: 'success', attemptCount: 2, payload: { preview: 'two' } });
    expect(got.filter(g => g.path === path)).toHaveLength(3);
  });

  it('a test press is logged and counted (use kept)', async () => {
    const s = storageOf(name);
    const p = await people(s);
    await webhookOn(s, p.star, `/${randomUUID()}`);
    status = 503;
    await pressTest(s, p);
    expect((await s.listDeliveryLog(p.star)).map(r => [r.event, r.status])).toEqual([[WEBHOOK_TEST_EVENT, 'failed']]);
    expect((await s.getAgent(p.star))?.webhookFailCount).toBe(1);
    status = 200;
    await pressTest(s, p);
    expect((await s.getAgent(p.star))?.webhookFailCount).toBe(0);
  });
});

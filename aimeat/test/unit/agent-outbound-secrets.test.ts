/**
 * @file test/unit/agent-outbound-secrets.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The secrets the node sends to an agent's own receivers are stored sealed with the node's
 *   data key and arrive as they were set: the webhook's signing secret, and the token and the credentials
 *   of an Agent v2 delivery target, also one registered over A2A. A real receiver on a loopback port
 *   checks the signature, the Authorization header and the token. A row stored in clear before still
 *   works and is sealed after the start, a node with no data key keeps storing in clear, a value sealed
 *   with a key the node has lost is not sent, and a change of the data key reaches all three. On SQLite,
 *   and on PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/agent-outbound-secrets.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 61b, F-7edfe092d0).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, now, until, NODE, type TestStorage } from './erasure-test-kit.js';
import type { AimeatConfig } from '../../src/config.js';
import type { AgentV2MessageRecord } from '../../src/storage/interface.js';
import type { AgentV2TaskRecord } from '../../src/storage/interface.js';
import { agentWebhookRouter } from '../../src/routes/agent-webhook.js';
import { createWebhookDispatcher } from '../../src/services/webhook-dispatcher.js';
import { setPushTarget, listPushTargets } from '../../src/services/agent/v2-messaging-ops.js';
import { deliverToPushTargets } from '../../src/services/agent-messages/v2-messaging.js';
import { AimeatA2ARequestHandler } from '../../src/services/a2a/handler.js';
import { REENCRYPT_SOURCES } from '../../src/services/key-reencrypt/internal/sources.js';
import { getEncryptionKey } from '../../src/services/encryption.js';

requirePostgresWhenAsked('agent-outbound-secrets');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const hex = (): string => randomBytes(32).toString('hex');
const A = hex(), B = hex();
const base = { nodeId: NODE, baseUrl: 'https://node.example.test', port: 41990, nodeProcesses: 'single' };
const withKey = (encryptionKey: string | null, more: Record<string, unknown> = {}) =>
  ({ ...base, encryptionKey, totpSecretEncryptionKey: null, ...more }) as unknown as AimeatConfig;
const keyed = withKey(A);
const noKey = withKey(null);

const SECRET = 'receiver-checks-this-secret-0123456789';
const TOKEN = 'echo-this-token-back-0123';
const CREDENTIALS = 'the-receivers-own-bearer-0123';

interface Got { path: string; headers: http.IncomingHttpHeaders; raw: string }
const got: Got[] = [];
const receiver = http.createServer((req, res) => {
  let raw = '';
  req.on('data', c => { raw += String(c); });
  req.on('end', () => { got.push({ path: req.url ?? '', headers: req.headers, raw }); res.writeHead(200).end('{}'); });
});
let url = '';
beforeAll(async () => {
  vi.stubEnv('AIMEAT_ALLOW_PRIVATE_EGRESS', 'true');
  await new Promise<void>(r => receiver.listen(0, '127.0.0.1', () => r()));
  url = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}`;
});
afterAll(async () => { vi.unstubAllEnvs(); await new Promise(r => receiver.close(r)); });
beforeEach(() => { got.length = 0; });

const signatureOf = (secret: string, raw: string) => `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
/** What arrived at `path`, once the first request is in. */
async function arrived(path: string): Promise<Got> {
  await until(async () => got.some(g => g.path === path), `a request at ${path}`);
  return got.find(g => g.path === path)!;
}

/** The answer of one webhook route, asked as the owner in person. */
async function route(s: TestStorage, config: AimeatConfig, owner: string, method: 'put' | 'get' | 'post', suffix: string, body: unknown = {}) {
  const router = agentWebhookRouter(config, s) as unknown as {
    stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: (req: unknown, res: unknown) => Promise<void> }> } }>;
  };
  const found = router.stack.find(l => l.route?.path === `/v1/agents/:name/webhook${suffix}` && l.route.methods[method])!.route!;
  let status = 200;
  let answer: { data?: Record<string, unknown> } = {};
  const res = { status: (n: number) => { status = n; return res; }, json: (b: typeof answer) => { answer = b; return res; } };
  await found.stack.at(-1)!.handle({ params: { name: 'star' }, query: {}, body, auth: { sub: owner, owner, roles: ['owner'], scopes: [] } }, res);
  return { status, data: answer.data ?? {} };
}
const turnFor = (owner: string, to: string, taskId: string | null = null): AgentV2MessageRecord => ({
  messageId: randomUUID(), role: 'user', parts: [{ kind: 'text', text: 'hello' }], contextId: 'c', taskId, from: `${owner}@${NODE}`, to, owner,
  createdAt: now(), metadata: null,
}) as AgentV2MessageRecord;
const inPerson = (owner: string) => ({ sub: owner, owner, roles: ['owner'], scopes: [] });
/** A delivery target of the agent with both secrets, as the owner registers it. */
async function target(s: TestStorage, config: AimeatConfig, p: { alice: string; star: string }, path: string): Promise<string> {
  const out = await setPushTarget(s, config, inPerson(p.alice), {
    url: `${url}${path}`, principal: p.star, token: TOKEN, authentication: { schemes: ['Bearer'], credentials: CREDENTIALS },
  });
  if (!out.ok) throw new Error(`${out.code}: ${out.message}`);
  expect(out.value.config).toMatchObject({ token: TOKEN, authentication: { schemes: ['Bearer'] } });
  expect(JSON.stringify(out.value.config)).not.toContain(CREDENTIALS);
  return out.value.config.id;
}
/** A webhook and a delivery target stored in clear, as every row was before 2026-12-25. */
async function clearRows(s: TestStorage, p: { alice: string; star: string }, path: string): Promise<string> {
  await s.updateAgent(p.star, { webhookUrl: `${url}${path}-hook`, webhookSecret: SECRET, webhookEnabled: true, webhookFailCount: 0 });
  const id = randomUUID();
  await s.upsertAgentV2PushConfig({
    id, principal: p.star, taskId: null, owner: p.alice, url: `${url}${path}-push`, token: TOKEN, authSchemes: ['Bearer'], authCredentials: CREDENTIALS,
    createdAt: now(), updatedAt: now(), lastSuccessAt: null, lastFailureAt: null, failCount: 0, disabledAt: null,
  });
  return id;
}
/** Both kinds of delivery arrive with the secrets that were set. */
async function bothArrive(s: TestStorage, config: AimeatConfig, p: { alice: string; star: string }, path: string): Promise<void> {
  got.length = 0;
  await createWebhookDispatcher({ config, storage: s }).dispatchWebhookEvent(p.star, 'task.updated', { task_id: 't1' });
  const hook = await arrived(`${path}-hook`);
  expect(hook.headers['x-aimeat-signature']).toBe(signatureOf(SECRET, hook.raw));
  await deliverToPushTargets(s, turnFor(p.alice, p.star), config);
  const push = await arrived(`${path}-push`);
  expect(push.headers.authorization).toBe(`Bearer ${CREDENTIALS}`);
  expect(JSON.parse(push.raw).token).toBe(TOKEN);
}
const SEALED = /^v2:[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/;
/** The three stored values, as a reader of the database sees them. */
async function stored(s: TestStorage, p: { alice: string; star: string }, id: string) {
  const row = (await s.getAgentV2PushConfig(p.alice, id))!;
  return { webhookSecret: (await s.getAgent(p.star))!.webhookSecret, token: row.token, credentials: row.authCredentials };
}

describe.each(names)('%s: the secrets of an agent\'s own receivers', which => {
  it('the webhook secret is stored sealed, answered once, and signs the test and the events', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const put = await route(s, keyed, p.alice, 'put', '', { url: `${url}/w1`, secret: SECRET });
    expect(put).toMatchObject({ status: 200, data: { secret: SECRET, enabled: true } });
    expect(JSON.stringify((await route(s, keyed, p.alice, 'get', '')).data)).not.toContain(SECRET);

    expect((await route(s, keyed, p.alice, 'post', '/test')).data).toMatchObject({ delivered: true, http_status: 200 });
    const tested = await arrived('/w1');
    expect(tested.headers['x-aimeat-signature']).toBe(signatureOf(SECRET, tested.raw));
    got.length = 0;
    await createWebhookDispatcher({ config: keyed, storage: s }).dispatchWebhookEvent(p.star, 'task.updated', { task_id: 't1' });
    const event = await arrived('/w1');
    expect(event.headers['x-aimeat-signature']).toBe(signatureOf(SECRET, event.raw));

    expect((await s.getAgent(p.star))!.webhookSecret).toMatch(SEALED);
  });

  it('a delivery target\'s token and credentials are stored sealed and arrive as they were set', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const id = await target(s, keyed, p, '/p1');
    await deliverToPushTargets(s, turnFor(p.alice, p.star), keyed);
    const push = await arrived('/p1');
    expect(push.headers.authorization).toBe(`Bearer ${CREDENTIALS}`);
    expect(JSON.parse(push.raw).token).toBe(TOKEN);
    const listed = await listPushTargets(s, keyed, inPerson(p.alice), p.star);
    expect(listed.ok && listed.value.map(c => c.token)).toEqual([TOKEN]);

    const row = (await s.getAgentV2PushConfig(p.alice, id))!;
    expect(row.token).toMatch(SEALED);
    expect(row.authCredentials).toMatch(SEALED);
  });

  it('a target registered over A2A for one task is stored sealed, and its task\'s turn arrives', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const taskId = randomUUID();
    await s.createAgentV2Task({
      taskId, contextId: 'c', owner: p.alice, assignedTo: p.star, createdBy: p.aliceGhii, status: 'working', statusMessage: 'x', input: null, result: null,
      error: null, createdAt: now(), lastUpdatedAt: now(), startedAt: null, completedAt: null, ttlMs: null, pollIntervalMs: null, metadata: null,
    } as unknown as AgentV2TaskRecord);
    const a2a = new AimeatA2ARequestHandler(s, keyed, (await s.getAgent(p.star))!, inPerson(p.alice) as never, {} as never, async () => true);
    const set = await a2a.createTaskPushNotificationConfig({
      tenant: '', id: '', taskId, url: `${url}/a1`, token: TOKEN, authentication: { scheme: 'Bearer', credentials: CREDENTIALS },
    }, {} as never);
    expect(set).toMatchObject({ taskId, token: TOKEN, authentication: { scheme: 'Bearer', credentials: '' } });
    expect(await a2a.getTaskPushNotificationConfig({ tenant: '', taskId, id: set.id } as never, {} as never)).toMatchObject({ token: TOKEN });
    expect((await a2a.listTaskPushNotificationConfigs({ tenant: '', taskId } as never, {} as never)).configs).toMatchObject([{ token: TOKEN }]);

    // The A2A target belongs to the caller, so the turn is for the owner.
    await deliverToPushTargets(s, turnFor(p.alice, p.aliceGhii, taskId), keyed);
    const push = await arrived('/a1');
    expect(push.headers.authorization).toBe(`Bearer ${CREDENTIALS}`);
    expect(JSON.parse(push.raw).token).toBe(TOKEN);
    const row = (await s.getAgentV2PushConfig(p.alice, set.id))!;
    expect(row).toMatchObject({ taskId });
    expect(row.token).toMatch(SEALED);
    expect(row.authCredentials).toMatch(SEALED);
  });

  it('rows stored in clear work before the start step and after it, and the step seals them once', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const id = await clearRows(s, p, '/c1');
    await bothArrive(s, keyed, p, '/c1');
    const { sealStoredAgentSecrets } = await import('../../src/services/agent-messages/outbound-secrets.js');
    expect(await sealStoredAgentSecrets(s, keyed)).toBeGreaterThanOrEqual(3);
    const after = await stored(s, p, id);
    for (const v of Object.values(after)) expect(v).toMatch(SEALED);
    await bothArrive(s, keyed, p, '/c1');
    expect(await sealStoredAgentSecrets(s, keyed)).toBe(0);
    expect(await stored(s, p, id)).toEqual(after);
  });

  it('a node with no data key stores and sends as before, and the start step changes nothing', async () => {
    const s = storageOf(which);
    const p = await people(s);
    await route(s, noKey, p.alice, 'put', '', { url: `${url}/n1-hook`, secret: SECRET });
    const id = await target(s, noKey, p, '/n1-push');
    await bothArrive(s, noKey, p, '/n1');
    const { sealStoredAgentSecrets } = await import('../../src/services/agent-messages/outbound-secrets.js');
    expect(await sealStoredAgentSecrets(s, noKey)).toBe(0);
    expect(await stored(s, p, id)).toEqual({ webhookSecret: SECRET, token: TOKEN, credentials: CREDENTIALS });
  });

  it('a value sealed with a key the node has lost is not sent, and the delivery log says why', async () => {
    const s = storageOf(which);
    const p = await people(s);
    await route(s, keyed, p.alice, 'put', '', { url: `${url}/l1`, secret: SECRET });
    const id = await target(s, keyed, p, '/l1');
    const lost = withKey(B);
    await createWebhookDispatcher({ config: lost, storage: s }).dispatchWebhookEvent(p.star, 'task.updated', { task_id: 't1' });
    await until(async () => (await s.listDeliveryLog(p.star, 5)).length > 0, 'the delivery log');
    expect((await s.listDeliveryLog(p.star, 5))[0]).toMatchObject({ status: 'failed', errorMessage: expect.stringMatching(/set the webhook again/i) });
    expect((await route(s, lost, p.alice, 'post', '/test')).data).toMatchObject({ delivered: false, error: expect.stringMatching(/set the webhook again/i) });
    await deliverToPushTargets(s, turnFor(p.alice, p.star), lost);
    expect(got).toEqual([]);
    // Nothing is counted against the receiver, so the right key back makes both work again.
    expect((await s.getAgent(p.star))!.webhookFailCount).toBe(0);
    expect((await s.getAgentV2PushConfig(p.alice, id))!.failCount).toBe(0);
  });

  it('a change of the data key reaches all three, and they still open and arrive', async () => {
    const s = storageOf(which);
    const p = await people(s);
    // Keys of its own: this process remembers the ring of two keys for every later use of either.
    const first = hex(), second = hex();
    await route(s, withKey(first), p.alice, 'put', '', { url: `${url}/k1-hook`, secret: SECRET });
    const id = await target(s, withKey(first), p, '/k1-push');
    const both = withKey(first, { encryptionKey1: second, encryptionKeyCurrent: 1 });
    const key = getEncryptionKey(both)!;
    for (const source of REENCRYPT_SOURCES.filter(x => x.column.startsWith('agent'))) {
      for (const row of await s.listSealedColumn(source.column, { limit: 1000 })) {
        const plan = source.planRow!(row, { storage: s, config: both, key });
        if (plan.next !== undefined) expect(await s.swapSealedColumn(source.column, row.id, row.value, plan.next)).toBe(true);
      }
    }
    for (const v of Object.values(await stored(s, p, id))) expect(v).toMatch(/^v3:1:/);
    await bothArrive(s, both, p, '/k1');
  });
});

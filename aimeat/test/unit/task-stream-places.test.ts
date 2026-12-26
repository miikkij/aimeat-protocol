/**
 * @file test/unit/task-stream-places.test.ts
 * @description The streams that watch a task (routes/agui.ts, routes/a2a.ts), over real HTTP and real
 *   storage: one account holds TASK_STREAMS_PER_ACCOUNT of them at a time over both protocols, a refused
 *   one creates no work, a place comes back when its client leaves, and another account is not counted.
 *   And an A2A delivery target is stored once, with the task it is for.
 * @usage cd aimeat && AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/task-stream-places.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — security review portion 62 (F-9be137c296, its A2A twin, and the A2A delivery target).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

// Who calls is the `x-as` header here: the sign-in itself is not what this file proves.
vi.mock('../../src/auth/middleware.js', async (real) => ({
  ...await real<Record<string, unknown>>(),
  requireAuth: () => (req: { headers: Record<string, string>; auth?: unknown }, _res: unknown, next: () => void) => {
    const name = req.headers['x-as'] ?? 'alice';
    req.auth = { sub: name, owner: name, roles: ['owner'], scopes: [], iat: 1, iatMs: 1000 };
    next();
  },
  requireScope: () => (_q: unknown, _s: unknown, next: () => void) => next(),
}));
vi.mock('../../src/auth/rest-scope-gate.js', async (real) => ({ ...await real<Record<string, unknown>>(), requireRestScope: () => (_q: unknown, _s: unknown, next: () => void) => next() }));
vi.mock('../../src/auth/stream-credential.js', async (real) => ({ ...await real<Record<string, unknown>>(), credentialHoldsFor: async () => async () => true }));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { aguiRouter } from '../../src/routes/agui.js';
import { a2aRouter } from '../../src/routes/a2a.js';
import { createTask } from '../../src/services/agent/v2-tasks-ops.js';
import { deletePushTarget } from '../../src/services/agent/v2-messaging-ops.js';
import { TASK_STREAMS_PER_ACCOUNT } from '../../src/services/live/task-streams.js';
import { standingAccount } from '../helpers/standing-account.js';

const NODE = 'node-test';
const config = { nodeId: NODE, baseUrl: 'http://localhost' } as unknown as AimeatConfig;
let storage: Storage;
let live: Storage;
let server: Server;
let base = '';
const taskOf: Record<string, string> = {};
const person = (name: string) => ({ sub: name, owner: name, roles: ['owner'], scopes: [] as string[] });
/** Every open stream; its body is held, because a collected body closes its connection. */
const opened: Array<{ c: AbortController; body?: Response }> = [];

/** Open one stream and answer once its headers are in. */
async function open(path: string, init: RequestInit = {}): Promise<{ status: number; body: Response; leave: () => void }> {
  const c = new AbortController();
  const one: { c: AbortController; body?: Response } = { c };
  opened.push(one);
  const body = one.body = await fetch(`${base}${path}`, { ...init, signal: c.signal });
  return { status: body.status, body, leave: () => c.abort() };
}
const watch = (who: string) => open(`/v1/agui/${who}/bot/${taskOf[who]}`, { headers: { 'x-as': who, authorization: 'Bearer x' } });
const rpc = (who: string, method: string, params: unknown) => open(`/v1/a2a/${who}/bot`, {
  method: 'POST', headers: { 'x-as': who, authorization: 'Bearer x', 'content-type': 'application/json', 'a2a-version': '1.0' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
});
/** The first bytes of an answer, a stream or not. */
const firstBytes = async (r: Response) => new TextDecoder().decode((await r.body!.getReader().read()).value);
const leaveAll = () => { for (const { c } of opened.splice(0)) c.abort(); };

beforeAll(async () => {
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  live = storage;
  for (const name of ['alice', 'bob']) {
    await standingAccount(storage, name);
    await storage.createAgent({ name: 'bot', owner: name, gaii: `bot#${name}@${NODE}`, publicKey: `pk-${name}`, trustScore: 0, morselBalance: 0, capabilities: [], defaultScopes: [], createdAt: '2026-10-01T00:00:00.000Z', lastSeen: '2026-10-01T00:00:00.000Z' } as never);
    const made = await createTask(storage, config, person(name), { assignedTo: `bot#${name}@${NODE}`, input: [{ kind: 'text', text: 'work' }] });
    if (!made.ok) throw new Error(made.message);
    taskOf[name] = made.value.taskId;
  }
  const app = express();
  app.use(express.json());
  const through = new Proxy(storage, { get: (_t, p) => { const f = (live as never as Record<string | symbol, unknown>)[p]; return typeof f === 'function' ? f.bind(live) : f; } }) as Storage;
  app.use(aguiRouter(config, through));
  app.use(a2aRouter(config, through));
  server = app.listen(0);
  await new Promise<void>(r => server.once('listening', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  leaveAll();
  server.closeAllConnections();
  await new Promise<void>(r => server.close(() => r()));
  setThisNodeId(null);
});

describe('the task streams of one account', () => {
  it('are held to the bound over AG-UI and A2A together; a refused run makes no task; a place comes back', async () => {
    const statuses: number[] = [];
    const first = await watch('alice');
    statuses.push(first.status);
    const overA2A = await rpc('alice', 'SubscribeToTask', { id: taskOf.alice });
    expect(await firstBytes(overA2A.body)).toContain(taskOf.alice);
    while (statuses.length < TASK_STREAMS_PER_ACCOUNT - 1) statuses.push((await watch('alice')).status);
    expect(new Set(statuses)).toEqual(new Set([200]));

    const past = await watch('alice');
    expect(past.status).toBe(503);
    expect(await past.body.json()).toMatchObject({ error: { code: 'TOO_MANY_STREAMS', message: expect.stringContaining('200') } });
    const tasksBefore = (await storage.listAgentV2Tasks('alice', { limit: 100 } as never)).length;
    const run = await open('/v1/agui/alice/bot', { method: 'POST', headers: { 'x-as': 'alice', authorization: 'Bearer x', 'content-type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'more' }] }) });
    expect(run.status).toBe(503);
    const send = await rpc('alice', 'SendStreamingMessage', { message: { messageId: 'm1', role: 'ROLE_USER', parts: [{ text: 'more' }] } });
    expect(await firstBytes(send.body)).toContain('Nothing was created or changed');
    expect((await storage.listAgentV2Tasks('alice', { limit: 100 } as never)).length).toBe(tasksBefore);

    const other = await watch('bob');
    expect(other.status).toBe(200);
    other.leave();

    // Both kinds give their place back when the client leaves, long before the task settles.
    for (const one of [first, overA2A]) {
      one.leave();
      await vi.waitFor(async () => { const again = await watch('alice'); expect(again.status).toBe(200); }, { timeout: 10_000, interval: 100 });
      expect((await watch('alice')).status).toBe(503);
    }
    leaveAll();
  }, 60_000);

  it('USE KEPT: a settled task is told and its place given back, more times than the bound', async () => {
    await vi.waitFor(async () => { const w = await watch('alice'); expect(w.status).toBe(200); w.leave(); }, { timeout: 10_000, interval: 100 });
    const made = await createTask(storage, config, person('bob'), { assignedTo: `bot#bob@${NODE}`, input: [{ kind: 'text', text: 'short' }] });
    if (!made.ok) throw new Error(made.message);
    const row = (await storage.getAgentV2Task('bob', made.value.taskId))!;
    live = new Proxy(storage, { get: (t, p) => p === 'getAgentV2Task'
      ? async (o: string, id: string) => (id === row.taskId ? { ...row, status: 'completed' } : t.getAgentV2Task(o, id))
      : typeof (t as never as Record<string | symbol, unknown>)[p] === 'function' ? ((t as never as Record<string | symbol, () => unknown>)[p]!).bind(t) : (t as never as Record<string | symbol, unknown>)[p] }) as Storage;
    for (let i = 0; i < TASK_STREAMS_PER_ACCOUNT + 20; i++) {
      const w = await open(`/v1/agui/bob/bot/${row.taskId}`, { headers: { 'x-as': 'bob', authorization: 'Bearer x' } });
      expect(w.status).toBe(200);
      expect(await w.body.text()).toContain('RUN_FINISHED');
    }
    live = storage;
  }, 60_000);
});

describe('an A2A delivery target', () => {
  const register = (id?: string) => rpc('bob', 'CreateTaskPushNotificationConfig', { taskId: taskOf.bob, url: 'https://93.184.216.34/hook', token: 't', ...(id ? { id } : {}) });

  it('is stored once, with its task, so no other task is told of in between', async () => {
    const stored: Array<string | null | undefined> = [];
    live = new Proxy(storage, { get: (t, p) => {
      const f = (t as never as Record<string | symbol, unknown>)[p];
      if (p === 'upsertAgentV2PushConfig') return async (c: { taskId?: string | null }) => { stored.push(c.taskId); return t.upsertAgentV2PushConfig(c as never); };
      return typeof f === 'function' ? f.bind(t) : f;
    } }) as Storage;
    const answer = await (await register()).body.json() as { result: { id: string; taskId: string } };
    live = storage;
    expect(answer.result.taskId).toBe(taskOf.bob);
    expect(stored).toEqual([taskOf.bob]);
    expect(await storage.getAgentV2PushConfig('bob', answer.result.id)).toMatchObject({ taskId: taskOf.bob, failCount: 0 });
  });

  it('deleted while it is registered does not come back', async () => {
    live = new Proxy(storage, { get: (t, p) => {
      const f = (t as never as Record<string | symbol, unknown>)[p];
      // The delete arrives right after the target was first stored.
      if (p === 'upsertAgentV2PushConfig') return async (c: { id: string }) => { await t.upsertAgentV2PushConfig(c as never); if (!gone) { gone = c.id; } };
      if (p === 'getAgentV2PushConfig') return async (o: string, id: string) => { const r = await t.getAgentV2PushConfig(o, id); if (gone === id && !deleted) { deleted = true; await deletePushTarget(t, config, person('bob'), id); } return r; };
      return typeof f === 'function' ? f.bind(t) : f;
    } }) as Storage;
    let gone = '';
    let deleted = false;
    await register();
    live = storage;
    expect(deleted).toBe(true);
    expect(await storage.getAgentV2PushConfig('bob', gone)).toBeNull();
  });
});

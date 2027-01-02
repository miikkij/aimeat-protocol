/**
 * @file test/unit/idempotency-two-process.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An Idempotency-Key holds across the processes of a node and a restart: a repeat that
 *   reaches another process is answered the first answer, and the work runs once. Also what is not
 *   shared: a one-time secret, an answer too long to keep, another caller's key, a caller without an
 *   account, and a key given back after a 401.
 *
 *   "A process" is a fresh copy of the module graph with its own storage instance on one database, as in
 *   ephemeral-claims-two-process.test.ts. The last group runs one process over HTTP or a storage of its own:
 *   a caller that leaves while the key is reserved, a used key whose answer cannot be read, and the day's
 *   room of one account.
 * Until 2027-01-02 every case here that names B ran the work again.
 * @usage
 *   cd aimeat && pnpm exec vitest run test/unit/idempotency-two-process.test.ts
 *   cd aimeat && node --env-file=.env.test.postgres-kysely --import tsx scripts/test-unit-postgres.ts test/unit/idempotency-two-process.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { connect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig } from '../../src/config.js';

requirePostgresWhenAsked('idempotency-two-process');

type TestStorage = Storage & { close(): void | Promise<void> };
type Middleware = (req: Request, res: Response, next: NextFunction) => void;
const NODE = `idem-two-${randomUUID().slice(0, 8)}`;

/** One process: its own module graph, so its own memory, over its own storage instance. */
async function processOver(storage: Storage | null): Promise<Middleware> {
  vi.resetModules();
  (await import('../../src/auth/node-auth.js')).registerSessionAuth(storage, { ...loadConfig().config, nodeId: NODE });
  return (await import('../../src/middleware/idempotency.js')).idempotency(NODE);
}

interface Answer { ran: boolean; status: number; body: any; json(status: number, body: unknown): void }

/** Send one request; resolves when the work starts or when the middleware answered. */
function send(mw: Middleware, key: string, sub: string | null = 'alice', path = '/v1/memory', owner = sub): Promise<Answer> {
  return new Promise((resolve) => {
    const res = Object.assign(new EventEmitter(), {
      statusCode: 200, body: undefined as unknown,
      status(n: number) { this.statusCode = n; return this; },
      json(body: unknown) { this.body = body; resolve(answer(false)); return this; },
    });
    const answer = (ran: boolean): Answer => ({
      ran, get status() { return res.statusCode; }, get body() { return res.body; },
      json(status, body) { (res as unknown as Response).status(status).json(body); res.emit('finish'); res.emit('close'); },
    });
    const req = {
      method: 'POST', path, originalUrl: path, ip: '203.0.113.9', socket: {}, headers: { 'idempotency-key': key },
      ...(sub ? { auth: { sub, owner, roles: ['owner'], scopes: [] } } : {}),
    } as unknown as Request;
    mw(req, res as unknown as Response, () => resolve(answer(true)));
  });
}

/** Repeat on \`mw\` until the answer another process is writing has arrived, or two seconds passed. */
async function repeat(mw: Middleware, key: string, ...rest: [string?, string?]): Promise<Answer> {
  for (let n = 0; ; n++) {
    const r = await send(mw, key, ...rest);
    if (r.ran || n > 100 || r.body?.error?.code !== 'IDEMPOTENCY_IN_PROGRESS') return r;
    await new Promise(done => setTimeout(done, 20));
  }
}

interface Db { name: string; a: TestStorage; b: TestStorage; dispose(): Promise<void> }
const dbs: Db[] = [];
beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aimeat-idem-two-'));
  const open = () => createStorage({ provider: 'sqlite', sqlitePath: join(dir, 'node.db') }) as Promise<TestStorage>;
  const a = await open(), b = await open();
  dbs.push({ name: 'sqlite', a, b, async dispose() { await a.close(); await b.close(); rmSync(dir, { recursive: true, force: true }); } });
  if (process.env.DATABASE_URL) {
    const pg = () => createStorage({ provider: 'postgres-kysely', dbUrl: process.env.DATABASE_URL }) as Promise<TestStorage>;
    const pa = await pg(), pb = await pg();
    dbs.push({ name: 'postgres-kysely', a: pa, b: pb, async dispose() { await pa.close(); await pb.close(); } });
  }
}, 120_000);
afterAll(async () => { for (const d of dbs) await d.dispose(); });

describe.each(process.env.DATABASE_URL ? ['sqlite', 'postgres-kysely'] : ['sqlite'])('two processes on one %s database', (name) => {
  let a: Middleware, b: Middleware, db: Db;
  beforeAll(async () => {
    db = dbs.find(d => d.name === name)!;
    a = await processOver(db.a);
    b = await processOver(db.b);
  });

  it('the repeat on B is answered what A answered, and the work runs once', async () => {
    const key = randomUUID();
    const first = await send(a, key);
    expect(first.ran).toBe(true);
    first.json(201, { ok: true, data: { key: 'notes.a', version: 1 } });
    const again = await repeat(b, key);
    expect(again.ran).toBe(false);
    expect(again.status).toBe(201);
    expect(again.body).toEqual({ ok: true, data: { key: 'notes.a', version: 1 } });
  });

  it('while A still works, B refuses the repeat, and then answers it', async () => {
    const key = randomUUID();
    const first = await send(a, key);
    const during = await send(b, key);
    expect(during).toMatchObject({ ran: false, status: 409 });
    expect(during.body.error.code).toBe('IDEMPOTENCY_IN_PROGRESS');
    first.json(200, { ok: true });
    expect(await repeat(b, key)).toMatchObject({ ran: false, status: 200, body: { ok: true } });
  });

  it('of the same request sent to both at once, one runs', async () => {
    const keys = Array.from({ length: 20 }, () => randomUUID());
    const runs = await Promise.all(keys.map(async k => (await Promise.all([send(a, k), send(b, k)])).filter(r => r.ran).length));
    expect(runs).toEqual(keys.map(() => 1));
  });

  it('a restart keeps the answer, and a request that was running when it stopped is never run again', async () => {
    const done = randomUUID(), cut = randomUUID();
    (await send(a, done)).json(201, { ok: true, data: { id: 1 } });
    expect((await send(a, cut)).ran).toBe(true);
    expect((await repeat(a, done)).ran).toBe(false);
    await vi.waitFor(async () => expect((await send(b, done)).status).toBe(201));
    const restarted = await processOver(db.a);
    expect(await send(restarted, done)).toMatchObject({ ran: false, status: 201, body: { data: { id: 1 } } });
    expect(await send(restarted, cut)).toMatchObject({ ran: false, status: 409 });
  });

  it('another caller, and the same caller at another address, run their own request', async () => {
    const key = randomUUID();
    (await send(a, key)).json(201, { ok: true, data: { mine: 'alice only' } });
    expect((await send(b, key, 'bob')).ran).toBe(true);
    expect((await send(b, key, 'alice', '/v1/tasks')).ran).toBe(true);
  });

  it('a one-time secret is not kept: B says the answer is gone, and the work does not run again', async () => {
    const key = randomUUID();
    (await send(a, key)).json(201, { ok: true, data: { token: 'aimeat_pat_CANARY' } });
    const again = await repeat(b, key);
    expect(again.ran).toBe(false);
    expect(again.body.error.code).toBe('IDEMPOTENCY_RESULT_UNAVAILABLE');
    expect(JSON.stringify(again.body)).not.toContain('CANARY');
  });

  it('an answer too long to keep is not run again either; the process that made it still answers it', async () => {
    const key = randomUUID();
    const long = { ok: true, data: 'x'.repeat(40_000) };
    (await send(a, key)).json(200, long);
    expect((await repeat(b, key)).body.error.code).toBe('IDEMPOTENCY_RESULT_UNAVAILABLE');
    expect((await send(a, key)).body).toEqual(long);
  });

  it('after a 401 the same key runs again, on A and on B', async () => {
    const one = randomUUID(), two = randomUUID();
    (await send(a, one)).json(401, { ok: false });
    expect((await send(a, one)).ran).toBe(true);
    (await send(a, two)).json(401, { ok: false });
    await vi.waitFor(async () => expect((await send(b, two)).ran).toBe(true));
  });

  it('a caller without an account writes nothing to the database', async () => {
    const before = await db.a.countEphemeralClaims('idempotency', Date.now());
    const key = randomUUID();
    (await send(a, key, null)).json(201, { ok: true });
    expect((await send(a, key, null)).ran).toBe(false);
    expect(await db.a.countEphemeralClaims('idempotency', Date.now())).toBe(before);
  });

  it('a database that does not answer leaves the protection of the process itself', async () => {
    const broken = await processOver({
      spendEphemeralClaim: () => Promise.reject(new Error('down')), putEphemeralClaim: () => Promise.reject(new Error('down')),
    } as unknown as Storage);
    const key = randomUUID();
    const first = await send(broken, key);
    expect(first.ran).toBe(true);
    first.json(200, { ok: true, n: 1 });
    expect(await send(broken, key)).toMatchObject({ ran: false, status: 200, body: { n: 1 } });
  });
});

describe('one process and its storage', () => {
  const spentBy = (over: Partial<Record<keyof Storage, unknown>>) => processOver({
    spendEphemeralClaim: async () => true, putEphemeralClaim: async () => undefined, getEphemeralClaim: async () => null,
    sweepEphemeralClaims: async () => 0, ...over,
  } as unknown as Storage);

  it('a caller that leaves while its key is being reserved does not hold its slot as running', async () => {
    let reserved!: () => void;
    const mw = await spentBy({ spendEphemeralClaim: () => new Promise(resolve => { reserved = () => resolve(true); }) });
    let ran = 0;
    const app = express();
    app.use((req, _res, next) => { (req as unknown as { auth: unknown }).auth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }; next(); });
    app.use(mw);
    app.post('/v1/signals', (_req, res) => { ran += 1; res.status(204).end(); });
    const server = app.listen(0, '127.0.0.1');
    try {
      await new Promise(done => server.once('listening', done));
      const { port } = server.address() as AddressInfo;
      const key = randomUUID();
      const closed = new Promise<void>(done => server.once('connection', s => s.once('close', () => done())));
      const socket = connect(port, '127.0.0.1');
      socket.write(`POST /v1/signals HTTP/1.1\r\nHost: x\r\nIdempotency-Key: ${key}\r\nContent-Length: 0\r\n\r\n`);
      await vi.waitFor(() => expect(reserved).toBeTypeOf('function'));
      socket.destroy();
      await closed;
      reserved();
      await vi.waitFor(() => expect(ran).toBe(1));
      const again = await fetch(`http://127.0.0.1:${port}/v1/signals`, { method: 'POST', headers: { 'Idempotency-Key': key } });
      expect(again.status).toBe(409);
      expect((await again.json() as { error: { code: string } }).error.code).toBe('IDEMPOTENCY_RESULT_UNAVAILABLE');
      expect(ran).toBe(1);
    } finally { server.closeAllConnections(); server.close(); }
  });

  it('a key that is used and whose answer cannot be read is refused, and the work does not run again', async () => {
    const mw = await spentBy({ spendEphemeralClaim: async () => false, getEphemeralClaim: () => Promise.reject(new Error('down')) });
    const again = await send(mw, randomUUID());
    expect(again).toMatchObject({ ran: false, status: 409 });
    expect(again.body.error.code).toBe('IDEMPOTENCY_RESULT_UNAVAILABLE');
  });

  it('an account with many agents has one day\'s room in the database, and past it the process still answers', async () => {
    let rows = 0;
    const mw = await spentBy({ spendEphemeralClaim: async () => { rows += 1; return true; } });
    const { SHARED_KEYS_PER_ACCOUNT } = await import('../../src/middleware/idempotency-shared.js');
    for (let n = 0; n < SHARED_KEYS_PER_ACCOUNT + 50; n++) (await send(mw, randomUUID(), `agent${n % 5}#alice@${NODE}`, '/v1/memory', 'alice')).json(200, { ok: true });
    expect(rows).toBe(SHARED_KEYS_PER_ACCOUNT);
    const key = randomUUID();
    (await send(mw, key, `agent1#alice@${NODE}`, '/v1/memory', 'alice')).json(200, { ok: true, n: 2 });
    expect(await send(mw, key, `agent1#alice@${NODE}`, '/v1/memory', 'alice')).toMatchObject({ ran: false, body: { n: 2 } });
    expect((await send(mw, randomUUID(), 'bob')).ran).toBe(true);
    expect(rows).toBe(SHARED_KEYS_PER_ACCOUNT + 1);
  });
});

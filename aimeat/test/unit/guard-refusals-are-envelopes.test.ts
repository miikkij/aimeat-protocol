/**
 * @file test/unit/guard-refusals-are-envelopes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The three 503 answers of the early request guards (a maintenance stop, a relay node, a
 *   mirror node) are the node's ordinary error envelope: `node`, `request_id` and at least one
 *   suggested action beside the code and the message (Core §11.1 HTTP-01, §11.2 HTTP-02).
 * @usage cd aimeat && pnpm exec vitest run test/unit/guard-refusals-are-envelopes.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial (Core 2027-01 open requirements).
 */
import { describe, it, expect, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadConfig } from '../../src/config.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { setupGuards } from '../../src/server-bootstrap/middleware-guards.js';

const servers: Server[] = [];
afterAll(() => { for (const s of servers) { s.closeAllConnections(); s.close(); } });

/** One node of a type behind its guards, with a maintenance stop on or off. */
async function guarded(nodeType: 'full' | 'relay' | 'mirror', maintenance: { enabled: boolean; message?: string }): Promise<string> {
  const config = { ...loadConfig().config, nodeId: 'guard-node', nodeType };
  const storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  const app = express();
  const guards = setupGuards(app, config, storage, { get: () => maintenance as never }, () => { /* no cache here */ });
  app.use(guards.rejectForRelay, guards.mirrorReadOnly);
  app.use((_req, res) => { res.json({ ok: true }); });
  const server = app.listen(0, '127.0.0.1');
  servers.push(server);
  await new Promise(resolve => server.once('listening', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

interface Refusal {
  ok: boolean; node?: string; request_id?: string; error?: { code: string; message: string };
  hints?: { next_actions?: Array<{ description: string; method: string; url: string }> };
}

async function refusal(base: string, method: string): Promise<{ status: number; body: Refusal }> {
  const res = await fetch(`${base}/v1/memory/notes`, { method, headers: { accept: 'application/json' } });
  return { status: res.status, body: await res.json() as Refusal };
}

const CASES = [
  { name: 'a maintenance stop', node: 'full', stop: { enabled: true, message: 'Back at noon.' }, method: 'GET', code: 'MAINTENANCE_MODE', message: 'Back at noon.' },
  { name: 'a relay node', node: 'relay', stop: { enabled: false }, method: 'GET', code: 'NODE_TYPE_UNSUPPORTED', message: 'Relay nodes do not host agents or data. Use a Full node.' },
  { name: 'a mirror node', node: 'mirror', stop: { enabled: false }, method: 'PUT', code: 'MIRROR_READ_ONLY', message: 'Mirror nodes are read-only. Direct writes to a Full node.' },
] as const;

describe('the refusals of the early guards are envelopes', () => {
  it.each(CASES)('$name answers $code with node, request_id and a next action', async (c) => {
    const { status, body } = await refusal(await guarded(c.node, c.stop), c.method);
    expect(status).toBe(503);
    expect(body).toMatchObject({ ok: false, node: 'guard-node', error: { code: c.code, message: c.message } });
    expect(body.request_id).toMatch(/\S/);
    expect(body.hints?.next_actions?.length).toBeGreaterThan(0);
    for (const a of body.hints!.next_actions!) expect(a.description && a.method && a.url).toBeTruthy();
  });

  it('a full node that is up refuses nothing here', async () => {
    const res = await fetch(`${await guarded('full', { enabled: false })}/v1/memory/notes`, { method: 'PUT' });
    expect(res.status).toBe(200);
  });
});

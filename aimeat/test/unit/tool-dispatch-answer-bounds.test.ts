/**
 * @file test/unit/tool-dispatch-answer-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The generic tool-dispatch client (src/tool-dispatch/api-client.ts) against a fake node
 *   on 127.0.0.1:
 *   - the limits are 64 MiB for one answer and 120 seconds for one call;
 *   - an answer that never ends is cut at the read limit and answered as ANSWER_TOO_LARGE;
 *   - a node that sends its headers and then nothing is answered as NODE_TIMEOUT at the time limit;
 *   - a node that sends no headers at all is answered as NODE_TIMEOUT too;
 *   - the use kept: an ordinary answer comes back whole, and the node's in-process fetch (setFetch)
 *     is read as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/tool-dispatch-answer-bounds.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review U7, decision item 3, coherence C4).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { AimeatClient, TOOL_ANSWER_MAX_BYTES, TOOL_CALL_TIMEOUT_MS } from '../../src/tool-dispatch/api-client.js';

const open: ServerResponse[] = [];
let stop = false;

const node: Server = createServer((req, res) => {
  open.push(res);
  if (req.url === '/v1/endless') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.write('{"ok":true,"data":"');
    const chunk = 'a'.repeat(64 * 1024);
    const pump = () => {
      if (stop || res.destroyed) return;
      if (res.write(chunk)) setImmediate(pump);
      else res.once('drain', pump);
    };
    pump();
    return;
  }
  if (req.url === '/v1/stall-after-headers') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.write('{"ok":');
    return;
  }
  if (req.url === '/v1/no-headers') return;
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: true, data: { key: 'notes.today', value: 'alice' } }));
});

let nodeUrl = '';

beforeAll(async () => {
  await new Promise<void>(resolve => node.listen(0, '127.0.0.1', resolve));
  nodeUrl = `http://127.0.0.1:${(node.address() as AddressInfo).port}`;
});

afterAll(async () => {
  stop = true;
  for (const r of open) r.destroy();
  await new Promise<void>(resolve => node.close(() => resolve()));
});

/** A client with small limits, so a test does not read 64 MiB or wait two minutes. */
function client(limits: { maxBytes?: number; timeoutMs?: number } = {}): AimeatClient {
  const c = new AimeatClient(nodeUrl, 'bearer-of-alice');
  c.setLimits({ maxBytes: limits.maxBytes ?? 1024 * 1024, timeoutMs: limits.timeoutMs ?? 2_000 });
  return c;
}

describe('the generic tool-dispatch client bounds one call (U7 item 3)', () => {
  it('reads at most 64 MiB of an answer and waits at most 120 seconds', () => {
    expect(TOOL_ANSWER_MAX_BYTES).toBe(64 * 1024 * 1024);
    expect(TOOL_CALL_TIMEOUT_MS).toBe(120_000);
  });

  it('an answer that never ends is cut at the read limit and refused as ANSWER_TOO_LARGE', async () => {
    const c = client({ maxBytes: 1024 * 1024, timeoutMs: 10_000 });
    const r = await c.get('/v1/endless');
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('ANSWER_TOO_LARGE');
    expect(r.error?.message).toContain('1 MiB');
    expect(c.lastStatus).toBe(502);
  }, 15_000);

  it('a node that sends its headers and then nothing is refused at the time limit as NODE_TIMEOUT', async () => {
    const c = client({ timeoutMs: 500 });
    const r = await c.get('/v1/stall-after-headers');
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('NODE_TIMEOUT');
    expect(r.error?.message).toContain('read the result back');
    expect(c.lastStatus).toBe(504);
  }, 10_000);

  it('a node that sends nothing at all is refused at the time limit as NODE_TIMEOUT', async () => {
    const c = client({ timeoutMs: 500 });
    const r = await c.post('/v1/no-headers', { key: 'notes.today' });
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('NODE_TIMEOUT');
  }, 10_000);

  it('use kept: an ordinary answer comes back whole', async () => {
    const r = await client().get('/v1/memory/notes.today');
    expect(r).toEqual({ ok: true, data: { key: 'notes.today', value: 'alice' } });
  });

  it('use kept: an in-process fetch (setFetch) is read as before', async () => {
    const c = new AimeatClient('http://127.0.0.1:1', 'bearer-of-alice');
    c.setFetch(async () => new Response(JSON.stringify({ ok: true, data: { n: 1 } }), { status: 200 }));
    const r = await c.get('/v1/anything');
    expect(r).toEqual({ ok: true, data: { n: 1 } });
    expect(c.lastStatus).toBe(200);
  });
});

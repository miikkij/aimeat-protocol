/**
 * @file test/unit/model-route-waits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How long a tool call waits for model work whose own route allows more than the
 *   connector's general limit (services/ai/turn-timeout.ts ROUTE_WAIT_MS): the direct call of
 *   `aimeat connect call`, the call through the serve daemon, the daemon's tunnel forward and the
 *   node's end of it. A call to any other route, and to a node that never answers, still ends at its limit.
 *   Stub nodes on 127.0.0.1.
 * @usage cd aimeat && pnpm exec vitest run test/unit/model-route-waits.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 92, I-1).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Agent, getGlobalDispatcher, setGlobalDispatcher } from 'undici';

const daemon = vi.hoisted(() => ({ live: null as unknown }));
vi.mock('../../src/cli/connect/mcp/local-discovery.js', async (original) => ({
  ...(await original() as object), readLiveDiscovery: () => daemon.live,
}));
vi.mock('../../src/cli/connect/config.js', async (original) => ({
  ...(await original() as object), loadConfig: () => ({ agent: 'scout', owner: 'alice', node_url: nodeUrl }),
}));
vi.mock('../../src/cli/connect/agent-key.js', async (original) => ({
  ...(await original() as object), resolveToken: async () => 'bearer-of-scout',
}));

import { AimeatClient } from '../../src/tool-dispatch/api-client.js';
import { CONNECT_CLI_TOOLS } from '../../src/tool-dispatch/index.js';
import { runToolCall } from '../../src/cli/connect/tool-call.js';
import { forwardTimeoutMs } from '../../src/services/connect-tunnel/forward.js';

/** The time each route itself allows its model work, in ms. */
const ROUTES: Array<[tool: string, path: string, ms: number, input: Record<string, unknown>]> = [
  ['aimeat_living_author', '/v1/living/author', 600_000, { need: 'a weekly report' }],
  ['aimeat_image_generate', '/v1/ai/image', 300_000, { prompt: 'a red boat' }],
  ['aimeat_ai_transcribe', '/v1/ai/transcribe', 180_000, { storage_key: 'talk.mp3' }],
  ['aimeat_ai_embed', '/v1/ai/embed', 180_000, { input: ['one'] }],
  ['aimeat_voice_reply', '/v1/ai/stream', 180_000, { app_id: 'alice/talk.html', messages: [{ role: 'user', content: 'hello' }] }],
  ['aimeat_voice_speak', '/v1/ai/speak', 180_000, { app_id: 'alice/talk.html', input: 'hello' }],
];

const seen: string[] = [];
let slowMs = 0;
const node: Server = createServer((req, res) => {
  req.resume();
  const path = (req.url ?? '').split('?')[0];
  seen.push(path);
  if (path === '/v1/never') return;
  setTimeout(() => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, data: { template: 'weekly' } }));
  }, path.startsWith('/v1/living') || path === '/v1/slow' ? slowMs : 0);
});
let nodeUrl = '';

beforeAll(async () => {
  await new Promise<void>((r) => node.listen(0, '127.0.0.1', r));
  nodeUrl = `http://127.0.0.1:${(node.address() as AddressInfo).port}`;
});
afterAll(async () => { node.closeAllConnections(); await new Promise<void>((r) => node.close(() => r())); });
afterEach(() => { vi.restoreAllMocks(); daemon.live = null; slowMs = 0; seen.length = 0; });

function client(timeoutMs = 300): AimeatClient {
  const c = new AimeatClient(nodeUrl, 'bearer-of-alice');
  c.setLimits({ maxBytes: 1024 * 1024, timeoutMs });
  return c;
}

/** Runs `aimeat connect call <tool>` and answers the limit of each request it sent. */
async function callLimits(tool: string, input: Record<string, unknown>): Promise<number[]> {
  const limits: number[] = [];
  const real = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => { limits.push(ms); return real(ms); });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const said: string[] = [];
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { said.push(a.join(' ')); });
  await runToolCall(tool, { json: JSON.stringify(input) });
  process.exitCode = 0;
  expect(said).toEqual([]);
  return limits;
}

describe('a call to a model route waits as long as the route allows', () => {
  it('gives the answer that comes after the general limit', async () => {
    slowMs = 900;
    expect(await client().post('/v1/living/author', { need: 'a weekly report' })).toEqual({ ok: true, data: { template: 'weekly' } });
  });

  it('waits past the time in which the platform\'s fetch gives up on an answer that has not started', async () => {
    // fetch ends such a request after 300 s by itself; one second here stands for it.
    const before = getGlobalDispatcher();
    setGlobalDispatcher(new Agent({ headersTimeout: 1_000, bodyTimeout: 1_000 }));
    slowMs = 3_500;
    try {
      expect(await client(10_000).post('/v1/living/author', { need: 'a weekly report' })).toEqual({ ok: true, data: { template: 'weekly' } });
    } finally { setGlobalDispatcher(before); }
  }, 20_000);

  it.each(ROUTES)('%s: `aimeat connect call` with no serve daemon', async (tool, path, ms, input) => {
    expect(await callLimits(tool, input)).toEqual([ms]);
    expect(seen).toEqual([path]);
  });

  it.each(ROUTES)('%s: through the serve daemon, a little longer than the route', async (tool, _path, ms, input) => {
    daemon.live = { port: Number(new URL(nodeUrl).port), secret: 's', agents: [{ agent: 'scout', owner: 'alice', gaii: 'scout#alice@node' }] };
    const [limit, ...more] = await callLimits(tool, input);
    expect(more).toEqual([]);
    expect(seen).toEqual([`/local/call/${tool}`]);
    expect(limit).toBeGreaterThan(ms);
    expect(limit).toBeLessThanOrEqual(ms + 30_000);
  });

  it.each(ROUTES)('%s: the daemon asks the tunnel for that time, and the node gives it, no more', async (tool, path, ms, input) => {
    const asked: any[] = [];
    const c = new AimeatClient(nodeUrl, 'bearer-of-alice');
    c.setTransport({ request: async (_m, p, o) => { asked.push([p.split('?')[0], (o as any)?.timeoutMs]); return { status: 200, body: { ok: true, data: {} } }; } });
    await CONNECT_CLI_TOOLS.find((t) => t.name === tool)!.handler({ client: c, config: { node_url: nodeUrl, agent: 'scout', owner: 'alice' }, agentPath: 'scout' }, input);
    expect(asked).toEqual([[path, ms]]);
    expect(forwardTimeoutMs(30_000, path, ms)).toBe(ms);
    expect(forwardTimeoutMs(30_000, path, ms * 10)).toBe(ms);
    expect(forwardTimeoutMs(30_000, path, undefined)).toBe(30_000);
  });
});

describe('every other call keeps its limit', () => {
  it('a node that never answers ends the call at the general limit', async () => {
    expect((await client().get('/v1/never')).error?.code).toBe('NODE_TIMEOUT');
    slowMs = 900;
    expect((await client().post('/v1/slow', {})).error?.code).toBe('NODE_TIMEOUT');
  });

  it('an ordinary tool waits 120 seconds, directly and through the daemon, and asks the tunnel for nothing', async () => {
    expect(await callLimits('aimeat_memory_read', { key: 'notes.today' })).toEqual([120_000]);
    vi.restoreAllMocks();
    daemon.live = { port: Number(new URL(nodeUrl).port), secret: 's', agents: [{ agent: 'scout', owner: 'alice', gaii: 'scout#alice@node' }] };
    expect(await callLimits('aimeat_memory_read', { key: 'notes.today' })).toEqual([120_000]);
    const opts: unknown[] = [];
    const c = new AimeatClient(nodeUrl, 'bearer-of-alice');
    c.setTransport({ request: async (_m, _p, o) => { opts.push(o); return { status: 200, body: { ok: true } }; } });
    await c.post('/v1/memory', { key: 'k' });
    expect(opts).toEqual([{ body: { key: 'k' } }]);
  });

  it('a path below or beside a model route gets nothing longer from the node', () => {
    for (const path of ['/v1/living/author/x', '/v1/living', '/v1/ai/images', '/v1/memory', '/v1/ai/jobs']) {
      expect(forwardTimeoutMs(30_000, path, 600_000)).toBe(30_000);
    }
  });
});

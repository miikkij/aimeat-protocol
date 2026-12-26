/**
 * @file test/unit/serve-proxy-direct-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The serve daemon's REST proxy, on its direct-HTTP path (an agent not on the tunnel),
 *   waits a bounded time for the node's whole answer and reads a bounded number of bytes
 *   (src/cli/connect/mcp/local-server.ts proxyDirect; security review U7, item 3, coherence C4). It
 *   read `await r.text()` after a fetch with no signal, so a node that never answered, or answered
 *   without end, held the call and the daemon's memory for good.
 *
 *   Against stub nodes on loopback: one that never answers, one that sends its headers and stalls,
 *   one that answers more than the cap; and, kept, an ordinary JSON answer and a text answer pass
 *   through with the node's status, and a refused connection is thrown for the route's PROXY_ERROR.
 * @usage cd aimeat && pnpm exec vitest run test/unit/serve-proxy-direct-bounds.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-26 -- Initial (security review U7, item 3, coherence C4).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { createServer, type Server, type ServerResponse, type IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';
import * as server from '../../src/cli/connect/mcp/local-server.js';

type Answer = { fromNode: boolean; status: number; body: unknown };
const proxyDirect = (url: URL, limits: { timeoutMs: number; maxBytes: number }) =>
  (server as unknown as { proxyDirect: (u: URL, i: RequestInit, l: unknown) => Promise<Answer> }).proxyDirect(url, { method: 'GET' }, limits);

const open: Array<{ srv: Server; sockets: Set<Socket> }> = [];

/** A stub node on a free loopback port, answering each request with `handle`. */
async function stubNode(handle: (req: IncomingMessage, res: ServerResponse) => void): Promise<URL> {
  const sockets = new Set<Socket>();
  const srv = createServer(handle);
  srv.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  open.push({ srv, sockets });
  return new URL(`http://127.0.0.1:${(srv.address() as { port: number }).port}/v1/memory`);
}

afterEach(async () => {
  for (const { srv, sockets } of open.splice(0)) {
    for (const s of sockets) s.destroy();
    await new Promise<void>((r) => srv.close(() => r()));
  }
});

const SHORT = { timeoutMs: 300, maxBytes: 1024 };

describe('the direct-HTTP path of the REST proxy is bounded', () => {
  it('a node that never answers is 504 NODE_TIMEOUT', async () => {
    const url = await stubNode(() => { /* never answers */ });
    const a = await proxyDirect(url, SHORT);
    expect(a.fromNode).toBe(false);
    expect(a.status).toBe(504);
    expect((a.body as { error: { code: string } }).error.code).toBe('NODE_TIMEOUT');
  });

  it('a node that sends its headers and then stalls is 504 NODE_TIMEOUT', async () => {
    const url = await stubNode((_req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.write('{"ok":'); });
    const a = await proxyDirect(url, SHORT);
    expect(a.status).toBe(504);
    expect((a.body as { error: { code: string } }).error.code).toBe('NODE_TIMEOUT');
  });

  it('a node that answers more than the cap is 502 ANSWER_TOO_LARGE', async () => {
    const url = await stubNode((_req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, data: 'x'.repeat(4096) })); });
    const a = await proxyDirect(url, SHORT);
    expect(a.fromNode).toBe(false);
    expect(a.status).toBe(502);
    expect((a.body as { error: { code: string } }).error.code).toBe('ANSWER_TOO_LARGE');
  });

  it('kept: an ordinary JSON answer passes through with the node\'s status', async () => {
    const url = await stubNode((_req, res) => { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: { code: 'NOT_FOUND' } })); });
    const a = await proxyDirect(url, SHORT);
    expect(a).toEqual({ fromNode: true, status: 404, body: { ok: false, error: { code: 'NOT_FOUND' } } });
  });

  it('kept: a text answer passes through as text, and an empty one as null', async () => {
    const text = await stubNode((_req, res) => { res.writeHead(200); res.end('plain words'); });
    expect(await proxyDirect(text, SHORT)).toEqual({ fromNode: true, status: 200, body: 'plain words' });
    const empty = await stubNode((_req, res) => { res.writeHead(204); res.end(); });
    expect(await proxyDirect(empty, SHORT)).toEqual({ fromNode: true, status: 204, body: null });
  });

  it('kept: a refused connection is thrown, so the route answers it as 502 PROXY_ERROR as before', async () => {
    const url = await stubNode(() => { /* closed below */ });
    const { srv } = open.pop()!;
    await new Promise<void>((r) => srv.close(() => r()));
    await expect(proxyDirect(url, SHORT)).rejects.toThrow();
  });

  it('the limits the daemon uses are the approved ones: 4 MiB and 120 seconds', () => {
    const limits = server as unknown as { PROXY_ANSWER_MAX_BYTES: number; PROXY_DIRECT_TIMEOUT_MS: number };
    expect(limits.PROXY_ANSWER_MAX_BYTES).toBe(4 * 1024 * 1024);
    expect(limits.PROXY_DIRECT_TIMEOUT_MS).toBe(120_000);
  });
});

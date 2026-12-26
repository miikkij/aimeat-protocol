/**
 * @file test/unit/upgrade-entry.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where a WebSocket upgrade enters the node (src/server-bootstrap/upgrade-entry.ts), over
 *   a real HTTP server (security review portion 32):
 *   - a client that resets its connection while its credential is read raises nothing in the process;
 *   - a Host header that is no host changes nothing, and a path that is no address is answered 400;
 *   - a handler that fails closes the socket;
 *   - the use kept: an upgrade that succeeds opens its WebSocket.
 *   index-start.ts registers its upgrades through this file only, which the last test holds.
 * @usage cd aimeat && pnpm exec vitest run test/unit/upgrade-entry.test.ts
 * @version-history
 *   2026-12-26 — A refused upgrade leaves no open socket (security review portion 77, F-7f8b338d9e).
 *   2026-12-22 — Initial (security review portion 32).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { WebSocketServer, WebSocket } from 'ws';
import { onServerUpgrade, type UpgradeHandler } from '../../src/server-bootstrap/upgrade-entry.js';

let http: Server;
let port: number;
let handler: UpgradeHandler;

beforeEach(async () => {
  http = createServer();
  onServerUpgrade(http, (request, url, socket, head) => handler(request, url, socket, head));
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  port = (http.address() as AddressInfo).port;
});
afterEach(async () => {
  http.closeAllConnections();
  await new Promise(resolve => http.close(resolve));
});

/** A request to upgrade, written by hand so its first line and its Host are whatever the test says. */
function raw(path: string, host = 'localhost'): { socket: Socket; answer: Promise<string> } {
  const socket = connect(port, '127.0.0.1');
  let text = '';
  socket.on('data', d => { text += String(d); });
  socket.on('error', () => { /* the test reads the answer, and the close */ });
  socket.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`);
  return { socket, answer: new Promise(resolve => socket.on('close', () => resolve(text))) };
}

describe('a WebSocket upgrade', () => {
  it('raises nothing when its client resets the connection while the credential is read', async () => {
    let server: Duplex | null = null;
    let done = false;
    handler = async (_request, _url, socket) => {
      server = socket;
      await new Promise(r => setTimeout(r, 200));   // the credential check
      done = true;
    };
    const client = raw('/v1/realtime/ws');
    await expect.poll(() => server !== null).toBe(true);
    // Node takes its own listeners away before 'upgrade'; an 'error' nobody listens for is thrown.
    expect(server!.listenerCount('error')).toBeGreaterThan(0);
    client.socket.resetAndDestroy();
    await expect.poll(() => done).toBe(true);
    await expect.poll(() => server!.destroyed).toBe(true);
  });

  it('is read whatever its Host header says', async () => {
    const paths: string[] = [];
    handler = async (_request, url, socket) => { paths.push(`${url.pathname}${url.search}`); socket.end('HTTP/1.1 404 Not Found\r\n\r\n'); };
    expect(await raw('/v1/realtime/ws?room=a', '[::').answer).toContain('404 Not Found');
    expect(await raw('/v1/realtime/ws?room=b', 'node.example').answer).toContain('404 Not Found');
    expect(paths).toEqual(['/v1/realtime/ws?room=a', '/v1/realtime/ws?room=b']);
  });

  it('is answered 400 when its path is no address', async () => {
    let handled = 0;
    handler = async () => { handled++; };
    expect(await raw('//[').answer).toContain('HTTP/1.1 400 Bad Request');
    expect(handled).toBe(0);
  });

  it('leaves no open socket after the 400, also when its client never closes and sends more', async () => {
    // Asked right after the answer has left: the operating system drops such a connection later by itself.
    const closedAfterTheAnswer = new Promise<boolean>(resolve => {
      http.on('connection', (s: Socket) => { s.once('finish', () => setImmediate(() => resolve(s.destroyed))); });
    });
    const client = connect({ port, host: '127.0.0.1', allowHalfOpen: true });
    let text = '';
    client.on('data', d => { text += String(d); });
    client.on('error', () => { /* the server closed its side; the answer is what counts */ });
    client.write('GET //[ HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\nmore bytes nobody reads');
    await expect.poll(() => text).toContain('HTTP/1.1 400 Bad Request');
    expect(await closedAfterTheAnswer).toBe(true);
    client.destroy();
  });

  it('is closed when its handler fails', async () => {
    handler = async () => { throw new Error('storage is away'); };
    expect(await raw('/v1/realtime/ws').answer).toBe('');
  });

  it('opens its WebSocket', async () => {
    const wss = new WebSocketServer({ noServer: true });
    handler = async (request, url, socket, head) => {
      await new Promise(r => setTimeout(r, 20));
      wss.handleUpgrade(request, socket, head, ws => ws.send(url.searchParams.get('room') ?? ''));
    };
    const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/realtime/ws?room=lobby`);
    const [message] = await once(ws, 'message') as [Buffer];
    expect(String(message)).toBe('lobby');
    ws.terminate();
  });

  it('enters the node here only', () => {
    const source = readFileSync(new URL('../../src/index-start.ts', import.meta.url), 'utf-8');
    expect(source).not.toMatch(/\.on\('upgrade'/);
    expect(source.match(/onServerUpgrade\(server/g)).toHaveLength(1);
  });
});

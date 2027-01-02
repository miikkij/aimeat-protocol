/**
 * @file test/unit/retry-after.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every 429 answer about a rate says when to come back (Core HTTP-06): the limits a service
 *   counts itself, through middleware/retry-after.ts, and a refused WebSocket upgrade. What is left as it
 *   is: another status, a 429 about something that does not pass with time, and a header already set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/retry-after.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial. Red before the middleware: no Retry-After on any of these.
 */
import type { AddressInfo } from 'node:net';
import { createServer, type Server } from 'node:http';
import { PassThrough } from 'node:stream';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { retryAfterHeader, retryAfterOfBody, RETRY_AFTER_DEFAULT_SECONDS } from '../../src/middleware/retry-after.js';
import { refuseUpgrade } from '../../src/auth/ws-upgrade.js';
import { error, success } from '../../src/middleware/envelope.js';

let server: Server; let base: string;
beforeAll(async () => {
  const app = express();
  app.use(retryAfterHeader());
  const answer = (path: string, status: number, body: unknown, header?: string) => app.get(path, (_req, res) => {
    if (header) res.setHeader('Retry-After', header);
    res.status(status).json(body);
  });
  answer('/plain', 429, error('n', 'RATE_LIMITED', 'Too many rows a minute'));
  answer('/named', 429, error('n', 'RATE_LIMITED', 'Later', undefined, { retry_after_sec: 12.2 }));
  answer('/commerce', 429, { code: 'rate_limited', message: 'Too many checkouts' });
  answer('/set', 429, error('n', 'RATE_LIMITED', 'Later'), '7');
  answer('/count', 429, error('n', 'TOO_MANY_PENDING', 'Three requests wait already'));
  answer('/ok', 200, success('n', { code: 'RATE_LIMITED' }));
  answer('/denied', 403, error('n', 'RATE_LIMITED', 'no'));
  server = createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>(r => { server.close(() => r()); }));
const headerOf = async (path: string) => (await fetch(base + path)).headers.get('retry-after');

describe('Retry-After on a 429', () => {
  it('a limit counted by the minute says a minute, and one that names its time says that, rounded up', async () => {
    expect(await headerOf('/plain')).toBe(String(RETRY_AFTER_DEFAULT_SECONDS));
    expect(await headerOf('/named')).toBe('13');
    expect(await headerOf('/commerce')).toBe('60');
  });

  it('a header the limiter set itself stays', async () => { expect(await headerOf('/set')).toBe('7'); });

  it('a 429 that waiting does not end, and every other status, carry none', async () => {
    expect([await headerOf('/count'), await headerOf('/ok'), await headerOf('/denied')]).toEqual([null, null, null]);
  });

  it('reads a body of any shape, and never says less than a second', () => {
    for (const body of [null, undefined, 'x', 7, [], {}, { error: null }, { error: 'x' }]) expect(retryAfterOfBody(body)).toBeNull();
    expect(retryAfterOfBody({ error: { code: 'X', details: { retry_after_seconds: 0 } } })).toBe(1);
    expect(retryAfterOfBody({ error: { code: 'RATE_LIMITED', details: { retry_after_sec: Number.NaN } } })).toBe(60);
  });
});

describe('a refused WebSocket upgrade', () => {
  const answerOf = (status: number, retry?: number): string => {
    const socket = new PassThrough();
    const chunks: Buffer[] = [];
    socket.on('data', c => chunks.push(c as Buffer));
    refuseUpgrade(socket, status, status === 429 ? 'RATE_LIMITED' : 'NO_TOKEN', 'x', retry);
    return Buffer.concat([...chunks, socket.read() as Buffer | null ?? Buffer.alloc(0)]).toString();
  };
  it('says when to come back on a 429, in the head of the answer, and not on a 401', async () => {
    expect(answerOf(429).split('\r\n\r\n')[0]).toContain('Retry-After: 60');
    expect(answerOf(429, 4.1).split('\r\n\r\n')[0]).toContain('Retry-After: 5');
    expect(answerOf(401)).not.toContain('Retry-After');
  });
});

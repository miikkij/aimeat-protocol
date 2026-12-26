/**
 * @file connect-mint-capped.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description mintAgentToken reads the node's answer to POST /v1/agents/v2/token with a ceiling of
 *   64 kB, as `aimeat connect anchor` reads its answer, and gives up on a node that does not answer,
 *   so one node cannot fill the serve daemon's memory or stall every call of its agent (security
 *   review portion 74, F-3e24e21153). The fake node is a server on 127.0.0.1.
 * @usage cd aimeat && pnpm exec vitest run test/unit/connect-mint-capped.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-26 -- Initial (security review portion 74, F-3e24e21153).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { generateAgentKey, mintAgentToken, type AgentKeyRecord } from '../../src/cli/connect/agent-key.js';

const NODE_ID = 'aimeat-test-001-a';
let server: Server | null = null;
const open = new Set<ServerResponse>();

async function node(answer: (res: ServerResponse) => void): Promise<string> {
  server = createServer((req, res) => {
    req.resume();
    req.on('end', () => { open.add(res); answer(res); });
  });
  await new Promise<void>(r => server!.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

afterEach(async () => {
  for (const res of open) res.destroy();
  open.clear();
  if (server) await new Promise<void>(r => server!.close(() => r()));
  server = null;
});

async function key(): Promise<AgentKeyRecord> {
  return { ...(await generateAgentKey()), gaii: `helper#alice@${NODE_ID}`, nodeId: NODE_ID };
}

describe('mintAgentToken reads a bounded answer in bounded time', () => {
  it('an answer over 64 kB is refused, even one that holds a token', async () => {
    const url = await node((res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ access_token: 'from-a-huge-answer', expires_in: 3600, pad: 'x'.repeat(200 * 1024) }));
    });
    await expect(mintAgentToken(url, await key())).rejects.toMatchObject({ code: 'RESPONSE_TOO_LARGE' });
  });

  it('a node that never answers is given up on', async () => {
    const url = await node(() => { /* never answers */ });
    const started = Date.now();
    const outcome = await Promise.race([
      mintAgentToken(url, await key(), { timeoutMs: 300 }).then(() => 'minted', (e: Error) => `refused: ${e.name}`),
      new Promise<string>(r => setTimeout(() => r('still waiting'), 3_000)),
    ]);
    expect(outcome).toMatch(/^refused: (TimeoutError|AbortError)/);
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it('designed use: an ordinary answer gives the token and its lifetime', async () => {
    const url = await node((res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ access_token: 'tok-1', expires_in: 1800 }));
    });
    expect(await mintAgentToken(url, await key())).toEqual({ token: 'tok-1', expiresInSeconds: 1800 });
  });

  it('designed use: a refusal still carries the node\'s own message', async () => {
    const url = await node((res) => {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: { code: 'RATE_LIMITED', message: 'Too many mints, wait a minute.' } }));
    });
    await expect(mintAgentToken(url, await key())).rejects.toThrow('Too many mints, wait a minute.');
  });
});

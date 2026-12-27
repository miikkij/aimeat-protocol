/**
 * @file test/unit/openapi-json-parse-once.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description GET /openapi.json parses openapi.yaml once and serves the cached answer. The file is
 *   over 5 MB and the yaml parse took about one second of the event loop on every request, on a
 *   route that needs no credential (security review portion 20, F-b27fc4ad26). The answer stays the
 *   same document, byte for byte, as the parse of the file.
 * @version-history
 *   2026-12-17 — The mock reads the module's default export through a cast (check:test-types).
 *   2026-12-16 — Created (portion 20, F-b27fc4ad26).
 */
import { describe, it, expect, vi, afterAll } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { readFileSync } from 'node:fs';

const parseCalls = vi.hoisted(() => ({ n: 0 }));
vi.mock('yaml', async (orig) => {
  const real = await orig<typeof import('yaml')>();
  const parse = ((...args: Parameters<typeof real.parse>) => { parseCalls.n++; return real.parse(...args); }) as typeof real.parse;
  const realDefault = (real as unknown as { default: Record<string, unknown> }).default;
  return { ...real, parse, default: { ...realDefault, parse } };
});

import YAML from 'yaml';
import { agentConventionsRouter } from '../../src/routes/agent-conventions.js';
import { findOpenApiFile } from '../../src/services/node-docs/openapi-file.js';
import type { AimeatConfig } from '../../src/config.js';

const servers: Server[] = [];
afterAll(() => { for (const s of servers) s.close(); });

async function start(): Promise<string> {
  const app = express();
  app.use(agentConventionsRouter({ baseUrl: 'http://localhost:1', nodeId: 'node-a' } as AimeatConfig));
  const server = app.listen(0);
  servers.push(server);
  await new Promise(r => server.once('listening', r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('GET /openapi.json', () => {
  it('parses the contract once and serves the same document on every request', async () => {
    const path = findOpenApiFile();
    expect(path).toBeTruthy();
    const base = await start();
    const first = await fetch(`${base}/openapi.json`);
    expect(first.status).toBe(200);
    expect(first.headers.get('content-type')).toMatch(/^application\/json/);
    const firstBody = await first.text();
    const parsesAfterFirst = parseCalls.n;
    const second = await fetch(`${base}/openapi.json`);
    expect(second.status).toBe(200);
    expect(second.headers.get('access-control-allow-origin')).toBe('*');
    expect(second.headers.get('link')).toContain('/v1/spec>; rel="canonical"');
    const secondBody = await second.text();
    // The second request did not parse the file again.
    expect(parseCalls.n).toBe(parsesAfterFirst);
    // Use kept: the answer is the whole contract, the same JSON a fresh parse of the file gives.
    expect(secondBody).toBe(firstBody);
    const expected = JSON.stringify(YAML.parse(readFileSync(path!, 'utf-8')));
    expect(secondBody).toBe(expected);
  }, 30_000);
});

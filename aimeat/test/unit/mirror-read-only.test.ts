/**
 * @file test/unit/mirror-read-only.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A mirror node refuses every write but its peers' replication, wherever the route is
 *   mounted, over a whole node (server.ts createServer). What it lets through by name is signing in,
 *   signing out, the tickets of the live streams, the first setup, and taking a credential or an app's
 *   permission away. No request carries a credential, so a write that reaches its route is answered by
 *   the route (401, 400), and one the mirror refuses by the guard (503 MIRROR_READ_ONLY).
 * @usage cd aimeat && pnpm exec vitest run test/unit/mirror-read-only.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 77, F-11690c49f8).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { createServer as createHttp, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { createServer } from '../../src/server.js';

const dir = mkdtempSync(join(tmpdir(), 'aimeat-mirror-'));
const nodes: Server[] = [];

async function open(nodeType: 'mirror' | 'full'): Promise<string> {
  const config = {
    ...loadConfig().config, nodeId: `${nodeType}-node`, nodeType, storageProvider: 'sqlite', dbUrl: null,
    sqlitePath: join(dir, `${nodeType}.db`),
  } as AimeatConfig;
  const { app } = await createServer(config);
  const server = createHttp(app);
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
  nodes.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
let mirror: string;
let full: string;
beforeAll(async () => { mirror = await open('mirror'); full = await open('full'); });
afterAll(async () => {
  for (const s of nodes) { s.closeAllConnections(); await new Promise(resolve => s.close(resolve)); }
  // The node's store stays open for the timers of its start; Windows then keeps the file.
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* the system's temporary folder is cleaned by the system */ }
});

/** `refused by the mirror`, or the status the route itself answered. */
async function answer(base: string, method: string, path: string): Promise<string> {
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(method === 'GET' ? {} : { body: '{}' }) });
  const body = await res.json().catch(() => null) as { error?: { code?: string } } | null;
  return body?.error?.code === 'MIRROR_READ_ONLY' ? 'refused by the mirror' : String(res.status);
}

const WRITES: Array<[string, string]> = [
  ['PUT', '/v1/secrets/mail'], ['PATCH', '/v1/secrets/mail'], ['POST', '/v1/secrets/mail/approvals'],
  ['PUT', '/v1/upload/some-token'], ['POST', '/v1/upload/some-token/complete'],
  ['POST', '/v1/access/tokens'], ['POST', '/v1/matters'], ['POST', '/v1/matters/m1/act'], ['POST', '/v1/teams/t1/proposals'],
  ['PUT', '/v1/help/me'], ['PUT', '/v1/presence/me'], ['PUT', '/v1/memory/notes'], ['POST', '/v1/secret-shares'],
];
const LET_THROUGH: Array<[string, string]> = [
  ['POST', '/v1/auth/token'], ['POST', '/v1/auth/refresh'], ['POST', '/v1/auth/revoke'], ['POST', '/v1/auth/token/exchange'],
  ['DELETE', '/v1/auth/sessions/s1'], ['DELETE', '/v1/auth/sessions'], ['DELETE', '/v1/access/tokens/t1'], ['DELETE', '/v1/secrets/mail'],
  ['POST', '/v1/app-grants/token'], ['POST', '/v1/app-grants/authorize-consent'], ['DELETE', '/v1/app-grants/g1'],
  ['POST', '/v1/events/ticket'], ['POST', '/v1/ws/ticket'], ['POST', '/v1/setup/init'], ['POST', '/v1/federation/replicate'],
  ['POST', '/v1/secret-shares/s1/revoke'], ['DELETE', '/v1/vault/device-keys/k1'],
];

describe('a mirror node', () => {
  it.each(WRITES)('refuses %s %s, which a full node answers by its route', async (method, path) => {
    expect(await answer(mirror, method, path)).toBe('refused by the mirror');
    expect(await answer(full, method, path)).toMatch(/^\d+$/);
  });

  it.each(LET_THROUGH)('answers %s %s as a full node does', async (method, path) => {
    const there = await answer(mirror, method, path);
    expect(there).toMatch(/^\d+$/);
    expect(there).toBe(await answer(full, method, path));
  });

  it('refuses a write whose path only starts like one it lets through', async () => {
    for (const path of ['/v1/auth/tokenx', '/v1/setup/other', '/v1/access/tokens/t1/x']) {
      expect(await answer(mirror, 'POST', path), path).toBe('refused by the mirror');
    }
  });

  it('answers reads', async () => {
    expect(await answer(mirror, 'GET', '/v1/secrets')).toBe('401');
    expect(await answer(mirror, 'GET', '/v1/health')).toBe('200');
  });
});

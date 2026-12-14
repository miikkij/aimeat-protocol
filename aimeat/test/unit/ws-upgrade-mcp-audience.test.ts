/**
 * @file test/unit/ws-upgrade-mcp-audience.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A WebSocket upgrade (auth/ws-upgrade.ts authenticateUpgrade) refuses a token issued for
 *   this node's MCP endpoint, as a REST route does from 4.0.0 (auth/mcp-token-on-rest.ts; C-6). Such a
 *   token opened the realtime socket and the two tunnels.
 *   - Red before the fix: the MCP-bound token was `verified` on all three socket kinds.
 *   - The use kept: a session token without an audience opens each socket as before.
 *   The token check is stubbed as in ws-upgrade.test.ts; the node's config is registered so the MCP
 *   endpoint is known.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ws-upgrade-mcp-audience.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (C-6).
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import type { IncomingMessage } from 'node:http';

const BASE = 'https://node-a.example';
vi.mock('../../src/auth/jwt.js', () => ({
  verifyJWT: async (t: string) => ({
    sub: 'helper#carol@node-a', owner: 'carol', node: 'node-a', roles: ['agent'], scopes: ['memory:read'], exp: 0,
    ...(t === 'mcp' ? { aud: `${BASE}/v1/mcp` } : {}),
  }),
}));
vi.mock('../../src/auth/middleware.js', () => ({ credentialRevoked: async () => false }));

import { authenticateUpgrade, SOCKET_KINDS } from '../../src/auth/ws-upgrade.js';
import { registerSessionAuth } from '../../src/auth/node-auth.js';
import type { AimeatConfig } from '../../src/config.js';

const upgrade = (token: string): { request: IncomingMessage; url: URL } => ({
  request: { headers: { authorization: `Bearer ${token}` } } as IncomingMessage,
  url: new URL('http://node-a.example/v1/realtime/ws'),
});

beforeAll(() => { registerSessionAuth(null, { nodeId: 'node-a', baseUrl: BASE } as AimeatConfig); });
afterAll(() => { registerSessionAuth(null, null); });

describe('an upgrade with a token issued for the MCP endpoint', () => {
  it('is refused on every socket kind', async () => {
    for (const kind of SOCKET_KINDS) {
      const { request, url } = upgrade('mcp');
      expect(await authenticateUpgrade(request, url, kind, false)).toMatchObject({ outcome: 'refused', status: 401, code: 'INVALID_TOKEN' });
    }
  });

  it('a session token without an audience still opens each socket', async () => {
    for (const kind of SOCKET_KINDS) {
      const { request, url } = upgrade('session');
      expect(await authenticateUpgrade(request, url, kind, false)).toMatchObject({ outcome: 'verified', token: 'session', via: 'header' });
    }
  });
});

/**
 * @file test/unit/mcp-transport-header-redirect.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The headers a server's record carries in transport.headers stay with its own origin
 *   (buildTransport, services/mcp-client/transport.ts). Security review portion 21, F-e833bf1122: those
 *   values are sealed at rest as secrets (transport-secrets.ts), and only the credential's own header
 *   names were dropped on a cross-origin redirect, so a key kept in a transport header went to the host
 *   the redirect named. The same request to the server's own origin still carries it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/mcp-transport-header-redirect.test.ts
 * @version-history
 *   2026-12-16 — Initial (security review portion 21).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import type { AddressInfo, Server } from 'node:net';
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/client';
import { buildTransport } from '../../src/services/mcp-client/transport.js';
import type { McpServerRecord } from '../../src/models/mcp-server-schemas.js';

const portOf = (s: Server): number => (s.address() as AddressInfo).port;

function rowFor(url: string): McpServerRecord {
  const now = new Date().toISOString();
  return {
    id: randomUUID(), slug: 'tenant', title: 'Tenant', description: '',
    ownership: 'owner', ownerGhii: 'alice@node-a', organismId: null, ws: null, createdBy: 'alice@node-a',
    transport: { kind: 'http', url, headers: { 'X-Tenant-Key': 'tenant-secret' } },
    auth: 'none', credential: null, credentialShape: null, expiresAt: null, providerClientId: null,
    callerIdentity: 'node-credential', exposure: 'gateway', toolCache: [], toolCacheHash: '', lastListedAt: null,
    availability: null, allowlist: [], price: null, directory: { listed: false, visibility: 'private', tags: [] },
    enabled: true, status: 'active', lastOkAt: null, lastError: null, createdAt: now, updatedAt: now,
  } as McpServerRecord;
}

/** Connect once and ignore the outcome: the landing server answers no MCP. */
async function tryConnect(row: McpServerRecord): Promise<void> {
  const client = new Client({ name: 'probe', version: '1.0.0' });
  try { await client.connect(buildTransport(row, null)); } catch { /* the landing answers no MCP */ }
  try { await client.close(); } catch { /* already closed */ }
}

describe('transport headers and a redirect', () => {
  const seen: Array<{ host: string | undefined; key: string | undefined }> = [];
  let landing: http.Server;
  let redirector: http.Server;
  const before = process.env.AIMEAT_ALLOW_PRIVATE_EGRESS;

  beforeAll(async () => {
    process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = 'true';
    landing = http.createServer((req, res) => {
      seen.push({ host: req.headers.host, key: req.headers['x-tenant-key'] as string | undefined });
      res.writeHead(404); res.end();
    });
    await new Promise<void>((r) => landing.listen(0, () => r()));
    // 127.0.0.1 and localhost are two origins on one machine. A 302 (safeFetch refuses to resend a
    // body to another host on 307 and 308, so a 302 is the redirect that reaches it, as a GET).
    redirector = http.createServer((_req, res) => {
      res.writeHead(302, { location: `http://localhost:${portOf(landing)}/mcp` });
      res.end();
    });
    await new Promise<void>((r) => redirector.listen(0, '127.0.0.1', () => r()));
  });

  afterAll(async () => {
    if (before === undefined) delete process.env.AIMEAT_ALLOW_PRIVATE_EGRESS;
    else process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = before;
    await new Promise<void>((r) => redirector.close(() => r()));
    await new Promise<void>((r) => landing.close(() => r()));
  });

  it('a transport header does not follow a redirect to another origin', async () => {
    seen.length = 0;
    await tryConnect(rowFor(`http://127.0.0.1:${portOf(redirector)}/mcp`));
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.map(s => s.key)).toEqual(seen.map(() => undefined));
  });

  it('the server\'s own origin still receives it (use kept)', async () => {
    seen.length = 0;
    await tryConnect(rowFor(`http://localhost:${portOf(landing)}/mcp`));
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0].key).toBe('tenant-secret');
  });
});

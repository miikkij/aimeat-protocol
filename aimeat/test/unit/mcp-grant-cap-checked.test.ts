/**
 * @file mcp-grant-cap-checked.test.ts
 * @description The call cap of a grant is checked when it is written, on the REST route
 *   (src/routes/mcp-servers.ts) and in the MCP tool aimeat_mcp_grant_set (src/mcp/mcp-proxy.ts) by one
 *   check, invalidGrantCallCap: a cap with no usable count or window was stored and stopped nothing
 *   (security review portion 66, F-22ca962f85). A refused write leaves the grant that was there. A
 *   correct cap is stored and stops the call past it, and a grant with no cap has none.
 * @usage cd aimeat && pnpm exec vitest run test/unit/mcp-grant-cap-checked.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 66).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { McpServer } from '@modelcontextprotocol/server';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { McpServerRecord } from '../../src/models/mcp-server-schemas.js';
import { mcpServersRouter } from '../../src/routes/mcp-servers.js';
import { registerMcpProxyTools } from '../../src/mcp/mcp-proxy.js';
import { listMcpGrants, resolveMcpAccess } from '../../src/services/mcp-client/grants.js';
import { standingAccount } from '../helpers/standing-account.js';

const NODE = 'test-node-001';
const ALICE = `alice@${NODE}`;
const AGENT = `claude#${ALICE}`;
const SERVER = '3f1c1a52-0d0e-4b6a-9d0a-0a1b2c3d4e5f';
const config = { nodeId: NODE, encryptionKey: 'b'.repeat(64), totpSecretEncryptionKey: null, accountEventWindow: 100 } as unknown as AimeatConfig;

let storage: Storage;
let row: McpServerRecord;
let server: Server;
let base = '';
type ToolAnswer = { isError?: boolean; content: Array<{ text: string }> };
let grantSet: (input: Record<string, unknown>) => Promise<ToolAnswer>;

beforeAll(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  await standingAccount(storage, 'alice');
  const now = new Date().toISOString();
  row = {
    id: SERVER, slug: 'wiki', title: 'Wiki', description: '', ownership: 'owner', ownerGhii: ALICE, organismId: null, ws: null, createdBy: ALICE,
    transport: { kind: 'http', url: 'http://127.0.0.1:9/mcp' }, auth: 'none', credential: null, credentialShape: null, expiresAt: null, providerClientId: null,
    callerIdentity: 'node-credential', exposure: 'gateway', toolCache: [], toolCacheHash: '', lastListedAt: null,
    availability: null, allowlist: [], price: null, directory: { listed: false, visibility: 'private', tags: [] },
    enabled: true, status: 'active', lastOkAt: null, lastError: null, createdAt: now, updatedAt: now,
  } as unknown as McpServerRecord;
  await storage.createMcpServer(row);

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { auth: unknown }).auth = { sub: 'alice', owner: 'alice', node: NODE, roles: ['owner'], scopes: ['mcp:read', 'mcp:use', 'mcp:manage'], exp: 0 };
    next();
  });
  app.use(mcpServersRouter(config, storage));
  await new Promise<void>((done) => { server = app.listen(0, '127.0.0.1', () => done()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const tools = new Map<string, (input: Record<string, unknown>) => Promise<ToolAnswer>>();
  const mcp = { registerTool: (name: string, _def: unknown, run: (input: Record<string, unknown>) => Promise<ToolAnswer>) => { tools.set(name, run); } } as unknown as McpServer;
  registerMcpProxyTools(mcp, storage, config, () => AGENT, ['mcp:manage', 'mcp:use', 'mcp:read']);
  grantSet = tools.get('aimeat_mcp_grant_set')!;
}, 60_000);

afterAll(async () => { await new Promise((done) => { server.close(done); }); });

const put = async (call_cap: unknown) => {
  const res = await fetch(`${base}/v1/mcp-servers/wiki/grants`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ grantee: AGENT, tools: '*', call_cap }),
  });
  const body = (await res.json()) as { error?: { code: string; message: string } };
  return { status: res.status, code: body.error?.code, message: body.error?.message ?? '' };
};
const stored = async () => (await listMcpGrants(storage, ALICE)).find((g) => g.grantee === AGENT)?.callCap;

const BAD: Array<[string, unknown]> = [
  ['no count', { windowHours: 24 }],
  ['a misspelled count', { counts: 3, windowHours: 24 }],
  ['a count below 0', { count: -1, windowHours: 24 }],
  ['a count that is not whole', { count: 1.5, windowHours: 24 }],
  ['a count as text', { count: '3', windowHours: 24 }],
  ['no window', { count: 3 }],
  ['a window of 0', { count: 3, windowHours: 0 }],
  ['a window below 0', { count: 3, windowHours: -24 }],
  ['a window longer than a date can go back', { count: 3, windowHours: 1e12 }],
  ['a list', [3, 24]],
  ['a number', 3],
];

describe('a call cap that would stop nothing', () => {
  for (const [name, cap] of BAD) {
    it(`is refused on REST and in the MCP tool, and the grant that was there stays: ${name}`, async () => {
      expect((await put({ count: 7, windowHours: 24 })).status).toBe(200);
      const rest = await put(cap);
      expect(rest).toMatchObject({ status: 400, code: 'INVALID_INPUT' });
      expect(rest.message).toContain('windowHours');
      const tool = await grantSet({ server: 'wiki', grantee: AGENT, tools: '*', call_cap: cap });
      expect(tool.isError).toBe(true);
      expect(tool.content[0].text).toContain('INVALID_INPUT');
      expect(tool.content[0].text).toContain(rest.message);
      expect(await stored()).toEqual({ count: 7, windowHours: 24 });
    });
  }
});

describe('what stays as it was', () => {
  const access = (tool: string) => resolveMcpAccess({
    storage, owner: ALICE, server: row, grantee: AGENT, tool, scopes: ['mcp:use'], ownerInPerson: false,
  } as unknown as Parameters<typeof resolveMcpAccess>[0]);

  it('a correct cap is stored on both, with a part of an hour as the window', async () => {
    expect((await put({ count: 5, windowHours: 0.5 })).status).toBe(200);
    expect(await stored()).toEqual({ count: 5, windowHours: 0.5 });
    const tool = await grantSet({ server: 'wiki', grantee: AGENT, tools: '*', call_cap: { count: 9, windowHours: 720 } });
    expect(tool.isError).toBeFalsy();
    expect(await stored()).toEqual({ count: 9, windowHours: 720 });
  });

  it('a cap of 0 calls is stored and refuses the call', async () => {
    expect((await put({ count: 0, windowHours: 1 })).status).toBe(200);
    expect(await access('post')).toMatchObject({ allowed: false, code: 'CAP_REACHED' });
  });

  it('a grant with no cap, or with null for it, has none and lets the call through', async () => {
    for (const none of [undefined, null]) {
      expect((await put({ count: 0, windowHours: 1 })).status).toBe(200);
      expect((await put(none)).status).toBe(200);
      expect(await stored()).toBeUndefined();
      expect(await access('post')).toMatchObject({ allowed: true });
    }
  });
});

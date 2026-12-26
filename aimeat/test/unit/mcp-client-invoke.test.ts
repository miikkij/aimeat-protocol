/**
 * @file test/unit/mcp-client-invoke.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The proxy chokepoint against a REAL MCP server, not a mock of one.
 *
 *   A stub of the SDK would prove that our code calls the functions we wrote, which is the one
 *   thing never in doubt. What is in doubt is the handshake, the tool schemas coming back in the
 *   shape we cache, isError surviving the round trip, and a dead server producing a parked row
 *   instead of an exception — and only a real server on a real socket answers those.
 *
 *   The upstream server is built with the SDK's own server half, so the protocol on the wire is the
 *   protocol, and the test moves when the SDK does.
 * @version-history
 *   2026-12-25 — The person who attaches a server has an account, as on a node. No assertion changed.
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   v1.4.1 — 2026-10-18 — Every server listens on a port the system picks, and the unreachable case
 *     uses a port just closed; the fixed 40687 and 40693 to 40697 collided on CI (40693 and 40694 are
 *     also mcp-client-ssrf's).
 *   v1.4.0 — 2026-09-26 — The tool-list ceiling is 2 MB: a list refused past it drops the list stored
 *     before, a 600 KB list (past the old 512 KB) is kept, and an answer past the 16 MB read ceiling
 *     is cut and refused by the same name (secaudit 2026-09 A2-2). The three failed on the old code
 *     first; the oversized server now lists 2.2 MB.
 *   v1.3.0 — 2026-09-24 — Alice's calls say she is the owner in person (`ownerInPerson`), as the door
 *     now tells the chokepoint; a name that matches the server's owner no longer passes alone. Setup
 *     only: every assertion is unchanged.
 *   v1.2.0 — 2026-09-24 — A capability over a remote tool asks the caller's own scopes: an agent
 *     without mcp:use is refused (secaudit 2026-09 f740ecf9bc39).
 *   v1.1.0 — 2026-09-24 — A tool list past the ceiling is refused by name, parks the server and
 *     caches nothing (secaudit 2026-09 A2-2).
 *   v1.0.0 — 2026-09-16 — Phase 1 of the MCP proxy.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import { McpServer } from '@modelcontextprotocol/server';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { McpServerRecord } from '../../src/models/mcp-server-schemas.js';
import {
  callRemoteTool, listRemoteTools, toolCacheHash, statusForRemoteRefusal,
} from '../../src/services/mcp-client/invoke.js';
import { sealMcpCredential } from '../../src/services/mcp-client/credential.js';
import { mcpClientPool } from '../../src/services/mcp-client/internal/pool.js';
import { attachMcpServer } from '../../src/services/mcp-client/registry.js';
import { invokeCapability } from '../../src/services/capabilities/invoke.js';
import type { CapabilityRecord } from '../../src/storage/interface.js';
import { standingAccount } from '../helpers/standing-account.js';

// Loopback egress is gated, and the whole point of this suite is a real socket. RFC1918 and
// link-local stay blocked regardless of this flag, which is what the SSRF suite relies on.
process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = 'true';

// Every server here listens on a port the system picks: fixed ones inside Linux's ephemeral range
// collided on CI, and 40694 was also mcp-client-ssrf's landing port.
let PORT = 0;
const portOf = (s: net.Server): number => (s.address() as AddressInfo).port;
/** A port nothing listens on: the system hands one out and it is closed again at once. */
async function closedPort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
  const port = portOf(s);
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}
// 32 bytes of hex: a real key, so the sealer runs for real rather than being bypassed.
const KEY = 'a'.repeat(64);
const config = { encryptionKey: KEY, totpSecretEncryptionKey: null } as never;

let httpServer: http.Server;
const openTransports = new Map<string, NodeStreamableHTTPServerTransport>();

beforeAll(async () => {
  httpServer = http.createServer(async (req, res) => {
    const sid = req.headers['mcp-session-id'] as string | undefined;
    let transport = sid ? openTransports.get(sid) : undefined;
    if (!transport) {
      // A fresh McpServer per transport: one server instance binds to one transport, the same way
      // src/mcp/index.ts builds one per session.
      const srv = new McpServer({ name: 'upstream', version: '1.0.0' });
      srv.registerTool('echo', { description: 'Repeats its input.', inputSchema: z.object({ text: z.string() }) }, async ({ text }) => ({ content: [{ type: 'text', text: `echo:${text}` }] }));
      srv.registerTool('always_fails', { description: 'Answers isError, the way a tool says no.', inputSchema: z.object({}) }, async () => ({ content: [{ type: 'text', text: 'nope' }], isError: true }));
      const created = new NodeStreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id: string) => openTransports.set(id, created),
      });
      transport = created;
      await srv.connect(created);
    }
    let body: unknown;
    if (req.method === 'POST') {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    }
    await transport.handleRequest(req, res, body);
  });
  await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', () => r()));
  PORT = portOf(httpServer);
});

afterAll(async () => {
  // Close the pool before the socket: exiting under a live SSE stream aborts on Windows.
  await mcpClientPool.closeAll();
  for (const t of openTransports.values()) await t.close();
  await new Promise<void>((r) => httpServer.close(() => r()));
});

function makeRow(over: Partial<McpServerRecord> = {}): McpServerRecord {
  const now = new Date().toISOString();
  return {
    id: randomUUID(), slug: 'upstream', title: 'Upstream', description: '',
    ownership: 'owner', ownerGhii: 'alice@node-a', organismId: null, ws: null,
    createdBy: 'alice@node-a',
    transport: { kind: 'http', url: `http://127.0.0.1:${PORT}/mcp` },
    auth: 'static',
    credential: sealMcpCredential({ shape: 'static', accessToken: 'tok' }, Buffer.from(KEY, 'hex')),
    credentialShape: 'static', expiresAt: null, providerClientId: null,
    callerIdentity: 'node-credential', exposure: 'gateway',
    toolCache: [], toolCacheHash: '', lastListedAt: null,
    availability: null, allowlist: [], price: null,
    directory: { listed: false, visibility: 'private', tags: [] },
    enabled: true, status: 'active', lastOkAt: null, lastError: null,
    createdAt: now, updatedAt: now, ...over,
  };
}

// Every call below is Alice, the account holder in person, on her own server, so each says so with
// `ownerInPerson: true`, as the REST door does through callAuthority.
describe('the MCP proxy chokepoint, against a real server', () => {
  it('lists the far side\'s tools and caches them with a hash', async () => {
    const storage = new SqliteStorage(':memory:');
    const row = makeRow();
    await storage.createMcpServer(row);

    const listed = await listRemoteTools(storage, config, row);
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;

    expect(listed.tools.map((t) => t.name).sort()).toEqual(['always_fails', 'echo']);
    // The upstream schema is stored verbatim: a schema we edited is one that disagrees with the
    // server that will validate the call.
    expect(listed.tools.find((t) => t.name === 'echo')?.inputSchema).toHaveProperty('properties');
    // First list is always a change, because the cached hash starts empty.
    expect(listed.changed).toBe(true);

    const stored = await storage.getMcpServer(row.id);
    expect(stored?.toolCache).toHaveLength(2);
    expect(stored?.toolCacheHash).toBe(toolCacheHash(listed.tools));
    expect(stored?.lastOkAt).not.toBeNull();
  });

  it('reports no change when the same tools come back, so sessions are not woken for nothing', async () => {
    const storage = new SqliteStorage(':memory:');
    const row = makeRow();
    await storage.createMcpServer(row);

    await listRemoteTools(storage, config, row);
    const again = await listRemoteTools(
      storage, config, (await storage.getMcpServer(row.id))!,
    );
    expect(again.ok && again.changed).toBe(false);
  });

  it('proxies a tool call and returns the far side\'s content', async () => {
    const storage = new SqliteStorage(':memory:');
    const row = makeRow();
    await storage.createMcpServer(row);

    const r = await callRemoteTool({
      storage, config, server: row, tool: 'echo', args: { text: 'hello' }, caller: 'alice@node-a', ownerInPerson: true,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.isError).toBe(false);
    expect(JSON.stringify(r.content)).toContain('echo:hello');
  });

  it('keeps a tool saying no separate from the proxy failing', async () => {
    const storage = new SqliteStorage(':memory:');
    const row = makeRow();
    await storage.createMcpServer(row);

    const r = await callRemoteTool({
      storage, config, server: row, tool: 'always_fails', args: {}, caller: 'alice@node-a', ownerInPerson: true,
    });
    // ok: the proxy worked. isError: the TOOL refused. Folding these together would make an
    // upstream "no" indistinguishable from our own machinery breaking.
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.isError).toBe(true);
  });

  it('refuses a switched-off server without touching the network', async () => {
    const storage = new SqliteStorage(':memory:');
    const row = makeRow({ enabled: false });
    await storage.createMcpServer(row);

    const r = await callRemoteTool({
      storage, config, server: row, tool: 'echo', args: { text: 'x' }, caller: 'alice@node-a', ownerInPerson: true,
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.code).toBe('SERVER_DISABLED');
    // The one-gesture stop has to read as a sentence, not a code.
    expect(r.message).toContain('switched off');
  });

  it('parks an unreachable server rather than throwing', async () => {
    const storage = new SqliteStorage(':memory:');
    // A port nothing listens on. Loopback is permitted here, so this is a genuine refused
    // connection and not the SSRF guard answering.
    const dead = await closedPort();
    const row = makeRow({ transport: { kind: 'http', url: `http://127.0.0.1:${dead}/mcp` } });
    await storage.createMcpServer(row);

    const r = await callRemoteTool({
      storage, config, server: row, tool: 'echo', args: { text: 'x' }, caller: 'alice@node-a', ownerInPerson: true,
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.code).toBe('UNREACHABLE');
    // The endpoint must not leak into what a caller is told.
    expect(r.message).not.toContain(String(dead));

    const stored = await storage.getMcpServer(row.id);
    expect(stored?.status).toBe('unreachable');
    // The reason IS kept on the row, for the owner's own panel.
    expect(stored?.lastError).toBeTruthy();
  });

  it('reads a 401 as a credential problem even when its body never says "unauthorized"', async () => {
    // Exactly what an AIMEAT node's own /v1/mcp answers without a token. The words carry neither
    // "401" nor "unauthorized"; only the status does, and the SDK puts the status in `.code`.
    const refuser = http.createServer((_req, res) => {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        jsonrpc: '2.0', id: 0,
        error: { code: -32001, message: 'Authentication required. MCP requires a GHII account.' },
      }));
    });
    await new Promise<void>((r) => refuser.listen(0, '127.0.0.1', () => r()));
    try {
      const storage = new SqliteStorage(':memory:');
      const row = makeRow({ transport: { kind: 'http', url: `http://127.0.0.1:${portOf(refuser)}/mcp` } });
      await storage.createMcpServer(row);

      const r = await callRemoteTool({
        storage, config, server: row, tool: 'echo', args: { text: 'x' }, caller: 'alice@node-a', ownerInPerson: true,
      });
      expect(r.ok).toBe(false);
      if (r.ok) return;
      // Found on 2026-09-16 by attaching a sandbox node to itself: this came back UNREACHABLE, the
      // server was parked as not answering, and the owner was told the address was wrong when it
      // was right and only needed a token.
      expect(r.code).toBe('UPSTREAM_UNAUTHORIZED');
      // needs_reauth is what the panel renders as a button to sign in, rather than as a dead server.
      expect((await storage.getMcpServer(row.id))?.status).toBe('needs_reauth');
    } finally {
      await mcpClientPool.closeAll();
      await new Promise<void>((r) => refuser.close(() => r()));
    }
  });

  it('tells the owner to reconnect when the credential will not open', async () => {
    const storage = new SqliteStorage(':memory:');
    const row = makeRow({ credential: 'aa:bb:cc' });
    await storage.createMcpServer(row);

    const r = await callRemoteTool({
      storage, config, server: row, tool: 'echo', args: { text: 'x' }, caller: 'alice@node-a', ownerInPerson: true,
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.code).toBe('CREDENTIAL_UNREADABLE');
    expect((await storage.getMcpServer(row.id))?.status).toBe('needs_reauth');
  });

  it('answers a node with no encryption key by naming the env var, never by storing plaintext', async () => {
    const storage = new SqliteStorage(':memory:');
    const row = makeRow();
    await storage.createMcpServer(row);

    const r = await callRemoteTool({
      storage,
      config: { encryptionKey: null, totpSecretEncryptionKey: null } as never,
      server: row, tool: 'echo', args: { text: 'x' }, caller: 'alice@node-a', ownerInPerson: true,
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.code).toBe('NO_ENCRYPTION_KEY');
    expect(r.message).toContain('AIMEAT_ENCRYPTION_KEY');
  });

  it('refuses a local process on a node that does not run them, by name', async () => {
    const storage = new SqliteStorage(':memory:');
    const row = makeRow({
      slug: 'unbuilt-stdio',
      transport: { kind: 'stdio', command: 'npx', args: ['some-server'] },
    });
    await storage.createMcpServer(row);

    const r = await callRemoteTool({
      storage, config, server: row, tool: 'echo', args: {}, caller: 'alice@node-a', ownerInPerson: true,
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    // This used to read TRANSPORT_UNSUPPORTED, because the kind was not built at all. It is built
    // now (phase 7) and OFF, which is a different sentence: the `config` here has no stdio
    // settings, and an unanswered question about running a program is a no.
    // mcp-stdio-policy.test.ts holds the three conditions and the near misses.
    expect(r.code).toBe('STDIO_DISABLED');
  });

  it('refuses a peer node this one has no peering with', async () => {
    const storage = new SqliteStorage(':memory:');
    const row = makeRow({
      slug: 'unknown-peer',
      transport: { kind: 'aimeat', peerNodeId: 'peer-node-001' },
    });
    await storage.createMcpServer(row);

    const r = await callRemoteTool({
      storage, config, server: row, tool: 'echo', args: {}, caller: 'alice@node-a', ownerInPerson: true,
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    // This used to read TRANSPORT_UNSUPPORTED, because the kind was not built. It is built now
    // (phase 6), and what refuses the call is the missing PEERING rather than the missing feature,
    // which is a different sentence for the person reading it. mcp-peer-transport.test.ts holds
    // the rest of the peering rules.
    expect(r.code).toBe('PEER_UNKNOWN');
  });
});

describe('a capability over a remote tool, through the real chokepoint', () => {
  // mcp-capability-invoke.test.ts mocks callRemoteTool to test which server is resolved. This one
  // does not, because what is under test is the scope question the chokepoint asks.
  const capability = (): CapabilityRecord => {
    const now = new Date().toISOString();
    return {
      id: randomUUID(), name: 'say-it', summary: 'Says it back.', ownerGhii: 'alice@node-a',
      visibility: 'public', scope: 'local', status: 'active',
      rejectionReason: null, deprecationMessage: null, replacedBy: null,
      source: { type: 'mcp', ref: 'upstream/echo' } as CapabilityRecord['source'],
      authRequired: 'registered', callable: true,
      inputSchema: null, outputSchema: null, exports: null,
      usage: '', whenToUse: '', whenNotToUse: '', examples: [], dependencies: [],
      schemaHash: '', webhookUrl: null, cost: null, trustRequired: null,
      trust: {} as CapabilityRecord['trust'], redactedFields: [], operatorOverride: null,
      stats: { totalInvocations: 0, successCount: 0, errorCount: 0, lastInvokedAt: null, avgResponseMs: 0, lastError: null },
      tags: [], createdAt: now, updatedAt: now,
    };
  };
  const AGENT = 'claude#alice@node-a';

  it('refuses an agent that holds work:request and not mcp:use', async () => {
    const storage = new SqliteStorage(':memory:');
    await storage.createMcpServer(makeRow());

    // Until 2026-09-24 the chokepoint read a missing scope list as mcp:use, and this path passed
    // none, so the far side answered (secaudit 2026-09 f740ecf9bc39).
    await expect(invokeCapability(config, storage as never, capability(), { text: 'x' }, AGENT, '',
      'normal', undefined, { scopes: ['work:request'] })).rejects.toMatchObject({ statusCode: 403, code: 'NOT_GRANTED' });
  });

  it('lets the same agent through once it holds mcp:use, and the owner in person needs no word', async () => {
    const storage = new SqliteStorage(':memory:');
    await storage.createMcpServer(makeRow());

    const agent = await invokeCapability(config, storage as never, capability(), { text: 'agent' }, AGENT, '',
      'normal', undefined, { scopes: ['work:request', 'mcp:use'] });
    expect(JSON.stringify(agent.result)).toContain('echo:agent');
    const owner = await invokeCapability(config, storage as never, capability(), { text: 'owner' }, 'alice@node-a', '',
      'normal', undefined, { scopes: [], ownerInPerson: true });
    expect(JSON.stringify(owner.result)).toContain('echo:owner');
  });
});

describe('a tool list larger than this node keeps', () => {
  // Servers of their own, because the size is the whole point: one tool whose description alone
  // sets the size of the list. Real servers list a hundred tools in 100 to 200 KB, and this node's
  // own list for an agent holding every word measured 436,530 bytes on 2026-09-26.
  let BIG_PORT = 0;
  let MID_PORT = 0;
  let HUGE_PORT = 0;
  const servers: http.Server[] = [];
  const transports: NodeStreamableHTTPServerTransport[] = [];

  /** A server listing one tool with a description of `bytes` bytes; `json` answers without a stream. Answers its port. */
  async function serveOneTool(bytes: number, json = false): Promise<number> {
    const sessions = new Map<string, NodeStreamableHTTPServerTransport>();
    const server = http.createServer(async (req, res) => {
      const sid = req.headers['mcp-session-id'] as string | undefined;
      let transport = sid ? sessions.get(sid) : undefined;
      if (!transport) {
        const srv = new McpServer({ name: 'oversized', version: '1.0.0' });
        srv.registerTool('huge', { description: 'x'.repeat(bytes), inputSchema: z.object({}) }, async () => ({ content: [{ type: 'text', text: 'ok' }] }));
        const created = new NodeStreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (id: string) => sessions.set(id, created),
          enableJsonResponse: json,
        });
        transport = created;
        transports.push(created);
        await srv.connect(created);
      }
      let body: unknown;
      if (req.method === 'POST') {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      }
      await transport.handleRequest(req, res, body);
    });
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    return portOf(server);
  }

  beforeAll(async () => {
    BIG_PORT = await serveOneTool(2200 * 1024);
    MID_PORT = await serveOneTool(600 * 1024);
    // Past what this node reads of one answer at all, and answered as plain JSON, which the SDK
    // reads with response.json().
    HUGE_PORT = await serveOneTool(17 * 1024 * 1024, true);
  });

  afterAll(async () => {
    await mcpClientPool.closeAll();
    for (const t of transports) await t.close();
    for (const s of servers) await new Promise<void>((r) => s.close(() => r()));
  });

  it('is refused by name, parks the server with the reason, and stores nothing', async () => {
    const storage = new SqliteStorage(':memory:');
    const row = makeRow({ slug: 'oversized', transport: { kind: 'http', url: `http://127.0.0.1:${BIG_PORT}/mcp` } });
    await storage.createMcpServer(row);

    const listed = await listRemoteTools(storage, config, row);
    // Until 2026-09-24 this was ok, and the whole list was cached and served to every caller
    // (secaudit 2026-09 A2-2).
    expect(listed.ok).toBe(false);
    if (listed.ok) return;
    expect(listed.code).toBe('TOOL_LIST_TOO_LARGE');
    expect(statusForRemoteRefusal(listed.code)).toBe(502);

    const stored = await storage.getMcpServer(row.id);
    expect(stored?.toolCache).toEqual([]);
    expect(stored?.toolCacheHash).toBe('');
    // Parked with the sentence the owner's panel shows, as the other failed looks are.
    expect(stored?.status).toBe('unreachable');
    expect(stored?.lastError).toBe(listed.message);
    expect(listed.message).toContain('oversized');
  });

  it('refuses the attach by that name, not as a server that did not answer', async () => {
    const storage = new SqliteStorage(':memory:');
    await standingAccount(storage, 'alice');
    const r = await attachMcpServer({
      storage, config, ownerGhii: 'alice@node-a', createdBy: 'alice@node-a',
      slug: 'oversized', title: 'Oversized', transport: { kind: 'http', url: `http://127.0.0.1:${BIG_PORT}/mcp` },
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.code).toBe('TOOL_LIST_TOO_LARGE');
  });

  // A server whose list grew past the ceiling was refused, and its list from before went on being
  // served from the cache until somebody detached it (secaudit 2026-09 A2-2).
  it('drops the list it stored before, so no door serves an older copy of it', async () => {
    const storage = new SqliteStorage(':memory:');
    const row = makeRow({ slug: 'grew', transport: { kind: 'http', url: `http://127.0.0.1:${BIG_PORT}/mcp` } });
    await storage.createMcpServer(row);
    await storage.setMcpServerToolCache(row.id, [{ name: 'old', description: 'From before it grew.', inputSchema: {} }], 'h-old');

    const listed = await listRemoteTools(storage, config, row);
    expect(listed.ok ? 'ok' : listed.code).toBe('TOOL_LIST_TOO_LARGE');
    const stored = await storage.getMcpServer(row.id);
    expect(stored?.toolCache).toEqual([]);
    expect(stored?.toolCacheHash).toBe('');
  });

  // A peer AIMEAT node is a server this node attaches, and its list for an agent holding every word
  // was 83% of the 512 KB ceiling this replaced; about 60 more tools would have refused it.
  it('keeps a list the size of this node\'s own and well past it', async () => {
    const storage = new SqliteStorage(':memory:');
    const row = makeRow({ slug: 'peerlike', transport: { kind: 'http', url: `http://127.0.0.1:${MID_PORT}/mcp` } });
    await storage.createMcpServer(row);
    const listed = await listRemoteTools(storage, config, row);
    expect(listed.ok ? 'ok' : listed.code).toBe('ok');
    expect((await storage.getMcpServer(row.id))?.toolCache.map((t) => t.name)).toEqual(['huge']);
  });

  // The read itself has a ceiling: an answer past it is cut while it arrives, and the list is
  // refused by the same name, whatever the server sent.
  it('stops reading an answer past what this node reads at once, and refuses the list by the same name', async () => {
    const storage = new SqliteStorage(':memory:');
    const row = makeRow({ slug: 'endless', transport: { kind: 'http', url: `http://127.0.0.1:${HUGE_PORT}/mcp` } });
    await storage.createMcpServer(row);
    const listed = await listRemoteTools(storage, config, row);
    expect(listed.ok).toBe(false);
    if (listed.ok) return;
    expect(listed.code).toBe('TOOL_LIST_TOO_LARGE');
    expect(listed.message).toMatch(/16 MB/);
    expect((await storage.getMcpServer(row.id))?.toolCache).toEqual([]);
  });
});

describe('the status a refusal answers with', () => {
  it('says who has to act, and blames the far side only when it failed', () => {
    // Every door answered 502 for every refusal until 2026-09-16, which told an agent refused by its
    // own owner's grant that the server was broken.
    expect(statusForRemoteRefusal('NOT_GRANTED')).toBe(403);
    expect(statusForRemoteRefusal('SERVER_DISABLED')).toBe(403);
    expect(statusForRemoteRefusal('PRICE_UNSUPPORTED')).toBe(402);
    for (const c of ['NO_ENCRYPTION_KEY', 'CREDENTIAL_UNREADABLE', 'TRANSPORT_UNSUPPORTED',
      'STDIO_DISABLED', 'STDIO_NOT_ALLOWED', 'PEER_UNKNOWN', 'PEER_NOT_ROUTABLE'] as const) {
      expect(statusForRemoteRefusal(c), c).toBe(503);
    }
    for (const c of ['UNREACHABLE', 'UPSTREAM_UNAUTHORIZED', 'TOOL_FAILED'] as const) {
      expect(statusForRemoteRefusal(c), c).toBe(502);
    }
  });
});

describe('the tool-cache hash', () => {
  const tool = (name: string, description: string) => ({
    name, description, inputSchema: { type: 'object' as const },
  });

  it('ignores order, because a reordered list changed nothing a client can do', () => {
    expect(toolCacheHash([tool('a', 'x'), tool('b', 'y')]))
      .toBe(toolCacheHash([tool('b', 'y'), tool('a', 'x')]));
  });

  it('ignores a reworded description, so a full stop does not wake every session', () => {
    expect(toolCacheHash([tool('a', 'Does a thing')]))
      .toBe(toolCacheHash([tool('a', 'Does a thing.')]));
  });

  it('moves when a tool appears', () => {
    expect(toolCacheHash([tool('a', 'x')])).not.toBe(toolCacheHash([tool('a', 'x'), tool('b', 'y')]));
  });

  it('moves when a schema changes, because that DOES change how a client must call', () => {
    expect(toolCacheHash([{ name: 'a', description: 'x', inputSchema: { type: 'object' } }]))
      .not.toBe(toolCacheHash([
        { name: 'a', description: 'x', inputSchema: { type: 'object', required: ['q'] } },
      ]));
  });
});

/**
 * @file test/unit/discovery-own-tools-and-servers.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two own-scope answers of the directory that decided apart from the listing they mirror
 *   (security review portion 70, coherence C1 and C4).
 *
 *   C1. "What tools do my apps have" was answered from the node-wide public list, which stops at 500
 *   tools of all accounts together in key order, so the tools of an account whose apps sort after a
 *   large account's were missing. The other owner listings read the owner's own manifests
 *   (ownPublicManifests, 2026-12-14); the source now does too.
 *
 *   C4. The servers an owner attached were listed to every principal of the owner, where GET
 *   /v1/mcp-servers asks mcp:read or mcp:use. The source now asks the same.
 * @usage AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/discovery-own-tools-and-servers.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 70, C1 and C4).
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { McpServerRecord } from '../../src/models/mcp-server-schemas.js';
import type { DiscoveryContext } from '../../src/services/discovery/types.js';
import { createAppToolsSource } from '../../src/services/discovery/internal/sources/app-tools-source.js';
import { createRemoteMcpSource } from '../../src/services/discovery/internal/sources/remote-mcp-source.js';

const NODE = 'aimeat-local-001-dev';
const config = { nodeId: NODE, baseUrl: 'http://localhost:40050' } as unknown as AimeatConfig;
const now = new Date().toISOString();

const caller = (owner: string, over: Partial<DiscoveryContext['caller']> = {}): DiscoveryContext['caller'] => ({
  ownerName: owner, sub: `${owner}@${NODE}`, gaii: `${owner}@${NODE}`, isOwnerSession: true, isApp: false, isEcosystem: false, scopes: ['*'], ...over,
});
const ctx = (c: DiscoveryContext['caller'], scope: DiscoveryContext['scope'] = 'own', limit = 100): DiscoveryContext => ({
  caller: c, scope, filters: { limit }, nodeId: NODE,
} as unknown as DiscoveryContext);

async function manifest(storage: Storage, owner: string, appId: string, tools: number): Promise<void> {
  await storage.setMemory({
    key: `apps.${appId}.tools`, ownerGaii: `${owner}@${NODE}`, visibility: 'public', tags: [],
    value: { version: 1, tools: Array.from({ length: tools }, (_, i) => ({ name: `t${i}`, description: `Tool ${i} of ${appId}`, action_id: `ext:x:t${i}` })) },
    ttlHours: null, version: 1, createdAt: now, updatedAt: now,
  } as MemoryRecord);
}

describe('C1: the own scope names every tool of the caller\'s own apps', () => {
  it('an account whose apps sort after 500 tools of another account finds its tool', async () => {
    const storage = new SqliteStorage(':memory:') as unknown as Storage;
    // aaa's three apps sort first and hold 501 tools; zzz has one app with one tool.
    await manifest(storage, 'aaa', 'a1.html', 200);
    await manifest(storage, 'aaa', 'a2.html', 200);
    await manifest(storage, 'aaa', 'a3.html', 101);
    await manifest(storage, 'zzz', 'z.html', 1);
    const src = createAppToolsSource(storage, config);
    const ids = async (owner: string, limit = 100) => { const c = ctx(caller(owner), 'own', limit); return (await src.enumerate(c)).map(h => src.toEntry(h, c).id); };
    expect(await ids('zzz')).toEqual(['zzz/z.html#t0']);
    // aaa's own listing is its own tools, up to the asked limit.
    const mine = await ids('aaa');
    expect(mine).toHaveLength(100);
    expect(mine.every(id => id.startsWith('aaa/'))).toBe(true);
    // The public scope keeps the node-wide list.
    const c = ctx(caller('zzz'), 'public');
    expect((await src.enumerate(c)).length).toBe(100);
  });
});

function server(over: Partial<McpServerRecord> = {}): McpServerRecord {
  return {
    id: randomUUID(), slug: 'ledger', title: 'Ledger', description: '',
    ownership: 'owner', ownerGhii: `alice@${NODE}`, organismId: null, ws: null, createdBy: `alice@${NODE}`,
    transport: { kind: 'http', url: 'https://ledger.example/mcp' },
    auth: 'none', credential: null, credentialShape: null, expiresAt: null, providerClientId: null,
    callerIdentity: 'node-credential', exposure: 'gateway',
    toolCache: [{ name: 'list_accounts', description: 'Lists the accounts.', inputSchema: { type: 'object' } }],
    toolCacheHash: 'h', lastListedAt: now, availability: null, allowlist: [], price: null,
    directory: { listed: false, visibility: 'private', tags: [] },
    enabled: true, status: 'active', lastOkAt: now, lastError: null, createdAt: now, updatedAt: now, ...over,
  };
}

describe('C4: the attached servers of the own scope', () => {
  const agent = (scopes: string[]) => caller('alice', { isOwnerSession: false, gaii: `claude#alice@${NODE}`, sub: `claude#alice@${NODE}`, scopes });
  const eco = (scopes: string[]) => caller('alice', { isOwnerSession: false, isEcosystem: true, gaii: `eco:drum-news#alice@${NODE}`, sub: `eco:drum-news#alice@${NODE}`, scopes });
  const found = async (storage: SqliteStorage, c: DiscoveryContext['caller']) => {
    const src = createRemoteMcpSource(storage, config);
    const cx = ctx(c);
    return (await src.enumerate(cx)).map(h => src.toEntry(h, cx).id);
  };

  it('an agent or an ecosystem app without mcp:read or mcp:use learns nothing of them', async () => {
    const storage = new SqliteStorage(':memory:');
    await storage.createMcpServer(server());
    expect(await found(storage, agent(['memory:read']))).toEqual([]);
    expect(await found(storage, eco(['memory:read']))).toEqual([]);
    // The server is still there for its owner.
    expect(await found(storage, caller('alice'))).toEqual(['ledger__list_accounts']);
  });

  it('the owner in person and an agent with mcp:read or mcp:use find the tools, as GET /v1/mcp-servers lists them', async () => {
    const storage = new SqliteStorage(':memory:');
    await storage.createMcpServer(server());
    expect(await found(storage, caller('alice', { scopes: [] }))).toEqual(['ledger__list_accounts']);
    expect(await found(storage, agent(['mcp:use']))).toEqual(['ledger__list_accounts']);
    expect(await found(storage, agent(['mcp:read']))).toEqual(['ledger__list_accounts']);
  });
});

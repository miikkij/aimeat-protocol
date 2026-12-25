/**
 * @file test/unit/knowledge-package-reach.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which copy of a knowledge package a caller reads, on a real SQLite store behind the
 *   knowledge router and the MCP knowledge tools (decisions 1 and 2 of 2026-12-13).
 *   Decision 1: an owner's agent reads the owner's package by the owner-scope rule aimeat_knowledge_list
 *   uses, on REST (GET /v1/knowledge/:id, export, reputation, links) and on MCP alike. Red before: the
 *   tool answered the package and the routes 404.
 *   Decision 2: a package belongs to the account holding the first copy of its key; another account's
 *   younger copy at a private package's key is never served as the package. Red before: a third account
 *   read the younger public copy as the package.
 *   Each has a use-kept test: the owner reads and shares their package; an agent without
 *   memory:read-as-owner still reads nothing its owner keeps private; a public first copy stays readable.
 * @usage cd aimeat && pnpm exec vitest run test/unit/knowledge-package-reach.test.ts
 * @version-history
 *   2026-12-25 — The caller's own copy comes before another account's older public one.
 *   v1.0.0 — 2026-12-13 — Initial (decisions 1 and 2 of 2026-12-13).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { McpServer } from '@modelcontextprotocol/server';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { knowledgeRouter } from '../../src/routes/knowledge.js';
import { catalogueRouter } from '../../src/routes/catalogue.js';
import { registerKnowledgeTools } from '../../src/mcp/knowledge.js';
import { sharedKnowledgeFor } from '../../src/services/knowledge/shared.js';
import { clearCache } from '../../src/services/cache.js';

const N = 'n';
const ALICE = `alice@${N}`;
const BOB = `bob@${N}`;
const AGENT = `claude#alice@${N}`;
const READ = ['memory:read'];
const AUTHS: Record<string, unknown> = {
  alice: { sub: 'alice', owner: 'alice', roles: ['owner'] },
  bob: { sub: 'bob', owner: 'bob', roles: ['owner'] },
  carol: { sub: 'carol', owner: 'carol', roles: ['owner'] },
  agent: { sub: AGENT, owner: 'alice', roles: ['agent'], scopes: READ },
};

type Tool = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;

/** A fake McpServer that keeps each tool's handler, so a test calls it the way the SDK would. */
function fakeMcp(): { mcp: McpServer; tools: Map<string, Tool> } {
  const tools = new Map<string, Tool>();
  const mcp = {
    registerTool: (...args: unknown[]) => { tools.set(args[0] as string, args[args.length - 1] as Tool); },
    registerResource: () => undefined,
  } as unknown as McpServer;
  return { mcp, tools };
}

function rec(ownerGaii: string, key: string, value: unknown, visibility: MemoryRecord['visibility'], tags: string[] = [], createdAt?: string): MemoryRecord {
  const at = createdAt ?? new Date().toISOString();
  return { key, ownerGaii, value, visibility, tags, ttlHours: null, version: 1, createdAt: at, updatedAt: at };
}

const pkg = (over: Record<string, unknown> = {}) => ({
  type: 'knowledge-package', name: 'Field notes', version: '1.0.0', author: 'x', content_type: 'research',
  tags: ['notes'], language: 'en', synthesis: { level: 'original', description: 'notes' },
  sharing: { catalog_listed: false, allow_clone: false, toll_morsels: 0 },
  entries: [{ key: 'e1', title: 'e1', visibility: 'private' }],
  ...over,
});

describe('which copy of a knowledge package a caller reads (decisions 1 and 2 of 2026-12-13)', () => {
  let storage: SqliteStorage;
  let config: AimeatConfig;
  let server: http.Server;
  let base: string;

  beforeEach(async () => {
    clearCache();
    storage = new SqliteStorage(':memory:');
    config = { ...loadConfig().config, nodeId: N, publishGate: 'off' };
    const now = new Date().toISOString();
    for (const name of ['alice', 'bob', 'carol']) {
      await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now });
    }
    await storage.createAgent({ name: 'claude', owner: 'alice', gaii: AGENT, capabilities: [], publicKey: 'pk', trustScore: 50, morselBalance: 0, createdAt: now, lastSeen: now } as never);
    const app = express();
    app.use(express.json({ limit: '5mb' }));
    app.use((req, _res, next) => {
      const who = req.headers['x-test-as'] as string | undefined;
      if (who && AUTHS[who]) req.auth = AUTHS[who] as never;
      next();
    });
    app.use(knowledgeRouter(config, storage));
    app.use(catalogueRouter(config, storage));
    server = http.createServer(app);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await new Promise<void>(r => server.close(() => r()));
    storage.close();
  });

  const call = async (method: string, path: string, as: string | null, body?: unknown): Promise<{ status: number; body: any }> => {
    const res = await fetch(`${base}${path}`, {
      method, headers: { ...(as ? { 'x-test-as': as } : {}), 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() };
  };
  const importAs = async (as: string, over: Record<string, unknown> = {}) => {
    const out = await call('POST', '/v1/knowledge/import', as, { package: pkg(over), entry_data: { e1: { t: 'entry text' } } });
    expect(out.status).toBe(201);
    return out.body.data.package_id as string;
  };
  /** The four package reads of GET /v1/knowledge/:id and its siblings, as status codes. */
  const restReads = async (id: string, as: string) => Promise.all(
    ['', '/export', '/reputation', '/links'].map(async s => (await call('GET', `/v1/knowledge/${id}${s}`, as)).status),
  );
  const mcpTools = (scopes: string[] = READ) => {
    const { mcp, tools } = fakeMcp();
    registerKnowledgeTools(mcp, storage, config, () => AGENT, () => undefined, () => undefined, scopes);
    return tools;
  };

  describe('decision 1: the owner\'s agent reads the owner\'s package on REST as on MCP', () => {
    it('a package the owner imported in person answers the owner\'s agent on every REST read', async () => {
      const id = await importAs('alice');
      // The default audience stores the manifest at `owner`, which every agent of the owner reads.
      expect((await storage.getMemory(ALICE, `packages/${id}/manifest`))?.visibility).toBe('owner');
      const get = await mcpTools().get('aimeat_knowledge_get')!({ package_id: id });
      expect(get.isError).toBeFalsy();
      expect(await restReads(id, 'agent')).toEqual([200, 200, 200, 200]);
      const links = await mcpTools().get('aimeat_knowledge_links')!({ package_id: id });
      expect(links.isError).toBeFalsy();
    });

    it('use kept: the owner in person reads and shares their package', async () => {
      const id = await importAs('alice');
      expect(await restReads(id, 'alice')).toEqual([200, 200, 200, 200]);
      const shared = await call('PATCH', `/v1/knowledge/${id}/sharing`, 'alice', { catalog_listed: true });
      expect(shared.status).toBe(200);
      expect(await restReads(id, 'carol')).toEqual([200, 200, 200, 200]);
    });

    it('use kept: a package the owner keeps private stays out of the agent\'s reach on both surfaces, and memory:read-as-owner opens it', async () => {
      const id = await importAs('alice');
      await storage.setMemory({ ...(await storage.getMemory(ALICE, `packages/${id}/manifest`))!, visibility: 'private' });
      expect(await restReads(id, 'agent')).toEqual([404, 404, 404, 404]);
      const get = await mcpTools().get('aimeat_knowledge_get')!({ package_id: id });
      expect(get.isError).toBe(true);
      expect(get.content[0].text).toContain('memory:read-as-owner');
      const all = await mcpTools([...READ, 'memory:read-as-owner']).get('aimeat_knowledge_get')!({ package_id: id });
      expect(all.isError).toBeFalsy();
    });
  });

  describe('decision 2: a package address belongs to its first holder', () => {
    /** alice's private package, and bob's younger public record at its key. */
    const plantYoungerCopy = async () => {
      const id = await importAs('alice');
      const later = new Date(Date.now() + 60_000).toISOString();
      await storage.setMemory(rec(BOB, `packages/${id}/manifest`, pkg({ name: 'DECOY', sharing: { catalog_listed: true, allow_clone: true, toll_morsels: 0 } }), 'public', ['knowledge-package'], later));
      return id;
    };

    it('another account\'s younger public copy at a private package\'s key is not served as the package', async () => {
      const id = await plantYoungerCopy();
      expect(await restReads(id, 'carol')).toEqual([404, 404, 404, 404]);
      expect((await call('POST', `/v1/knowledge/${id}/clone`, 'carol', {})).status).toBe(404);
    });

    it('another account\'s younger copy shared with the node\'s members is not listed as a shared package', async () => {
      const id = await importAs('alice');
      const later = new Date(Date.now() + 60_000).toISOString();
      await storage.setMemory(rec(BOB, `packages/${id}/manifest`, pkg({ name: 'DECOY', sharing: { catalog_listed: false, allow_clone: false, toll_morsels: 0, audience: 'members' } }), 'members', ['knowledge-package'], later));
      const listed = await sharedKnowledgeFor({ storage, config }, AUTHS.carol as never, 'carol');
      expect(listed.map(m => m.key)).not.toContain(`packages/${id}/manifest`);
      expect((await call('GET', `/v1/knowledge/${id}`, 'carol')).status).toBe(404);
    });

    /** The package ids GET /v1/catalogue/knowledge lists to `as`, with each row's name. */
    const catalogue = async (as: string | null) => {
      clearCache();
      const out = await call('GET', '/v1/catalogue/knowledge?limit=50', as);
      expect(out.status).toBe(200);
      return (out.body.data.packages as Array<{ package_id: string; name: string }>).map(p => `${p.package_id}:${p.name}`);
    };

    it('the public catalogue does not list another account\'s younger public copy at a private package\'s key', async () => {
      const id = await plantYoungerCopy();
      expect((await catalogue('carol')).filter(row => row.startsWith(`${id}:`))).toEqual([]);
      expect((await catalogue(null)).filter(row => row.startsWith(`${id}:`))).toEqual([]);
    });

    it('use kept: the public catalogue lists a public package once, as its first holder wrote it', async () => {
      const id = await importAs('alice', { sharing: { catalog_listed: true, allow_clone: true, toll_morsels: 0 } });
      expect((await catalogue(null)).filter(row => row.startsWith(`${id}:`))).toEqual([`${id}:Field notes`]);
      const later = new Date(Date.now() + 60_000).toISOString();
      await storage.setMemory(rec(BOB, `packages/${id}/manifest`, pkg({ name: 'DECOY', sharing: { catalog_listed: true, allow_clone: true, toll_morsels: 0 } }), 'public', ['knowledge-package'], later));
      expect((await catalogue(null)).filter(row => row.startsWith(`${id}:`))).toEqual([`${id}:Field notes`]);
    });

    it('use kept: the first holder reads its own package, and the writer of the younger copy reads its own record', async () => {
      const id = await plantYoungerCopy();
      const mine = await call('GET', `/v1/knowledge/${id}`, 'alice');
      expect(mine.status).toBe(200);
      expect(mine.body.data.manifest.name).toBe('Field notes');
      const agent = await call('GET', `/v1/knowledge/${id}`, 'agent');
      expect(agent.body.data.manifest.name).toBe('Field notes');
      expect((await call('GET', `/v1/knowledge/${id}`, 'bob')).body.data.manifest.name).toBe('DECOY');
    });

    it('use kept: a public first copy answers every account, never the younger copy', async () => {
      const id = await importAs('alice', { sharing: { catalog_listed: true, allow_clone: true, toll_morsels: 0 }, entries: [{ key: 'e1', title: 'e1', visibility: 'public' }] });
      const later = new Date(Date.now() + 60_000).toISOString();
      await storage.setMemory(rec(BOB, `packages/${id}/manifest`, pkg({ name: 'DECOY', sharing: { catalog_listed: true, allow_clone: true, toll_morsels: 0 } }), 'public', ['knowledge-package'], later));
      const read = await call('GET', `/v1/knowledge/${id}`, 'carol');
      expect(read.status).toBe(200);
      expect(read.body.data.manifest.name).toBe('Field notes');
      expect((await call('POST', `/v1/knowledge/${id}/clone`, 'carol', {})).status).toBe(201);
    });
  });

  describe('the caller\'s own copy comes before another account\'s older public one', () => {
    const KEY = (id: string) => `packages/${id}/manifest`;
    const listed = { sharing: { catalog_listed: true, allow_clone: true, toll_morsels: 0 }, entries: [{ key: 'e1', title: 'e1', visibility: 'public' }] };
    /** bob's public package, and a younger copy at its key held by `holder`. */
    const withCopyOf = async (holder: string, visibility: MemoryRecord['visibility']) => {
      const id = await importAs('bob', listed);
      const later = new Date(Date.now() + 60_000).toISOString();
      await storage.setMemory(rec(holder, KEY(id), pkg({ name: 'Mine' }), visibility, ['knowledge-package'], later));
      return id;
    };
    const nameFor = async (id: string, as: string | null) => (await call('GET', `/v1/knowledge/${id}`, as)).body.data?.manifest?.name;

    it('the person and their agent read their own copy; everybody else the first one', async () => {
      const id = await withCopyOf(ALICE, 'owner');
      expect(await nameFor(id, 'alice')).toBe('Mine');
      expect(await nameFor(id, 'agent')).toBe('Mine');
      expect(await nameFor(id, 'bob')).toBe('Field notes');
      expect(await nameFor(id, 'carol')).toBe('Field notes');
      expect(await nameFor(id, null)).toBe('Field notes');
    });

    it('the export and MCP answer the same copy as the read', async () => {
      const id = await withCopyOf(ALICE, 'owner');
      expect((await call('GET', `/v1/knowledge/${id}/export`, 'alice')).body.package.name).toBe('Mine');
      const got = await mcpTools().get('aimeat_knowledge_get')!({ package_id: id });
      expect(got.content[0].text).toContain('Mine');
      expect(got.content[0].text).not.toContain('Field notes');
    });

    it('a copy the account keeps from its agent does not hide the first one from that agent', async () => {
      const id = await withCopyOf(ALICE, 'private');
      expect(await nameFor(id, 'alice')).toBe('Mine');
      expect(await nameFor(id, 'agent')).toBe('Field notes');
    });

    it('use kept: a caller that holds no copy, and a clone, take the first one', async () => {
      const id = await withCopyOf(ALICE, 'owner');
      expect(await restReads(id, 'carol')).toEqual([200, 200, 200, 200]);
      const clone = await call('POST', `/v1/knowledge/${id}/clone`, 'alice', {});
      expect(clone.status).toBe(201);
      expect(await nameFor(clone.body.data.cloned_package_id, 'alice')).toBe('Field notes');
    });
  });
});

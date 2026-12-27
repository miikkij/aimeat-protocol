/**
 * @file test/unit/usage-watch-open-routes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What stays open while a step of the usage watch holds (services/usage-watch-record/open-routes.ts),
 *   asked through the request guard as a request asks it. A limited account reads, exports and erases, and
 *   gets the same answer for a tool and for the route that tool calls: every tool of the catalogue is
 *   called here and the two are compared, so a new tool or route that reads by POST cannot be on one
 *   surface only. A route whose last segment is a name the caller chooses is not a read by that name. A
 *   blocked network keeps the sign-in and nothing that shows or changes content, and every route it
 *   keeps is also open on a node that shows its content to its own accounts only.
 * @version-history
 *   v1.0.1 — 2026-12-25 — The steps receive setAgentStopped (services/usage-watch/steps.ts).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 49, F-08ef677591, F-321ad9ae7a).
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import type { Request, Response } from 'express';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { usageWatchGuard } from '../../src/middleware/usage-watch-guard.js';
import { isOpenRoute } from '../../src/middleware/content-access-gate.js';
import { setAgentStopped } from '../../src/services/agent/stop.js';
import { openApiDocument } from '../../src/services/node-docs/openapi-file.js';
import { getAimeatToolDefinition } from '../../src/tool-catalog/definitions.js';
import { CONNECT_CLI_TOOLS } from '../../src/tool-dispatch/index.js';
import { SPA_PAGE_PATHS } from '../../src/data/spa-page-paths.js';
import { isSignInRoute, READS_BY_POST, toolOnlyReads } from '../../src/services/usage-watch-record/open-routes.js';
import { configureEnforce, isReadingRequest } from '../../src/services/usage-watch-record/steps-enforce.js';
import { configureSteps, takeStep } from '../../src/services/usage-watch/steps.js';
import { stopStepsSync, writeSteps } from '../../src/services/usage-watch-record/steps-store.js';

const NODE = 'uwo-node';
let storage: Storage;
let config: AimeatConfig;

const contractPaths = () => openApiDocument<{ paths: Record<string, Record<string, unknown>> }>()?.paths ?? {};

/** What the guard answers:`open`, or the code it refuses with. */
async function asked(method: string, path: string, who: 'alice' | 'bob' | 'nobody' = 'alice', body?: unknown): Promise<string> {
  let out = '';
  const res = { status: () => res, json: (b: { error?: { code: string } }) => { out = b.error?.code ?? '?'; return res; } };
  const auth = who === 'nobody' ? undefined : { sub: `${who}@${NODE}`, owner: who, roles: ['owner'], anonymous: false };
  usageWatchGuard(NODE)({ method, path, body, ip: '198.51.100.7', auth } as unknown as Request, res as unknown as Response, () => { out = 'open'; });
  return out;
}

beforeAll(() => setThisNodeId(NODE));
beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, usageWatchMode: 'live', usageWatchParts: '' };
  const at = new Date().toISOString();
  for (const name of ['alice', 'bob']) await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
  configureEnforce(config);
  configureSteps(config, storage, setAgentStopped);
  stopStepsSync();
  for (const s of [{ kind: 'suspend' as const, target: { account: `alice@${NODE}` } }, { kind: 'block_source' as const, target: { source: '198.51.100.0/24' } }]) {
    const r = await takeStep({ ...s, reason: 'test', hours: 1, by: `oper@${NODE}`, via: 'operator', hold: true });
    if (!r.ok) throw new Error(r.message);
  }
});
afterEach(async () => { await writeSteps(storage, NODE, () => []); });

describe('a limited account', () => {
  it('reads by POST where the question is a body', async () => {
    for (const p of ['/v1/help/find', '/v1/connections/c1/read/mail', '/v1/contacts/resolve', '/v1/docsign/validate', '/v1/Help/Find/']) {
      expect([p, await asked('POST', p)]).toEqual([p, 'open']);
    }
  });
  it('has only routes of the contract on the list of reads by POST', () => {
    const shape = (p: string) => p.replace(/\{[^}]+\}|:[a-z]+/g, '*');
    const posts = new Set(Object.entries(contractPaths()).filter(([, ops]) => 'post' in ops).map(([p]) => shape(p)));
    // usage-watch-steps.test.ts holds the memory search open, and no route has that path today.
    expect(READS_BY_POST.filter(p => !posts.has(shape(p)))).toEqual(['/v1/memory/search']);
  });
  it('keeps its export, the erasure of the account, its appeal, its notifications and its own steps', async () => {
    for (const [m, p] of [['POST', '/v1/owners/alice/exports'], ['DELETE', '/v1/owners/alice'], ['POST', '/v1/organisms/o1/approvals-export'],
      ['DELETE', '/v1/organisms/o1/approvals-export/current'], ['POST', '/v1/flags/f1/appeal'], ['DELETE', '/v1/notifications'],
      ['POST', '/v1/notifications/n1/read'], ['POST', '/v1/usage-watch/mine/uws-1/review'], ['POST', '/v1/auth/refresh'], ['POST', '/v1/ghii/password/reset']]) {
      expect([m, p, await asked(m, p)]).toEqual([m, p, 'open']);
    }
  });
  it('writes nothing, also where the last segment is a word of reading', async () => {
    for (const [m, p] of [['POST', '/v1/memory'], ['PUT', '/v1/memory/search'], ['DELETE', '/v1/memory/read'], ['PUT', '/v1/memory/x/query'],
      ['POST', '/v1/apps/alice/preview'], ['POST', '/v1/boards/b1/search'], ['POST', '/v1/organisms/o1/workspaces/w1/read'],
      ['POST', '/v1/notifications'], ['PUT', '/v1/ghii/me/secret-host-ask'], ['PUT', '/v1/ghii/cors'], ['DELETE', '/v1/owners/alice/agents']]) {
      expect([m, p, await asked(m, p)]).toEqual([m, p, 'ACCOUNT_LIMITED']);
    }
  });
  it('is asked by the tool a forwarded call carries', async () => {
    expect(await asked('POST', '/v1/federation/forward', 'alice', { tool: 'aimeat_memory_read' })).toBe('open');
    expect(await asked('POST', '/v1/federation/forward', 'alice', { tool: 'aimeat_memory_write' })).toBe('ACCOUNT_LIMITED');
    expect(await asked('POST', '/v1/federation/forward')).toBe('ACCOUNT_LIMITED');
  });
  it('is one account: another account on the same network writes', async () => {
    expect(await asked('POST', '/v1/memory', 'bob')).toBe('open');
  });
});

describe('a blocked network', () => {
  it('keeps the sign-in of a person and of an agent', async () => {
    for (const [m, p] of [['GET', '/'], ['GET', '/v1/admin/ui'], ['GET', '/v1/libs/aimeat-auth.js'], ['POST', '/v1/ghii/login'], ['POST', '/v1/ghii/totp/verify'],
      ['POST', '/v1/ghii/magic-link'], ['POST', '/v1/auth/refresh'], ['POST', '/v1/agents/device-authorize'], ['POST', '/v1/agents/device-token'], ['POST', '/v1/mcp/token'], ['POST', '/v1/agents/v2/token']]) {
      expect([m, p, await asked(m, p, 'nobody')]).toEqual([m, p, 'open']);
    }
  });
  it('reads and registers nothing without a sign-in', async () => {
    for (const [m, p] of [['GET', '/v1/catalogue/agents'], ['GET', '/v1/apps'], ['POST', '/v1/ghii'], ['POST', '/v1/owners'], ['POST', '/v1/auth/anonymous'], ['POST', '/v1/auth/Anonymous/'],
      ['POST', '/v1/mcp/register'], ['POST', '/v1/mcp'], ['POST', '/v1/memory/search']]) {
      expect([m, p, await asked(m, p, 'nobody')]).toEqual([m, p, 'SOURCE_BLOCKED']);
    }
  });
  it('lets a person who signed in through', async () => {
    expect(await asked('GET', '/v1/catalogue/agents', 'bob')).toBe('open');
  });
  it('keeps no route that a node with signed-in content only closes', () => {
    const wrong: string[] = [];
    let seen = 0;
    const all = [...Object.entries(contractPaths()).flatMap(([p, ops]) => Object.keys(ops).map(m => [m.toUpperCase(), p.replace(/\{[^}]+\}/g, 'x')])), ...SPA_PAGE_PATHS.map(p => ['GET', p])];
    for (const [m, p] of all) {
      if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(m) || !isSignInRoute(m, p)) continue;
      seen++;
      if (!isOpenRoute(m, p)) wrong.push(`${m} ${p}`);
    }
    expect(wrong).toEqual([]);
    expect(seen).toBeGreaterThan(30);
  });
});

/** A value of the kind an input field takes. */
function sample(field: { zod?: { def?: { entries?: Record<string, unknown>; innerType?: { def?: { entries?: Record<string, unknown> } } } }; enum?: unknown[]; type?: string }, key: string): unknown {
  const entries = field.zod?.def?.entries ?? field.zod?.def?.innerType?.def?.entries;
  if (entries) return Object.values(entries)[0];
  if (field.enum) return field.enum[0];
  switch (field.type) {
    case 'number': return 1;
    case 'boolean': return true;
    case 'array': return ['x'];
    case 'object': return { a: 'x' };
    default: return /ghii|gaii/.test(key) ? 'alice@n' : 'x';
  }
}

describe('a tool and the route it calls', () => {
  it('get the same answer for a limited account', async () => {
    const wrong: string[] = [];
    let compared = 0;
    for (const tool of CONNECT_CLI_TOOLS) {
      const def = getAimeatToolDefinition(tool.name);
      if (!def) continue;
      const fields = Object.entries(def.input) as Array<[string, Parameters<typeof sample>[0] & { required?: boolean }]>;
      const calls = new Map<string, boolean>();
      for (const chosen of [fields.filter(([, f]) => f.required), fields]) {
        const answer = { ok: true, status: 200, data: {}, body: {} };
        const client = new Proxy({}, { get: (_o, k: string) => (k === 'then' ? undefined : async (path: string, body?: unknown) => {
          const method = ({ get: 'GET', post: 'POST', put: 'PUT', patch: 'PATCH', delete: 'DELETE', del: 'DELETE' } as Record<string, string>)[k];
          if (method) calls.set(`${method} ${String(path).split('?')[0]}`, isReadingRequest(method, String(path).split('?')[0], body));
          return answer;
        }) });
        try {
          await tool.handler({ client, config: { node_url: 'https://n.test', agent: 'a', owner: 'alice' }, agentPath: 'a' } as never, Object.fromEntries(chosen.map(([k, f]) => [k, sample(f, k)])) as never);
        } catch { /* silent: a handler that needs a real answer or a file has made its first call already */ }
      }
      if (!calls.size) continue;
      compared++;
      const shut = [...calls].filter(([, open]) => !open).map(([c]) => c);
      const changes = [...calls.keys()].some(c => !c.startsWith('GET '));
      if (toolOnlyReads(tool.name) && shut.length) wrong.push(`${tool.name} is open over MCP, and refused as ${shut.join(', ')}`);
      if (!toolOnlyReads(tool.name) && changes && !shut.length) wrong.push(`${tool.name} is refused over MCP, and open as ${[...calls.keys()].join(', ')}`);
    }
    expect(wrong).toEqual([]);
    expect(compared).toBeGreaterThan(200);
  });
  it('that changes the members of a board is not a read', () => {
    expect(toolOnlyReads('aimeat_board_members')).toBe(false);
    expect(toolOnlyReads('aimeat_board_read')).toBe(true);
  });
});

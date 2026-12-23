/**
 * @file test/unit/usage-read-during-write.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A call is in every read of the usage calls also while the write buffer is being
 *   stored: it is then neither in the buffer nor in the database, and the operator's calls, the usage
 *   report, the gateway's total and a grant's call cap missed it for that time.
 * @usage cd aimeat && pnpm exec vitest run test/unit/usage-read-during-write.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 49).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, UsageCallRecord } from '../../src/storage/interface.js';
import type { McpServerRecord } from '../../src/models/mcp-server-schemas.js';
import { putMcpGrant, resolveMcpAccess } from '../../src/services/mcp-client/grants.js';
import { nodeProxiedCalls } from '../../src/services/mcp-client/gateway-view.js';
import { readUsageCalls } from '../../src/services/usage/calls-read.js';
import { queryUsageRollupLive } from '../../src/services/usage/usage-read.js';
import { flushUsageBuffer, initUsageBuffer, recordUsageCall, resetUsageBuffer, shutdownUsageBuffer } from '../../src/services/usage/usage-buffer.js';

const OWNER = 'alice@test-node';
const AGENT = 'claude#alice@test-node';
const TOOL = 'tracker/create_issue';
let real: SqliteStorage;
let storage: Storage;
/** The write of the buffer waits here, before (`hold: 'before'`) or after the rows are stored. */
let hold: 'before' | 'after' = 'before';
let open: () => void;
let gate: Promise<void>;

beforeEach(() => {
  real = new SqliteStorage(':memory:');
  gate = new Promise<void>((r) => { open = r; });
  storage = new Proxy(real as unknown as Storage, {
    get(t, p) {
      const v = Reflect.get(t, p) as unknown;
      if (typeof v !== 'function') return v;
      const bound = v.bind(t) as (...a: unknown[]) => unknown;
      if (p !== 'appendUsageCall') return bound;
      return async (rows: UsageCallRecord[]) => {
        if (hold === 'before') await gate;
        await bound(rows);
        if (hold === 'after') await gate;
      };
    },
  });
  resetUsageBuffer();
  initUsageBuffer(storage, 60_000);
});
afterEach(async () => { open(); await shutdownUsageBuffer(); real.close(); });

/** One call whose write is in progress, the read started beside it, and the write let through after. */
async function besideWrite<T>(read: () => Promise<T>, when: typeof hold = 'before'): Promise<T> {
  hold = when;
  recordUsageCall({ ownerGhii: OWNER, actorGaii: AGENT, actorKind: 'agent', surface: 'mcp-remote', coordinate: TOOL });
  const write = flushUsageBuffer();
  const answer = read();
  setTimeout(open, 50);
  const [got] = await Promise.all([answer, write]);
  return got;
}
const calls = (rows: Array<{ calls: number }>) => rows.reduce((n, r) => n + r.calls, 0);
const report = () => queryUsageRollupLive(storage, { cut: 'call.owner', ownerGhii: OWNER }, 'call');

describe.each(['before', 'after'] as const)('a call whose write is in progress (%s the rows are stored)', (when) => {
  it('is in the calls an operator reads, once', async () => {
    const rows = await besideWrite(() => readUsageCalls(storage, { ownerGhii: OWNER }), when);
    expect(rows.map((r) => r.coordinate)).toEqual([TOOL]);
  });

  it('is in the usage report, once', async () => {
    const during = calls(await besideWrite(report, when));
    expect(during).toBe(1);
    expect(calls(await report())).toBe(1);
  });

  it('is in the gateway\'s total, once', async () => {
    expect((await besideWrite(() => nodeProxiedCalls(storage), when)).view.total).toBe(1);
  });

  it('counts against a grant\'s call cap', async () => {
    const server = { slug: 'tracker', ownerGhii: OWNER } as unknown as McpServerRecord;
    await putMcpGrant(storage, {
      type: 'aimeat:McpGrant', ownerGhii: OWNER, server: 'tracker', grantee: AGENT, tools: '*', expires: null,
      grantedBy: OWNER, grantedAt: new Date().toISOString(), callCap: { count: 1, windowHours: 1 },
    });
    const access = () => resolveMcpAccess({ storage, server, grantee: AGENT, tool: 'create_issue', scopes: ['mcp:use'] });
    expect((await access()).allowed).toBe(true);
    expect(await besideWrite(access, when)).toMatchObject({ allowed: false, code: 'CAP_REACHED' });
  });
});

describe('a call with no write beside it', () => {
  it('is read from the buffer, then from the database, once each time', async () => {
    recordUsageCall({ ownerGhii: OWNER, actorGaii: AGENT, actorKind: 'agent', surface: 'mcp-remote', coordinate: TOOL });
    expect(await readUsageCalls(storage, { ownerGhii: OWNER })).toHaveLength(1);
    open();
    await flushUsageBuffer();
    expect(await readUsageCalls(storage, { ownerGhii: OWNER })).toHaveLength(1);
    expect((await nodeProxiedCalls(storage)).view.total).toBe(1);
  });
});

/**
 * @file test/unit/home-agents-proposals-shown.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What GET /v1/home/agents (services/home/agents.ts) and GET /v1/home/waiting
 *   (services/home/waiting.ts) say of a waiting proposal, on the real SQLite store: the schedule its
 *   approval makes and every permission its approval gives, the same list
 *   GET /v1/agents/v2/agent-proposals gives, so a row can show both before the press. The two answers read
 *   the account once, whatever the number of proposals.
 * @usage cd aimeat && pnpm exec vitest run test/unit/home-agents-proposals-shown.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { proposeAgent, approvalPreview } from '../../src/services/agent/proposals.js';
import { readHomeAgents } from '../../src/services/home/agents.js';
import { homeWaitingFor, WAITING_SOURCES } from '../../src/services/home/waiting.js';
import { callerFromAuth } from '../../src/services/caller-context.js';

const NODE = 'aimeat-home-proposals';
let storage: Storage;
let config: AimeatConfig;

beforeEach(async () => {
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' };
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
});

const helper = { sub: `helper#alice@${NODE}`, owner: 'alice', roles: ['agent'], scopes: ['memory:read', 'memory:write'] };
const propose = async (extra: Record<string, unknown>) => {
  const out = await proposeAgent({ config, storage }, helper, {
    name: 'tidy', purpose: 'Keeps the shared notes in order.', scopes: ['memory:read'], ...extra,
  });
  if (!out.ok) throw new Error(out.message);
  return out.proposal;
};

describe('a waiting proposal on the home', () => {
  it('carries the schedule its approval would make', async () => {
    await propose({ schedule: '* * * * *' });
    const [row] = (await readHomeAgents({ config, storage }, 'alice', 5)).proposals;
    expect(row).toMatchObject({ name: 'tidy', schedule: '* * * * *' });
  });

  it('says null when the proposal names no schedule', async () => {
    await propose({});
    const [row] = (await readHomeAgents({ config, storage }, 'alice', 5)).proposals;
    expect(row).toMatchObject({ schedule: null });
  });

  it('carries every permission its approval would give, the crew runtime\'s included', async () => {
    const p = await propose({});
    const [row] = (await readHomeAgents({ config, storage }, 'alice', 5)).proposals;
    const preview = await approvalPreview({ config, storage }, 'alice', p.scopes);
    expect(preview.holds).toContain('memory:write');
    expect(row).toMatchObject({ holds: preview.holds, place_default: preview.place_default, beyond_place: preview.beyond_place });
  });
});

/** The proposal rows of the waiting list, read by alice in person. */
const waitingRows = async (store: Storage = storage) => {
  const alice = callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }, NODE, store);
  const sources = WAITING_SOURCES.filter((s) => s.kind === 'agent_proposal');
  return (await homeWaitingFor({ storage: store, config }, alice, { sources, limit: 50 })).items;
};

describe('a waiting proposal on "Waiting for you"', () => {
  it('carries the schedule and every permission its approval would give', async () => {
    const p = await propose({ schedule: '0 7 * * 1-5' });
    const preview = await approvalPreview({ config, storage }, 'alice', p.scopes);
    const [row] = await waitingRows();
    expect(row).toMatchObject({ id: p.id, schedule: '0 7 * * 1-5', holds: preview.holds, place_default: false, beyond_place: [] });
    expect(row.holds).toContain('memory:write');
  });

  it('gives each proposal its own permissions', async () => {
    await propose({ name: 'reader', scopes: ['memory:read'] });
    await propose({ name: 'writer', scopes: ['memory:write'] });
    const rows = await waitingRows();
    for (const row of rows) {
      const { holds } = await approvalPreview({ config, storage }, 'alice', [row.subject === 'reader' ? 'memory:read' : 'memory:write']);
      expect(row.holds).toEqual(holds);
    }
    expect(rows).toHaveLength(2);
  });
});

describe('the reads of the two answers', () => {
  /** How many storage calls one read makes. */
  const callsOf = async (read: (store: Storage) => Promise<unknown>) => {
    let calls = 0;
    const counted = new Proxy(storage as object, {
      get: (target, key) => {
        const v = Reflect.get(target, key);
        return typeof v === 'function' ? (...args: unknown[]) => { calls++; return v.apply(target, args); } : v;
      },
    }) as Storage;
    await read(counted);
    return calls;
  };

  it.each([
    ['GET /v1/home/waiting', (store: Storage) => waitingRows(store)],
    ['GET /v1/home/agents', (store: Storage) => readHomeAgents({ config, storage: store }, 'alice', 5)],
  ])('%s makes the same number for twelve proposals as for two', async (_name, read) => {
    for (let i = 0; i < 2; i++) await propose({ name: `tidy-${i}` });
    const two = await callsOf(read);
    for (let i = 2; i < 12; i++) await propose({ name: `tidy-${i}` });
    expect(await callsOf(read)).toBe(two);
  });
});

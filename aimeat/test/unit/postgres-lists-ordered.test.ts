/**
 * @file test/unit/postgres-lists-ordered.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A list the storage answers has an order of its own. PostgreSQL promises none for a query
 *   that asks for none: it reads the rows as they lie in the table, and a row that is written again lies
 *   in another place. An agent's row is written each time the agent calls, so a list of agents came back
 *   in another order from one read to the next.
 *     - The agents, the boards and the members keep their order when the first row is written again.
 *     - Every `list…` method of the PostgreSQL provider asks for an order.
 *   Runs SQLite always and PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && DATABASE_URL=postgresql://… pnpm exec vitest run test/unit/postgres-lists-ordered.test.ts
 * @version-history
 *   2026-12-27 — Initial, with the fix.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { AgentRecord, BoardRecord, OrganismMembershipRecord, Storage } from '../../src/storage/interface.js';

requirePostgresWhenAsked('postgres-lists-ordered');
const PG_URL = process.env.DATABASE_URL ?? '';
const RUN = randomUUID().slice(0, 8);
const at = (i: number): string => new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString();
const names = ['c', 'a', 'b'].map(n => `${n}${RUN}`);
const gaiis = names.map(n => `${n}#alice@lists`);
const org = `org-${RUN}`;

describe.each(['sqlite', ...(PG_URL ? ['postgres-kysely'] : [])])('%s: a row written again keeps its place in a list', (provider) => {
  let storage: Storage;
  beforeAll(async () => {
    storage = await createStorage(provider === 'sqlite' ? { provider: 'sqlite', sqlitePath: ':memory:' } : { provider: 'postgres-kysely', dbUrl: PG_URL });
  }, 60_000);
  afterAll(async () => {
    for (const g of gaiis) await storage.deleteAgent(g);
    for (const n of names) await storage.deleteBoard(`board-${n}`);
    for (const n of names) await storage.deleteMembership(`member-${n}`);
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  });

  it('agents', async () => {
    for (const [i, name] of names.entries()) {
      await storage.createAgent({
        gaii: gaiis[i]!, name, owner: 'alice', capabilities: [], publicKey: '', trustScore: 50, morselBalance: 0,
        createdAt: at(i), lastSeen: at(i), mode: 'interactive', defaultScopes: [],
      } as unknown as AgentRecord);
    }
    await storage.updateAgent(gaiis[0]!, { lastSeen: at(60) });
    expect((await storage.listAgents()).map(a => a.gaii).filter(g => gaiis.includes(g))).toEqual(gaiis);
  });

  it('boards', async () => {
    for (const [i, name] of names.entries()) {
      await storage.createBoard({ id: `board-${name}`, name, visibility: 'public', ownerGaii: `alice${RUN}@lists`, allowedGaiis: [], createdAt: at(i) } as unknown as BoardRecord);
    }
    await storage.updateBoardVisibility(`board-${names[0]}`, 'private');
    expect((await storage.listBoards({ ownerGaii: `alice${RUN}@lists` })).map(b => b.id)).toEqual(names.map(n => `board-${n}`));
  });

  it('members', async () => {
    for (const [i, name] of names.entries()) {
      await storage.createMembership({ id: `member-${name}`, organismId: org, ghii: `${name}@lists`, role: 'member', status: 'active', joinedAt: at(i) } as unknown as OrganismMembershipRecord);
    }
    await storage.updateMembership(`member-${names[0]}`, { role: 'admin' });
    expect((await storage.listMembers(org)).map(m => m.id)).toEqual(names.map(n => `member-${n}`));
  });
});

/** Methods whose query has its order elsewhere, each with the place. An entry that is no longer needed fails. */
const ORDERED_ELSEWHERE: Record<string, string> = {
  listAllMemory: 'windowAll', listAllMemoryMeta: 'windowAll', listAllMemoryByKeyShape: 'keyShapeWhere, in the same file',
  listMemory: 'applyList', listMemoryMeta: 'applyList', listMemoryForOwners: 'applyList', listMemoryMetaForOwners: 'applyList',
};

it('every list method of the PostgreSQL provider that runs a query asks for an order or sorts', () => {
  const dir = new URL('../../src/storage/providers/postgres-kysely/methods/', import.meta.url);
  const without: string[] = [];
  let seen = 0;
  for (const file of readdirSync(dir).filter(f => f.endsWith('.ts'))) {
    const source = readFileSync(new URL(file, dir), 'utf8').replace(/\r\n/g, '\n');
    for (const m of source.matchAll(/^ {2}async (list[A-Za-z]+)\([\s\S]*?^ {2}\},?$/gm)) {
      if (!m[0].includes('.execute(')) continue;
      seen += 1;
      if (!/orderBy|order by|\.sort\(/i.test(m[0])) without.push(m[1]!);
    }
  }
  expect(seen).toBeGreaterThan(100);
  expect(without.sort()).toEqual(Object.keys(ORDERED_ELSEWHERE).sort());
});

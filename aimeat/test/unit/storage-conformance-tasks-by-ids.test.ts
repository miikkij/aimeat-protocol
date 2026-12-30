/**
 * @file test/unit/storage-conformance-tasks-by-ids.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description getAgentTasksByIds answers what getAgentTask answers for each id, on both providers: the
 *   tasks that exist, each once, and nothing for an empty list. SQLite always; Postgres when
 *   DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/storage-conformance-tasks-by-ids.test.ts
 *   (with DATABASE_URL=postgresql://… for the Postgres half)
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V3-3).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { AgentTaskRecord, Storage } from '../../src/storage/interface.js';

const PG_URL = process.env.DATABASE_URL ?? '';
const REQUIRE_POSTGRES = process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES === 'true';
const RUN = randomUUID().slice(0, 8);
const provs: Storage[] = [];
const ids = [1, 2, 3].map(n => `tbi-${RUN}-${n}`);

beforeAll(async () => {
  if (REQUIRE_POSTGRES && !PG_URL) throw new Error('Postgres conformance requires DATABASE_URL.');
  provs.push(await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }));
  if (PG_URL) provs.push(await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }));
  else console.warn('[conformance] DATABASE_URL not set — the Postgres half is skipped, sqlite still runs');
}, 60_000);

afterAll(async () => {
  for (const storage of provs) {
    for (const id of ids) await storage.deleteAgentTask(id);
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  }
});

describe.each([0, 1])('getAgentTasksByIds, provider %i', (i) => {
  it('returns the tasks getAgentTask returns, each once, and leaves out an id without one', async () => {
    const storage = provs[i];
    if (!storage) return;
    for (const id of ids) {
      const at = new Date().toISOString();
      await storage.createAgentTask({
        id, agentGaii: `worker#alice${RUN}@tbi-node`, ownerGaii: `alice${RUN}@tbi-node`, title: id, description: '', scope: [], rules: [],
        verification: { userExpects: '', technicalChecks: [] }, todos: [], status: 'queued', createdAt: at, updatedAt: at,
      } as AgentTaskRecord);
    }
    const many = await storage.getAgentTasksByIds([ids[0]!, ids[2]!, ids[0]!, `none-${RUN}`, '我能吞下玻璃', "' OR 1=1 --"]);
    expect(many.map(t => t.id).sort()).toEqual([ids[0], ids[2]]);
    for (const t of many) expect(t).toEqual(await storage.getAgentTask(t.id));
    expect(await storage.getAgentTasksByIds([])).toEqual([]);
    expect(await storage.getAgentTasksByIds([...Array.from({ length: 1000 }, (_, n) => `none-${RUN}-${n}`), ids[1]!])).toHaveLength(1);
  });
});

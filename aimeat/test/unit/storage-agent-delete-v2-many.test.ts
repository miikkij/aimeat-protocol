/**
 * @file test/unit/storage-agent-delete-v2-many.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description deleteAgent on both providers succeeds for an agent that was assigned more Agent v2
 *   tasks than one PostgreSQL statement can bind as parameters (65535). Every AG-UI run and every
 *   A2A message/send creates one v2 task, and the node does not delete them on their TTL.
 * @usage cd aimeat && AIMEAT_CONFORMANCE_REQUIRE_POSTGRES=true node --env-file=.env.test.postgres-kysely ./node_modules/vitest/vitest.mjs run test/unit/storage-agent-delete-v2-many.test.ts
 * @version-history
 *   2026-12-13 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { sql, type Kysely } from 'kysely';
import type Database from 'better-sqlite3';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';

requirePostgresWhenAsked('storage-agent-delete-v2-many');

const SQLITE_PATH = `./test/.agent-delete-v2-many-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const COUNT = 70_000;

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];

beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) {
    const storage = await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL });
    // What an earlier run of this file left in the worktree's own test database.
    const db = (storage as unknown as { rootDb: Kysely<unknown> }).rootDb;
    await sql`DELETE FROM "AgentV2Task" WHERE "owner" LIKE 'alicedm%'`.execute(db);
    await sql`DELETE FROM "Agent" WHERE "owner" LIKE 'alicedm%'`.execute(db);
    provs.push({ name: 'postgres-kysely', storage });
  }
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* scratch file */ } }
  }
});

describe('deleteAgent with many assigned v2 tasks', () => {
  it('on every provider', async () => {
    for (const { name, storage } of provs) {
      const run = `dm${process.pid}x${Date.now().toString(36)}${name.slice(0, 2)}`;
      const owner = `alice${run}`;
      const node = 'test-node';
      const person = `${owner}@${node}`;
      const worker = `worker#${owner}@${node}`;
      const now = new Date(Date.now() - 60_000).toISOString();
      await storage.createAgent({ name: 'worker', owner, gaii: worker, publicKey: 'pk', trustScore: 50,
        morselBalance: 0, capabilities: [], createdAt: now, lastSeen: now } as never);

      if (name === 'sqlite') {
        const db = (storage as unknown as { db: Database.Database }).db;
        db.prepare(
          `WITH RECURSIVE g(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM g WHERE n < ?)
           INSERT INTO agent_v2_tasks (taskId, status, contextId, owner, createdBy, assignedTo, createdAt, lastUpdatedAt)
           SELECT ? || '-' || n, 'completed', ? || '-' || n, ?, ?, ?, ?, ? FROM g`,
        ).run(COUNT, run, run, owner, person, worker, now, now);
      } else {
        const db = (storage as unknown as { rootDb: Kysely<unknown> }).rootDb;
        await sql`INSERT INTO "AgentV2Task" ("taskId", "status", "contextId", "owner", "createdBy", "assignedTo", "createdAt", "lastUpdatedAt")
          SELECT ${run} || '-' || g, 'completed', ${run} || '-' || g, ${owner}, ${person}, ${worker}, ${now}, ${now}
          FROM generate_series(1, ${COUNT}) g`.execute(db);
      }

      let outcome: string;
      try {
        outcome = String(await storage.deleteAgent(worker));
      } catch (err) {
        outcome = `threw: ${String(err).slice(0, 300)}`;
      }
      // The tasks go by account first, so the agent's own delete below binds no task id and the
      // database is left clean whatever the assertions say.
      const remaining = (await storage.listAgentV2Tasks(owner, { assignedTo: worker, limit: 5 })).length;
      const agentLeft = await storage.getAgent(worker);
      await storage.deleteAgentV2TasksByOwner(owner);
      await storage.deleteAgent(worker).catch(() => false);

      expect(outcome, `${name}: deleteAgent of an agent with ${COUNT} assigned v2 tasks`).toBe('true');
      expect(agentLeft, `${name}: the agent row is gone`).toBeNull();
      expect(remaining, name).toBe(0);
    }
  }, 300_000);
});

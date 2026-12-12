/**
 * @file test/unit/storage-agent-task-end.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description endAgentTaskUnlessEnded on both providers: it ends a task that has not ended (queued,
 *   active, paused) in one statement and answers true, and leaves a done, failed or declined task as it
 *   is and answers false, so a task its agent completed keeps its result when the node ends it at the
 *   same moment (a goal that ended, a stuck work; goals-work.ts endTasks, goals-sweep.ts returnStuck).
 *
 *   Postgres is optional, as in storage-overview-activity.test.ts: without DATABASE_URL the SQLite arm
 *   runs alone and says so; with AIMEAT_CONFORMANCE_REQUIRE_POSTGRES=true a missing URL fails the file.
 * @usage cd aimeat && pnpm exec vitest run test/unit/storage-agent-task-end.test.ts
 * @version-history
 *   2026-12-12 — Initial (wish-tavoitteen-teht-v-n-p-tt-minen-ei-kumoa-juuri-valmistunutta-).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, AgentTaskRecord } from '../../src/storage/interface.js';

requirePostgresWhenAsked('storage-agent-task-end');

const SQLITE_PATH = `./test/.agent-task-end-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const RUN = `te${process.pid}x${Date.now().toString(36)}`;

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];

beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) {
    try {
      provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
    } catch (err) {
      console.warn(`[agent-task-end] postgres unavailable, sqlite only: ${String(err)}`);
    }
  } else {
    console.warn('[agent-task-end] DATABASE_URL not set: postgres arm skipped, sqlite still runs');
  }
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) {
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  }
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

function task(id: string, status: AgentTaskRecord['status']): AgentTaskRecord {
  const now = new Date(Date.now() - 60_000).toISOString();
  return {
    id, agentGaii: `worker#alice${RUN}@test-node`, ownerGaii: `alice${RUN}@test-node`, title: id, description: '',
    scope: [], rules: [], verification: { userExpects: '', technicalChecks: [] }, todos: [], status,
    createdAt: now, updatedAt: now,
  };
}

describe('endAgentTaskUnlessEnded', () => {
  it('ends a task that has not ended, and answers true', async () => {
    for (const { name, storage } of provs) {
      for (const status of ['queued', 'active', 'paused'] as const) {
        const id = `${RUN}-${name}-${status}`;
        await storage.createAgentTask(task(id, status));
        const at = new Date().toISOString();
        expect(await storage.endAgentTaskUnlessEnded(id, 'failed', at), `${name} ${status}`).toBe(true);
        const after = await storage.getAgentTask(id);
        expect(after?.status, `${name} ${status}`).toBe('failed');
        expect(Date.parse(after!.updatedAt), `${name} ${status}`).toBe(Date.parse(at));
      }
    }
  });

  it('leaves a task that ended as it is, and answers false', async () => {
    for (const { name, storage } of provs) {
      for (const status of ['done', 'failed', 'declined'] as const) {
        const id = `${RUN}-${name}-ended-${status}`;
        await storage.createAgentTask(task(id, status));
        expect(await storage.endAgentTaskUnlessEnded(id, 'failed', new Date().toISOString()), `${name} ${status}`).toBe(false);
        expect((await storage.getAgentTask(id))?.status, `${name} ${status}`).toBe(status);
      }
    }
  });

  it('answers false for a task that does not exist', async () => {
    for (const { name, storage } of provs) {
      expect(await storage.endAgentTaskUnlessEnded(`${RUN}-${name}-missing`, 'failed', new Date().toISOString()), name).toBe(false);
    }
  });
});

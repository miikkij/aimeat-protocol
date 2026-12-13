/**
 * @file test/unit/storage-agent-delete-v2.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description deleteAgent on both providers clears the agent's Agent v2 rows by the rule in
 *   providers/sqlite/repos/agent-v2-erasure.ts: its push targets and the targets bound to its tasks
 *   go, the tasks assigned to it go, the turns sent to it go; an open task it asked another principal
 *   for is cancelled and stays, a turn it sent stays, and a sibling's rows are not touched. Before
 *   2026-12-13 all of these stayed, so a new agent of the same name received the old one's push
 *   targets and open tasks.
 *
 *   Postgres is optional, as in storage-agent-task-end.test.ts: without DATABASE_URL the SQLite arm
 *   runs alone and says so; with AIMEAT_CONFORMANCE_REQUIRE_POSTGRES=true a missing URL fails the file.
 * @usage cd aimeat && pnpm exec vitest run test/unit/storage-agent-delete-v2.test.ts
 * @version-history
 *   2026-12-13 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, AgentV2TaskRecord, AgentV2TaskStatus } from '../../src/storage/interface.js';

requirePostgresWhenAsked('storage-agent-delete-v2');

const SQLITE_PATH = `./test/.agent-delete-v2-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];

beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) {
    try {
      provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
    } catch (err) {
      console.warn(`[agent-delete-v2] postgres unavailable, sqlite only: ${String(err)}`);
    }
  } else {
    console.warn('[agent-delete-v2] DATABASE_URL not set: postgres arm skipped, sqlite still runs');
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

describe('deleteAgent clears the agent\'s Agent v2 rows', () => {
  it('on every provider', async () => {
    for (const { name, storage } of provs) {
      const run = `dv${process.pid}x${Date.now().toString(36)}${name.slice(0, 2)}`;
      const owner = `alice${run}`;
      const node = 'test-node';
      const person = `${owner}@${node}`;
      const worker = `worker#${owner}@${node}`;
      const sibling = `sibling#${owner}@${node}`;
      const now = new Date(Date.now() - 60_000).toISOString();
      for (const [n, g] of [['worker', worker], ['sibling', sibling]]) {
        await storage.createAgent({ name: n, owner, gaii: g, publicKey: 'pk', trustScore: 50,
          morselBalance: 0, capabilities: [], createdAt: now, lastSeen: now } as never);
      }
      const task = (id: string, createdBy: string, assignedTo: string, status: AgentV2TaskStatus): AgentV2TaskRecord => ({
        taskId: `${run}-${id}`, status, statusMessage: null, contextId: `${run}-${id}`, owner, createdBy, assignedTo,
        input: [{ kind: 'text', text: id }], result: null, error: null, createdAt: now, lastUpdatedAt: now,
        startedAt: null, completedAt: status === 'completed' ? now : null, ttlMs: null, pollIntervalMs: null, metadata: null,
      });
      await storage.createAgentV2Task(task('toWorkerOpen', person, worker, 'working'));
      await storage.createAgentV2Task(task('toWorkerDone', person, worker, 'completed'));
      await storage.createAgentV2Task(task('fromWorkerOpen', worker, sibling, 'working'));
      await storage.createAgentV2Task(task('fromWorkerDone', worker, sibling, 'completed'));
      await storage.createAgentV2Task(task('siblingsOwn', person, sibling, 'working'));
      const msg = (id: string, from: string, to: string) => storage.createAgentV2Message({
        messageId: `${run}-${id}`, role: 'user', parts: [{ kind: 'text', text: id }], contextId: run, taskId: null,
        from, to, owner, createdAt: now, metadata: null,
      } as never);
      await msg('toWorker', person, worker);
      await msg('fromWorker', worker, person);
      await msg('toSibling', person, sibling);
      const push = (id: string, principal: string, taskId: string | null) => storage.upsertAgentV2PushConfig({
        id: `${run}-${id}`, principal, taskId, owner, url: `https://example.test/${id}`, token: 'tok', authSchemes: [],
        authCredentials: null, createdAt: now, updatedAt: now, lastSuccessAt: null, lastFailureAt: null, failCount: 0, disabledAt: null,
      });
      await push('worker', worker, null);
      await push('personOnWorkerTask', person, `${run}-toWorkerOpen`);
      await push('sibling', sibling, null);

      expect(await storage.deleteAgent(worker), name).toBe(true);

      const tasks = await storage.listAgentV2Tasks(owner, { limit: 50 });
      const byId = new Map(tasks.map(t => [t.taskId.slice(run.length + 1), t]));
      expect(byId.has('toWorkerOpen'), `${name}: an open task assigned to the agent is deleted`).toBe(false);
      expect(byId.has('toWorkerDone'), `${name}: a finished task assigned to the agent is deleted`).toBe(false);
      expect(byId.get('fromWorkerOpen')?.status, `${name}: an open task the agent asked for is cancelled`).toBe('cancelled');
      expect(byId.get('fromWorkerOpen')?.statusMessage, name).toBe('The agent that asked for this was removed.');
      expect(byId.get('fromWorkerOpen')?.completedAt, name).toBeTruthy();
      expect(byId.get('fromWorkerDone')?.status, `${name}: a finished task the agent asked for stays as it was`).toBe('completed');
      expect(byId.get('siblingsOwn')?.status, `${name}: a sibling's task is not touched`).toBe('working');
      expect(await storage.listAgentV2Tasks(owner, { assignedTo: worker, limit: 50 }), name).toEqual([]);

      const msgs = (await storage.listAgentV2Messages(owner, { limit: 50 } as never)).map(m => m.messageId.slice(run.length + 1)).sort();
      expect(msgs, `${name}: the turn to the agent goes, the turn it sent and the sibling's stay`).toEqual(['fromWorker', 'toSibling']);

      const targets = (await storage.listAgentV2PushConfigs(owner)).map(c => c.id.slice(run.length + 1)).sort();
      expect(targets, `${name}: the agent's target and the target on its task go, the sibling's stays`).toEqual(['sibling']);

      await storage.deleteAgent(sibling);
      await storage.deleteAgentV2TasksByOwner(owner);
      await storage.deleteAgentV2MessagesByOwner(owner);
      await storage.deleteAgentV2PushConfigsByOwner(owner);
    }
  }, 60_000);
});

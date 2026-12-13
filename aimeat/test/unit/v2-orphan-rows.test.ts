/**
 * @file test/unit/v2-orphan-rows.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description On both providers: the boot step clearRemovedPrincipalsV2Once (services/agent/v2-orphan-rows.ts)
 *   clears the Agent v2 rows of an agent and an ecosystem app that no longer exist, by the delete's own
 *   rule, and leaves the rows of a living agent, of an agent created again under an old name, and of a
 *   person. It runs once. Removing an ecosystem app (services/ecosystem/owner-apps.ts) clears its v2
 *   rows the same way. Before 2026-12-13 neither delete path cleared them, so a principal created later
 *   under the same name inherited the old push targets and open tasks.
 *
 *   Postgres is optional, as in storage-agent-task-end.test.ts: without DATABASE_URL the SQLite arm
 *   runs alone and says so; with AIMEAT_CONFORMANCE_REQUIRE_POSTGRES=true a missing URL fails the file.
 * @usage cd aimeat && pnpm exec vitest run test/unit/v2-orphan-rows.test.ts
 * @version-history
 *   2026-12-13 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, AgentV2TaskRecord, AgentV2TaskStatus } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { clearRemovedPrincipalsV2Once, V2_ORPHAN_ROWS_KEY } from '../../src/services/agent/v2-orphan-rows.js';
import { revokeOwnerEcosystemApp } from '../../src/services/ecosystem/owner-apps.js';

requirePostgresWhenAsked('v2-orphan-rows');

const SQLITE_PATH = `./test/.v2-orphan-rows-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'test-node';

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];

beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) {
    try {
      provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
    } catch (err) {
      console.warn(`[v2-orphan-rows] postgres unavailable, sqlite only: ${String(err)}`);
    }
  } else {
    console.warn('[v2-orphan-rows] DATABASE_URL not set: postgres arm skipped, sqlite still runs');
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

function fixtures(storage: Storage, run: string) {
  const owner = `alice${run}`;
  const person = `${owner}@${NODE}`;
  const now = new Date(Date.now() - 60_000).toISOString();
  const task = (id: string, createdBy: string, assignedTo: string, status: AgentV2TaskStatus = 'working') => storage.createAgentV2Task({
    taskId: `${run}-${id}`, status, statusMessage: null, contextId: `${run}-${id}`, owner, createdBy, assignedTo,
    input: [{ kind: 'text', text: id }], result: null, error: null, createdAt: now, lastUpdatedAt: now,
    startedAt: null, completedAt: null, ttlMs: null, pollIntervalMs: null, metadata: null,
  } as AgentV2TaskRecord);
  const msg = (id: string, from: string, to: string) => storage.createAgentV2Message({
    messageId: `${run}-${id}`, role: 'user', parts: [{ kind: 'text', text: id }], contextId: run, taskId: null,
    from, to, owner, createdAt: now, metadata: null,
  } as never);
  const push = (id: string, principal: string) => storage.upsertAgentV2PushConfig({
    id: `${run}-${id}`, principal, taskId: null, owner, url: `https://example.test/${id}`, token: 'tok', authSchemes: [],
    authCredentials: null, createdAt: now, updatedAt: now, lastSuccessAt: null, lastFailureAt: null, failCount: 0, disabledAt: null,
  });
  const agent = (name: string) => storage.createAgent({ name, owner, gaii: `${name}#${owner}@${NODE}`, publicKey: 'pk', trustScore: 50,
    morselBalance: 0, capabilities: [], createdAt: now, lastSeen: now } as never);
  const ids = async () => ({
    tasks: new Map((await storage.listAgentV2Tasks(owner, { limit: 50 })).map(t => [t.taskId.slice(run.length + 1), t.status])),
    msgs: (await storage.listAgentV2Messages(owner, { limit: 50 } as never)).map(m => m.messageId.slice(run.length + 1)).sort(),
    push: (await storage.listAgentV2PushConfigs(owner)).map(c => c.id.slice(run.length + 1)).sort(),
  });
  const wipe = async () => {
    await storage.deleteAgentV2TasksByOwner(owner);
    await storage.deleteAgentV2MessagesByOwner(owner);
    await storage.deleteAgentV2PushConfigsByOwner(owner);
  };
  return { owner, person, task, msg, push, agent, ids, wipe };
}

describe('the v2 rows of deleted agents and ecosystem apps', () => {
  it('are cleared at boot on positive evidence, once', async () => {
    for (const { name, storage } of provs) {
      const run = `vo${process.pid}x${Date.now().toString(36)}${name.slice(0, 2)}`;
      const f = fixtures(storage, run);
      const gone = `gone#${f.owner}@${NODE}`;
      const alive = `alive#${f.owner}@${NODE}`;
      const ecoGone = `eco:oldapp#${f.owner}@${NODE}`;
      await f.agent('alive');
      await f.task('toGone', f.person, gone);
      await f.task('fromGone', gone, alive);
      await f.task('toAlive', f.person, alive);
      await f.msg('toGone', f.person, gone);
      await f.msg('fromGone', gone, f.person);
      await f.msg('toPerson', alive, f.person);
      await f.push('gone', gone);
      await f.push('ecoGone', ecoGone);
      await f.push('alive', alive);
      await f.push('person', f.person);
      // The step is once per node; this file's own key would be done after the first provider on a
      // shared database, so each arm starts from an empty record.
      await storage.deleteMemory(`system@${NODE}`, V2_ORPHAN_ROWS_KEY).catch(() => undefined);

      const out = await clearRemovedPrincipalsV2Once(storage, { nodeId: NODE } as AimeatConfig);
      expect(out?.cleared.filter(c => c.includes(run)).sort(), name).toEqual([ecoGone, gone].sort());
      const after = await f.ids();
      expect(after.tasks.has('toGone'), `${name}: a task assigned to the deleted agent goes`).toBe(false);
      expect(after.tasks.get('fromGone'), `${name}: an open task it asked for is cancelled`).toBe('cancelled');
      expect(after.tasks.get('toAlive'), `${name}: a living agent's task stays`).toBe('working');
      expect(after.msgs, `${name}: the turn to it goes, the turns it and others sent stay`).toEqual(['fromGone', 'toPerson']);
      expect(after.push, `${name}: its push targets go, the living agent's and the person's stay`).toEqual(['alive', 'person']);

      // Once: a second start does nothing, even with new orphan rows.
      await f.push('later', gone);
      expect(await clearRemovedPrincipalsV2Once(storage, { nodeId: NODE } as AimeatConfig), name).toBeNull();
      expect((await f.ids()).push, name).toContain('later');

      await storage.deleteAgent(alive);
      await f.wipe();
    }
  }, 60_000);

  it('are kept when the principal is created again while the step runs', async () => {
    for (const { name, storage } of provs) {
      const run = `vr${process.pid}x${Date.now().toString(36)}${name.slice(0, 2)}`;
      const f = fixtures(storage, run);
      const back = `back#${f.owner}@${NODE}`;
      await f.push('back', back);
      await storage.deleteMemory(`system@${NODE}`, V2_ORPHAN_ROWS_KEY).catch(() => undefined);
      // Another process creates the agent between the scan and the clear: the first question finds
      // no record, every later one finds it.
      let asked = 0;
      const racing = new Proxy(storage, {
        get(target, prop, receiver) {
          if (prop === 'getAgent') {
            return async (gaii: string) => {
              if (gaii !== back) return target.getAgent(gaii);
              asked++;
              return asked === 1 ? null : { gaii: back, name: 'back', owner: f.owner };
            };
          }
          const v = Reflect.get(target, prop, receiver);
          return typeof v === 'function' ? v.bind(target) : v;
        },
      }) as Storage;
      const out = await clearRemovedPrincipalsV2Once(racing, { nodeId: NODE } as AimeatConfig);
      expect(out?.cleared ?? [], name).not.toContain(back);
      expect((await f.ids()).push, `${name}: the push target of the principal created again stays`).toEqual(['back']);
      await f.wipe();
    }
  }, 60_000);

  it('are cleared when an ecosystem app is removed', async () => {
    for (const { name, storage } of provs) {
      const run = `ve${process.pid}x${Date.now().toString(36)}${name.slice(0, 2)}`;
      const f = fixtures(storage, run);
      const geai = `eco:radio#${f.owner}@${NODE}`;
      const now = new Date(Date.now() - 60_000).toISOString();
      await storage.createEcosystemApp({
        app: 'radio', owner: f.owner, geai, publicKey: 'pk', scopes: ['memory:write'], status: 'active', morselBalance: 0,
        createdAt: now, updatedAt: now, lastSeen: now,
      } as never);
      await f.push('radio', geai);
      await f.task('toRadio', f.person, geai);
      const out = await revokeOwnerEcosystemApp({ storage, config: { nodeId: NODE } as AimeatConfig }, f.owner, 'radio');
      expect(out.ok, `${name}: ${JSON.stringify(out)}`).toBe(true);
      const after = await f.ids();
      expect(after.push, `${name}: the app's push target goes`).toEqual([]);
      expect(after.tasks.has('toRadio'), `${name}: a task assigned to the app goes`).toBe(false);
      await f.wipe();
    }
  }, 60_000);
});

/**
 * @file test/unit/ecosystem-recipe-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an app's automation recipe starts. A write that fits the trigger starts the agents
 *   the recipe names, whoever wrote it, and the task names the writer. An agent of the recipe that writes
 *   while it does the recipe's task starts nobody. A recipe starts at most RECIPE_TASKS_PER_HOUR tasks an
 *   hour, and the owner is told once. Real SQLite storage and the real task record.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ecosystem-recipe-bounds.test.ts
 * @version-history
 *   2026-12-25 — Initial (security review portion 54, F-d31214f42f).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig } from '../../src/config.js';
import { Scheduler } from '../../src/services/scheduler.js';
import { provideNodeService } from '../../src/services/node/context.js';
import { afterMemoryWrite } from '../../src/services/memory/write.js';
import * as automation from '../../src/services/ecosystem/automation.js';

const NODE = 'recipe-node-1';
const config = { ...loadConfig().config, nodeId: NODE };
const OWNER = `alice@${NODE}`;
const agentOf = (name: string): string => `${name}#${OWNER}`;
const DESK = `eco:desk#${OWNER}`;
let storage: Storage;

beforeAll(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  provideNodeService('scheduler', new Scheduler(config, storage));
  const now = new Date().toISOString();
  await storage.createGHII({ username: 'alice', nodeId: NODE, ghii: OWNER, ownerName: 'alice', displayName: 'Alice', verificationLevel: 0, morselBalance: 0, createdAt: now, updatedAt: now } as never);
  for (const name of ['analyst', 'reviewer', 'helper']) {
    await storage.createAgent({
      gaii: agentOf(name), name, owner: 'alice', capabilities: [], publicKey: 'k', trustScore: 50, morselBalance: 0,
      createdAt: now, lastSeen: now,
    } as never);
  }
});

/** An app has one recipe, so each test has an app of its own. */
async function recipe(app: string, glob: string, agents = ['analyst', 'reviewer']): Promise<string> {
  const now = new Date().toISOString();
  return (await storage.upsertAutomationRecipe({
    id: randomUUID(), owner: 'alice', app, trigger: { kind: 'data-published', keyGlob: glob }, agents, organism: null, email: false,
    requireApproval: false, enabled: true, createdAt: now, updatedAt: now,
  })).id;
}
/** The tasks an agent has for a key, oldest first. */
const tasksFor = async (agent: string, key: string) =>
  (await storage.listAgentTasks(agentOf(agent), { perPage: 500 })).tasks.filter(t => t.title.endsWith(`: ${key}`));
/** A write as the memory route reports it: the namespace it lands in, and who wrote it. */
const wrote = (namespace: string, writer: string, key: string) =>
  automation.runAutomationRecipesForWrite(storage, config, namespace, key, writer);

describe('what an automation recipe starts', () => {
  it('starts the agents on a write by the app, by the owner and by another agent, and names the writer', async () => {
    await recipe('desk', 'desk.stats.*');
    await wrote(DESK, DESK, 'desk.stats.app');
    await wrote(OWNER, OWNER, 'desk.stats.owner');
    await wrote(OWNER, agentOf('helper'), 'desk.stats.helper');
    await wrote(`eco:other#${OWNER}`, `eco:other#${OWNER}`, 'desk.stats.other');
    const text = async (key: string): Promise<string> => {
      const [task, ...more] = await tasksFor('analyst', key);
      expect(more).toEqual([]);
      expect(await tasksFor('reviewer', key)).toHaveLength(1);
      return task!.description!;
    };
    expect(await text('desk.stats.app')).toContain('The connected app "desk" just published fresh data');
    for (const [key, writer] of [['desk.stats.owner', 'Your owner'], ['desk.stats.helper', agentOf('helper')], ['desk.stats.other', `eco:other#${OWNER}`]] as const) {
      const said = await text(key);
      expect(said).toContain(writer);
      expect(said).not.toContain('The connected app "desk" just published');
    }
  });

  it('starts nobody again on what its own run wrote, in the agent\'s space or the owner\'s', async () => {
    const id = await recipe('loop', 'desk.loop.*');
    await wrote(DESK, DESK, 'desk.loop.start');
    const [task] = await tasksFor('analyst', 'desk.loop.start');
    expect(task!.automation?.recipeId).toBe(id);
    await wrote(agentOf('analyst'), agentOf('analyst'), 'desk.loop.own');
    await wrote(OWNER, agentOf('analyst'), 'desk.loop.for-owner');
    for (const key of ['desk.loop.own', 'desk.loop.for-owner']) {
      expect(await tasksFor('analyst', key)).toEqual([]);
      expect(await tasksFor('reviewer', key)).toEqual([]);
    }
    // When its task has ended, the agent is a writer like any other: it wakes the others, never itself.
    await storage.updateAgentTask(task!.id, { status: 'done' });
    await wrote(OWNER, agentOf('analyst'), 'desk.loop.later');
    expect(await tasksFor('reviewer', 'desk.loop.later')).toHaveLength(1);
    expect(await tasksFor('analyst', 'desk.loop.later')).toEqual([]);
  });

  it('knows the writer when the memory service reports the write', async () => {
    await recipe('via', 'desk.via.*',['analyst']);
    await wrote(DESK, DESK, 'desk.via.start');
    await afterMemoryWrite({ storage, config } as never, OWNER, 'desk.via.report', false, agentOf('analyst'));
    // The positive control: the same call by another writer starts the agent.
    await afterMemoryWrite({ storage, config } as never, OWNER, 'desk.via.control', false, agentOf('helper'));
    await expect.poll(async () => (await tasksFor('analyst', 'desk.via.control')).length, { timeout: 20_000 }).toBe(1);
    expect(await tasksFor('analyst', 'desk.via.report')).toEqual([]);
  });

  it('stops at its number in an hour and tells the owner once', async () => {
    await recipe('flood', 'desk.flood.*',['analyst']);
    const max = automation.RECIPE_TASKS_PER_HOUR;
    for (let i = 0; i < max + 5; i++) await wrote(DESK, DESK, `desk.flood.${i}`);
    const { tasks } = await storage.listAgentTasks(agentOf('analyst'), { perPage: 1000 });
    expect(tasks.filter(t => t.title.includes('desk.flood.'))).toHaveLength(max);
    const notices = (await storage.listMemory(OWNER, { prefix: 'notif.' }))
      .filter(r => JSON.stringify(r.value).includes('eco_recipe_paused'));
    expect(notices).toHaveLength(1);
  });
});

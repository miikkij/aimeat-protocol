/**
 * @file test/unit/mcp-task-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What one principal's MCP tasks may hold (services/mcp/tasks.ts): finished tasks have a
 *   bound by number and by bytes, the oldest leave first and leave the database, not into the bin; the
 *   count of live tasks reads no stored result; and the results of every task one principal may run at
 *   once are all still there when the last one ends. Over in-memory SQLite.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/mcp-task-bounds.test.ts
 * @version-history
 *   2026-12-24 — Initial (security review portion 53, F-344e1e61f9).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import {
  cancelMcpTask, countLiveMcpTasks, createMcpTask, readMcpTask, settleMcpTask,
} from '../../src/services/mcp/tasks.js';

const BOT = 'bot#alice@task-bounds-test';
const OTHER = 'bot#bob@task-bounds-test';
let storage: Storage;

const textOf = (bytes: number) => ({ result: { content: [{ type: 'text', text: 'x'.repeat(bytes) }] } });

/** A task of `who` that ran and ended with a result of about `bytes` bytes. */
async function finished(who: string, bytes: number): Promise<string> {
  const t = await createMcpTask(storage, who, 'aimeat_overview');
  await settleMcpTask(storage, who, t.taskId, textOf(bytes));
  return t.taskId;
}

const held = async (who: string) => storage.listMemoryMeta(who, { prefix: 'mcp.tasks.' });

beforeEach(() => { storage = new SqliteStorage(':memory:') as unknown as Storage; });

describe('the bound on finished tasks', () => {
  it('keeps the newest by number, and takes the oldest out of the database', async () => {
    const other = await finished(OTHER, 10);
    const ids: string[] = [];
    for (let i = 0; i < 130; i++) ids.push(await finished(BOT, 10));
    expect((await held(BOT)).length).toBeLessThanOrEqual(100);
    expect(await readMcpTask(storage, BOT, ids[0]!)).toBeNull();
    expect((await readMcpTask(storage, BOT, ids[129]!))?.status).toBe('completed');
    expect((await storage.listDeletedMemory(BOT)).length).toBe(0);
    expect((await readMcpTask(storage, OTHER, other))?.status).toBe('completed');
  });

  it('keeps the newest by size', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 30; i++) ids.push(await finished(BOT, 850_000));
    const bytes = (await held(BOT)).reduce((n, r) => n + r.byteSize, 0);
    expect(bytes).toBeLessThanOrEqual(20_000_000);
    expect((await readMcpTask(storage, BOT, ids[29]!))?.status).toBe('completed');
  });

  it('counts cancelled tasks too', async () => {
    for (let i = 0; i < 130; i++) await cancelMcpTask(storage, BOT, (await createMcpTask(storage, BOT, 'aimeat_overview')).taskId);
    expect((await held(BOT)).length).toBeLessThanOrEqual(100);
  });
});

describe('the count of live tasks', () => {
  it('reads no stored result', async () => {
    await finished(BOT, 100);
    const live = await createMcpTask(storage, BOT, 'aimeat_overview');
    const read: string[] = [];
    const watched = new Proxy(storage, {
      get(target, name, self) {
        if (name === 'listMemory' || name === 'getMemory') read.push(String(name));
        return Reflect.get(target, name, self);
      },
    });
    expect(await countLiveMcpTasks(watched, BOT)).toBe(1);
    expect(read).toEqual([]);
    await settleMcpTask(storage, BOT, live.taskId, textOf(10));
    expect(await countLiveMcpTasks(storage, BOT)).toBe(0);
  });
});

describe('kept', () => {
  it('twenty tasks that end together all keep a large result, and a live task never leaves', async () => {
    const old = await createMcpTask(storage, BOT, 'aimeat_overview');
    const live = await Promise.all(Array.from({ length: 19 }, () => createMcpTask(storage, BOT, 'aimeat_overview')));
    for (const t of live) await settleMcpTask(storage, BOT, t.taskId, textOf(890_000));
    for (const t of live) expect((await readMcpTask(storage, BOT, t.taskId))?.status).toBe('completed');
    for (let i = 0; i < 110; i++) await finished(BOT, 10);
    expect((await readMcpTask(storage, BOT, old.taskId))?.status).toBe('working');
  });
});

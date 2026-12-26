/**
 * @file test/unit/serve-channel-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The serve daemon's per-agent queues and seen-id sets stay bounded while other accounts
 *   keep sending and no runtime reads that queue (secaudit 2026-12 p74, F-5896a2cfc7). A queue keeps
 *   the newest 1000 items; a seen-set keeps 50 000 ids, and an id the backlog sends again stays
 *   known, so it starts no second runner and is not queued twice.
 * @usage cd aimeat && pnpm exec vitest run test/unit/serve-channel-bounds.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (secaudit 2026-12 p74, F-5896a2cfc7).
 */
import { describe, it, expect, vi } from 'vitest';
import { AgentChannel } from '../../src/cli/connect/mcp/local-channel.js';
import type { RegisteredAgent } from '../../src/cli/connect/agent-registry.js';

// handleTask reads config.wake (absent: no command runs) and config.runner (absent: no runner).
const entry = { agent: 'unit-agent', owner: 'alice', config: {} } as RegisteredAgent;

/** Everything a queue hands out without waiting. */
async function drain<T>(next: (wait: number) => Promise<T | null>): Promise<T[]> {
  const out: T[] = [];
  for (let item = await next(0); item; item = await next(0)) out.push(item);
  return out;
}

const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {});

describe('a queue no runtime reads stays bounded', () => {
  it('1500 DMs from another account leave the newest 1000 on the DM queue', async () => {
    const log = quiet();
    const ch = new AgentChannel(entry);
    for (let i = 0; i < 1500; i++) ch.handleDm({ from: 'mallory@n', subject: `dm ${i}` });
    const items = await drain(w => ch.nextDm(w));
    log.mockRestore();
    expect(items).toHaveLength(1000);
    expect(items[0]!.event.subject).toBe('dm 500');
    expect(items.at(-1)!.event.subject).toBe('dm 1499');
  });

  it('the record, notice and task queues are bounded the same way', async () => {
    const log = quiet();
    const ch = new AgentChannel(entry);
    for (let i = 0; i < 1200; i++) {
      ch.handleRecord({ space: 's', key: `r${i}` });
      ch.handleNotice('v2.message', { text: `t${i}` }, `m${i}`);
      ch.handleTask({ id: `task-${i}`, title: `T${i}` }, 'deliver');
    }
    const records = await drain(w => ch.nextRecord(w));
    const notices = await drain(w => ch.nextNotice(w));
    const tasks = await drain(w => ch.nextTask(w));
    log.mockRestore();
    expect([records.length, notices.length, tasks.length]).toEqual([1000, 1000, 1000]);
    expect(tasks[0]!.task.id).toBe('task-200');
  });

  it('a seen-set keeps at most 50 000 ids, and a task the backlog resends stays known', async () => {
    const log = quiet();
    const ch = new AgentChannel(entry);
    ch.handleTask({ id: 'open-task' }, 'deliver');
    for (let i = 0; i < 50_000; i++) {
      ch.handleMessages([{ id: `msg-${i}` }]);
      ch.handleTask({ id: `t-${i}` }, 'deliver');
      // The open task comes again in a backlog now and then, as it does on every reconnect.
      if (i % 10_000 === 0) ch.handleTask({ id: 'open-task' }, 'backlog');
    }
    const sizes = ch as unknown as { seenTaskIds: Set<string>; seenMessageIds: Set<string> };
    expect(sizes.seenTaskIds.size).toBeLessThanOrEqual(50_000);
    expect(sizes.seenMessageIds.size).toBeLessThanOrEqual(50_000);
    await drain(w => ch.nextTask(w));
    // Still known: the backlog's copy is not queued as a new task.
    ch.handleTask({ id: 'open-task' }, 'backlog');
    expect(await ch.nextTask(0)).toBeNull();
    log.mockRestore();
  });
});

describe('use kept: a runtime that reads its queue loses nothing', () => {
  it('items below the bound come out in order, and a parked reader gets each one at once', async () => {
    const ch = new AgentChannel(entry);
    for (let i = 0; i < 10; i++) ch.handleDm({ subject: `dm ${i}` });
    expect((await drain(w => ch.nextDm(w))).map(d => d.event.subject)).toEqual(Array.from({ length: 10 }, (_, i) => `dm ${i}`));
    const parked = ch.nextDm(5_000);
    ch.handleDm({ subject: 'live' });
    expect((await parked)?.event.subject).toBe('live');
  });

  it('a task seen once is still queued once and not twice', async () => {
    const ch = new AgentChannel(entry);
    ch.handleTask({ id: 'a' }, 'deliver');
    ch.handleTask({ id: 'a' }, 'backlog');
    expect((await drain(w => ch.nextTask(w))).map(t => t.task.id)).toEqual(['a']);
  });
});

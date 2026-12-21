/**
 * @file serve-wake-watermark.test.ts
 * @description Unit tests for AgentChannel.nextWake / signalWake (src/cli/connect/mcp/local-server.ts).
 *   The unified wake signal must be edge-triggered: a consumer that parks on /local/wake/next and
 *   lists its work from the node store (never draining the local queues) gets exactly ONE wake per
 *   event, not a permanent instant-200 that turns its idle wait into a hot loop. Covers: one push →
 *   one wake, the second park blocks; an event landing between listing and parking is not lost; a
 *   parked waiter's resolution counts as the report; quiet timeout stays false.
 * @version-history
 *   v1.4.0 — 2026-12-21 — Notices: v2 turns and tasks wake and are queued once, a v2 update and a mark
 *     are counted and queued without a wake, and a kind with no handler is logged once.
 *   v1.3.0 — 2026-12-20 — A message pushed live (`agent.message`, handleMessage) is reported live and new.
 *   v1.2.0 — 2026-12-20 — The wake report: kinds, live or backlog, new or seen; one backlog frame is one
 *     wake (red on the old code, where a frame with a task and a message woke a parked consumer twice).
 *   v1.0.1 — 2026-12-14 — The early-event case asserts no millisecond bound; a missed event resolves false.
 *   v1.0.0 — 2026-08-17 — Written against the level-triggered hasPendingWake bug (one stuck agent
 *     measured at 28 req/s and 76% node CPU); red on the old code, green with the watermark.
 *   v1.1.0 — 2026-08-17 — Restart case from production: the tunnel's on-connect backlog frame fills
 *     the task queue through handleTask, so the old level check spun from the daemon's first second
 *     on every tenant with one open task (measured: clean container start, 3 agents stuck, 91% CPU).
 */
import { describe, it, expect } from 'vitest';
import { AgentChannel } from '../../src/cli/connect/mcp/local-server.js';
import { unhandledDelivery } from '../../src/cli/connect/mcp/local-channel.js';
import { deliveryId, TASK_ASSIGNED_KIND, TASK_UPDATED_KIND } from '../../src/services/agent/v2-tasks-ops.js';
import type { RegisteredAgent } from '../../src/cli/connect/agent-registry.js';

// nextWake/signalWake touch nothing on the entry. handleTask reads config.wake (absent → wakeAgent
// returns before doing anything) and config.runner (absent → no runner launch), so an empty config
// keeps the task path side-effect free too; handleRecord/handleDm never read the entry at all.
const entry = { agent: 'unit-agent', owner: 'unit-owner', config: {} } as RegisteredAgent;

describe('AgentChannel unified wake watermark', () => {
  it('one push wakes exactly once: the second park blocks even with the queue undrained', async () => {
    const ch = new AgentChannel(entry);
    ch.handleRecord({ organism_id: 'org', ws: 'ws', space: 'draft' });

    await expect(ch.nextWake(0)).resolves.toBe(true);
    // The consumer never called nextRecord, so the queue still holds the item. Level-triggered
    // reads of the queue made this return true forever — the hot loop this file exists to refuse.
    await expect(ch.nextWake(0)).resolves.toBe(false);
  });

  it('an event between listing and parking is not lost: the next park returns immediately', async () => {
    const ch = new AgentChannel(entry);
    // Consumer has listed its work (nothing parked), then the push lands.
    ch.handleRecord({ organism_id: 'org', ws: 'ws', space: 'draft' });

    // A park that missed the event waits out its 5 s and resolves false, so `true` is the proof; no
    // millisecond bound (one measured the machine's load).
    await expect(ch.nextWake(5_000)).resolves.toBe(true);
  });

  it('resolving a parked waiter is the report: a re-park after the wake blocks', async () => {
    const ch = new AgentChannel(entry);
    const parked = ch.nextWake(5_000);
    ch.handleRecord({ organism_id: 'org', ws: 'ws', space: 'draft' });

    await expect(parked).resolves.toBe(true);
    await expect(ch.nextWake(0)).resolves.toBe(false);
  });

  it('a quiet park times out false', async () => {
    const ch = new AgentChannel(entry);
    await expect(ch.nextWake(20)).resolves.toBe(false);
  });

  it('an on-connect backlog fill costs one wake, not a spin from the first second', async () => {
    const ch = new AgentChannel(entry);
    // A daemon restart with open tasks: the tunnel's backlog frame queues them before anyone parks.
    ch.handleTask({ id: 'task-open-1', title: 'left open across the restart' }, 'backlog');
    ch.handleTask({ id: 'task-open-2', title: 'second open task' }, 'backlog');

    // The daemon lists its tasks from the node store and never drains this queue — one wake to
    // trigger that listing is correct, a second instant wake is the boot-time spin.
    await expect(ch.nextWake(0)).resolves.toBe(true);
    await expect(ch.nextWake(0)).resolves.toBe(false);
  });

  it('several pushes before one park still cost one wake', async () => {
    const ch = new AgentChannel(entry);
    ch.handleRecord({ organism_id: 'org', ws: 'ws', space: 'draft' });
    ch.handleDm({ from: 'someone@node' });
    ch.handleRecord({ organism_id: 'org', ws: 'ws', space: 'draft' });

    await expect(ch.nextWake(0)).resolves.toBe(true);
    await expect(ch.nextWake(0)).resolves.toBe(false);
  });
});

/**
 * Dedup must stop double WORK, never double NOTICE. seenTaskIds and seenMessageIds live for the
 * daemon's whole life, and both handlers used to return on a seen id BEFORE signalWake — so one id
 * was worth exactly one wake, for ever. A delivery that arrived while nobody was listening could
 * never be re-announced: no resend, no re-list, no second chance, and every surface still read
 * healthy (task active, agent online, park open, nothing in an error state). handleRecord and
 * handleDm never had the fault; they signal on every event and let the queue hold the item.
 * Measured by crewaimeat 2026-09-07 and 2026-09-08: two nights, 0/6 steps, agents reachable.
 */
describe('a re-delivered id still announces itself', () => {
  it('the same task delivered twice wakes twice', async () => {
    const ch = new AgentChannel(entry);
    ch.handleTask({ id: 'task-1', title: 'the evening fetch' }, 'deliver');
    await expect(ch.nextWake(0)).resolves.toBe(true);

    // The node re-pushes it (a reconnect backlog, a resend, a second deliver). The consumer has
    // already reported the first wake, so this is the only signal it will get.
    ch.handleTask({ id: 'task-1', title: 'the evening fetch' }, 'backlog');
    await expect(ch.nextWake(0)).resolves.toBe(true);
  });

  it('but the task is queued once, so the runner and the long-poll still see it once', async () => {
    const ch = new AgentChannel(entry);
    ch.handleTask({ id: 'task-1', title: 'the evening fetch' }, 'deliver');
    ch.handleTask({ id: 'task-1', title: 'the evening fetch' }, 'backlog');

    await expect(ch.nextTask(0)).resolves.toMatchObject({ task: { id: 'task-1' } });
    await expect(ch.nextTask(0)).resolves.toBeNull();
  });

  it('the same message delivered twice wakes twice', async () => {
    const ch = new AgentChannel(entry);
    ch.handleMessages([{ id: 'msg-1' }]);
    await expect(ch.nextWake(0)).resolves.toBe(true);

    // Messages have no drainable queue: the wake is the whole mechanism, so losing it hides the
    // message until some unrelated event happens to start a cycle.
    ch.handleMessages([{ id: 'msg-1' }]);
    await expect(ch.nextWake(0)).resolves.toBe(true);
  });

  it('a messages frame with nothing in it wakes nobody', async () => {
    const ch = new AgentChannel(entry);
    ch.handleMessages([]);
    await expect(ch.nextWake(0)).resolves.toBe(false);
  });
});

/**
 * The wake says what woke it (crewaimeat recommendation 01, 2026-12-20). A spawner that starts a
 * worker per wake started 204 empty workers in eight days for each of two agents that listen only
 * for tasks: every reconnect re-sent one owner message nobody reads, and the wake could not say so.
 */
describe('the wake report', () => {
  const zero = { live: 0, backlog: 0, new: 0 };

  it('a reconnect backlog with a seen message and a seen task is one wake, and nothing in it is new', async () => {
    const ch = new AgentChannel(entry);
    ch.handleBacklog({ tasks: [{ id: 'task-1' }], messages: [{ id: 'msg-1' }] });
    const first = await ch.nextWakeReport(0);
    expect(first).toMatchObject({ source: 'backlog', new: 2, kinds: { task: { backlog: 1, new: 1 }, message: { backlog: 1, new: 1 } } });

    // The connection is cut and restored: the node sends the same backlog. A consumer is parked.
    const parked = ch.nextWakeReport(5_000);
    ch.handleBacklog({ tasks: [{ id: 'task-1' }], messages: [{ id: 'msg-1' }] });
    await expect(parked).resolves.toEqual({
      source: 'backlog', new: 0, since: expect.any(String),
      kinds: { task: { live: 0, backlog: 1, new: 0 }, message: { live: 0, backlog: 1, new: 0 }, record: zero, dm: zero, definition: zero, cancelled: zero, v2: zero, reaction: zero },
    });
    // One frame, one wake: the parked consumer is not woken a second time for the same frame.
    // Red on the old code, where the task and the message each signalled.
    await expect(ch.nextWake(0)).resolves.toBe(false);
  });

  it('a seen message alone still wakes on every reconnect, reported as not new', async () => {
    const ch = new AgentChannel(entry);
    ch.handleBacklog({ tasks: [], messages: [{ id: 'msg-1' }] });
    await ch.nextWakeReport(0);
    for (let reconnect = 1; reconnect <= 3; reconnect++) {
      ch.handleBacklog({ tasks: [], messages: [{ id: 'msg-1' }] });
      const r = await ch.nextWakeReport(0);
      expect(r).toMatchObject({ source: 'backlog', new: 0, kinds: { message: { backlog: 1, new: 0 }, task: zero } });
    }
  });

  it('each live kind is counted under its own name, and a cancel is counted without waking', async () => {
    const ch = new AgentChannel(entry);
    ch.handleCancelled({ type: 'task.cancelled', id: 'task-9' });
    await expect(ch.nextWake(0)).resolves.toBe(false);

    ch.handleTask({ id: 'task-2' }, 'deliver');
    ch.handleRecord({ organism_id: 'org', ws: 'ws', space: 'notes', id: 'r1' });
    ch.handleRecord({ agent: 'unit-agent', revision: 3 }, 'definition');
    ch.handleDm({ conversation_id: 'c1' });
    const r = await ch.nextWakeReport(0);
    expect(r).toEqual({
      source: 'live', new: 5, since: expect.any(String),
      kinds: {
        task: { live: 1, backlog: 0, new: 1 }, record: { live: 1, backlog: 0, new: 1 },
        definition: { live: 1, backlog: 0, new: 1 }, dm: { live: 1, backlog: 0, new: 1 },
        cancelled: { live: 1, backlog: 0, new: 1 }, message: zero, v2: zero, reaction: zero,
      },
    });
    // The definition still reaches the record queue the runtime drains.
    await expect(ch.nextRecord(0)).resolves.toMatchObject({ event: { id: 'r1' } });
    await expect(ch.nextRecord(0)).resolves.toMatchObject({ event: { revision: 3 } });
  });

  it('a live task and a backlog message before one park report source both, and the next report starts fresh', async () => {
    const ch = new AgentChannel(entry);
    ch.handleTask({ id: 'task-3' }, 'deliver');
    ch.handleBacklog({ tasks: [], messages: [{ id: 'msg-2' }] });
    await expect(ch.nextWakeReport(0)).resolves.toMatchObject({ source: 'both', new: 2 });
    ch.handleRecord({ organism_id: 'org', ws: 'ws', space: 'notes', id: 'r2' });
    await expect(ch.nextWakeReport(0)).resolves.toMatchObject({ source: 'live', new: 1, kinds: { task: zero, message: zero } });
  });

  it('a message pushed live wakes a parked consumer as new, and the same message in a later backlog is not new', async () => {
    const ch = new AgentChannel(entry);
    const parked = ch.nextWakeReport(5_000);
    ch.handleMessage({ id: 'msg-live', agentGaii: 'unit-agent#alice@node', threadId: 't1', linkedTaskId: null, createdAt: '2026-12-20T10:00:00Z' });
    await expect(parked).resolves.toMatchObject({ source: 'live', new: 1, kinds: { message: { live: 1, backlog: 0, new: 1 }, task: zero } });

    // The next reconnect's backlog carries the message while it is still pending.
    ch.handleBacklog({ tasks: [], messages: [{ id: 'msg-live' }] });
    await expect(ch.nextWakeReport(0)).resolves.toMatchObject({ source: 'backlog', new: 0, kinds: { message: { live: 0, backlog: 1, new: 0 } } });

    // A frame without an id still wakes, and is not counted as new.
    ch.handleMessage({});
    await expect(ch.nextWakeReport(0)).resolves.toMatchObject({ source: 'live', new: 0, kinds: { message: { live: 1, new: 0 } } });
  });

  it('a quiet park answers null', async () => {
    const ch = new AgentChannel(entry);
    await expect(ch.nextWakeReport(20)).resolves.toBeNull();
  });
});

describe('AgentChannel notices (suositus 12 part D)', () => {
  it('a v2 task wakes as v2 and is queued with its id; the connect replay of it is counted, not new, not queued again', async () => {
    const ch = new AgentChannel(entry);
    const parked = ch.nextWakeReport(5_000);
    expect(ch.handleNotice('v2.task.assigned', { taskId: 't-1', status: 'working' }, 't-1')).toBe(true);
    await expect(parked).resolves.toMatchObject({ new: 1, kinds: { v2: { live: 1, new: 1 } } });
    await expect(ch.nextNotice(0)).resolves.toMatchObject({ kind: 'v2.task.assigned', id: 't-1', new: true, event: { taskId: 't-1' } });

    ch.handleNotice('v2.task.assigned', { taskId: 't-1', status: 'working' }, 't-1');
    await expect(ch.nextWakeReport(0)).resolves.toMatchObject({ new: 0, kinds: { v2: { live: 1, new: 0 } } });
    await expect(ch.nextNotice(0)).resolves.toBeNull();
  });

  it('a v2 turn wakes; a v2 update and a mark are counted and queued and wake nobody on their own', async () => {
    const ch = new AgentChannel(entry);
    ch.handleNotice('v2.task.updated', { taskId: 't-2', status: 'cancelled' }, 't-2:cancelled:2026-12-21T10:00:00Z');
    ch.handleNotice('dm.reaction', { messageId: 'm-1', reaction: '✓' }, 'm-1:✓:alice@node');
    await expect(ch.nextWakeReport(0)).resolves.toBeNull();
    await expect(ch.nextNotice(0)).resolves.toMatchObject({ kind: 'v2.task.updated' });
    await expect(ch.nextNotice(0)).resolves.toMatchObject({ kind: 'dm.reaction', event: { reaction: '✓' } });

    ch.handleNotice('v2.message', { messageId: 'v2m-1' }, 'v2m-1');
    await expect(ch.nextWakeReport(0)).resolves.toMatchObject({
      new: 3, kinds: { v2: { live: 2, new: 2 }, reaction: { live: 1, new: 1 }, task: { live: 0, backlog: 0, new: 0 } },
    });
  });

  it('a parked notice reader gets the notice the moment it arrives', async () => {
    const ch = new AgentChannel(entry);
    const parked = ch.nextNotice(5_000);
    ch.handleNotice('dm.reaction', { messageId: 'm-2', reaction: '👍' }, 'm-2:👍:bob@node');
    await expect(parked).resolves.toMatchObject({ kind: 'dm.reaction', id: 'm-2:👍:bob@node' });
  });

  it('a kind with no handler is refused by handleNotice and logged once per kind', () => {
    const ch = new AgentChannel(entry);
    expect(ch.handleNotice('goal_work_offered', { goal_id: 'g' }, 'g:w')).toBe(false);
    const lines: string[] = [];
    expect(unhandledDelivery('unit.kind.a', 'unit-agent@unit-owner', l => lines.push(l))).toBe(true);
    expect(unhandledDelivery('unit.kind.a', 'other@unit-owner', l => lines.push(l))).toBe(false);
    expect(unhandledDelivery('unit.kind.b', 'unit-agent@unit-owner', l => lines.push(l))).toBe(true);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('"unit.kind.a"');
    expect(lines[0]).toContain('does not handle');
  });
});

describe('v2 task delivery ids', () => {
  const task = { taskId: 'task-9', status: 'working' as const, lastUpdatedAt: '2026-12-21T10:00:00.000Z' };
  it('the assignment keeps the task id; each update has its own', () => {
    expect(deliveryId(TASK_ASSIGNED_KIND, task)).toBe('task-9');
    const cancelled = deliveryId(TASK_UPDATED_KIND, { ...task, status: 'cancelled', lastUpdatedAt: '2026-12-21T10:01:00.000Z' });
    expect(cancelled).not.toBe('task-9');
    expect(deliveryId(TASK_UPDATED_KIND, { ...task, lastUpdatedAt: '2026-12-21T10:02:00.000Z' })).not.toBe(deliveryId(TASK_UPDATED_KIND, task));
  });
});

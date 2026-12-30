/**
 * @file test/unit/connect-tunnel-cancel-marker-values.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a cancel marker's value may ask of the node (services/connect-tunnel/push.ts
 *   pushTaskCancellations): one read for the whole list, text ids only, each once, at most
 *   CANCEL_MARKER_MAX of them. A marker of one task and of one run still reaches the connected agent.
 * @usage cd aimeat && pnpm vitest run test/unit/connect-tunnel-cancel-marker-values.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V3-3).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import type { AgentTaskRecord, Storage } from '../../src/storage/interface.js';
import { pushTaskCancellations } from '../../src/services/connect-tunnel/push.js';
import { twoProviders, people, now } from './erasure-test-kit.js';

const p1 = twoProviders(['sqlite']);

let s: Storage;
let reads: number;
let sent: Array<{ id: string; payload: { id: string } }>;
let p: Awaited<ReturnType<typeof people>>;
let worker: string;

/** The storage with its task reads counted, whichever method makes them. */
function counted(storage: Storage): Storage {
  return new Proxy(storage, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver) as unknown;
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        if (prop === 'getAgentTask' || prop === 'getAgentTasksByIds') reads++;
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}

const push = async (key: string) => {
  const connections = new Map([[worker, { principal: worker, ws: { readyState: WebSocket.OPEN } }]]);
  const ctx = { storage: counted(s), stats: { deliveriesTotal: 0 }, connections, sendTo: (_c: unknown, f: never) => { sent.push(f); } };
  await pushTaskCancellations(ctx as never, p.aliceGhii, key);
};

const marker = async (key: string, value: unknown) => {
  await s.setMemory({ key, ownerGaii: p.aliceGhii, value, tags: [], visibility: 'private', version: 1, createdAt: now(), updatedAt: now() } as never);
};

const task = async (id: string = randomUUID()) => {
  await s.createAgentTask({
    id, agentGaii: worker, ownerGaii: p.aliceGhii, title: 't', description: '', scope: [], rules: [],
    verification: { userExpects: '', technicalChecks: [] }, todos: [], status: 'active', createdAt: now(), updatedAt: now(),
  } as AgentTaskRecord);
  return id;
};

beforeEach(async () => {
  s = p1.storageOf('sqlite');
  reads = 0;
  sent = [];
  p = await people(s);
  worker = `worker#${p.aliceGhii}`;
});

describe('a cancel marker', () => {
  it('of one task reaches the connected agent', async () => {
    const id = await task();
    await marker(`agents.cancel.task.${id}`, [id]);
    await push(`agents.cancel.task.${id}`);
    expect(sent.map(f => f.id)).toEqual([`cancel/${id}`]);
    expect(sent[0]!.payload.id).toBe(id);
  });

  it('of a run reaches the agent for each of its tasks, in one read', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 40; i++) ids.push(await task());
    await marker('agents.cancel.run.r1', ids);
    await push('agents.cancel.run.r1');
    expect(sent.map(f => f.payload.id)).toEqual(ids);
    expect(reads).toBe(1);
  });

  it('with values that are no task id, and repeats, sends each task once', async () => {
    const id = await task();
    await marker('agents.cancel.run.r2', [5, null, { id }, [id], '', 'x'.repeat(5000), '我能吞下玻璃', id, id, id]);
    await push('agents.cancel.run.r2');
    expect(sent.map(f => f.payload.id)).toEqual([id]);
    expect(reads).toBe(1);
  });

  it('of a great many ids makes one read, and the ids over the limit are left to the agent\'s own check', async () => {
    const id = await task();
    const late = await task();
    await marker('agents.cancel.run.r3', [id, ...Array.from({ length: 20_000 }, (_, i) => `t-${i}`), late]);
    await push('agents.cancel.run.r3');
    expect(sent.map(f => f.payload.id)).toEqual([id]);
    expect(reads).toBe(1);
  });

  it('whose value is no list, or an empty one, asks nothing', async () => {
    for (const value of [{ a: 1 }, 'text', 7, [], [null, 3]]) {
      await marker('agents.cancel.run.r4', value);
      await push('agents.cancel.run.r4');
    }
    expect(sent).toEqual([]);
    expect(reads).toBe(0);
  });
});

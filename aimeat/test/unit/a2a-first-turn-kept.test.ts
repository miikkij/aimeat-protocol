/**
 * @file test/unit/a2a-first-turn-kept.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A task and its turns take the same context id, and a task and the turn that opens it the same
 *   metadata (models/agent-v2-message.ts EXCHANGE_LIMITS; security review portion 62, CA3). Over A2A a message with a context id of 200
 *   characters or 20 000 bytes of metadata made a task whose first turn was refused and lost, with a normal
 *   answer. Now the turn is stored and later turns land; over the limit both refuse, and no task is left. A
 *   first turn that is refused for another reason is told to the caller. On the real handler and SQLite.
 * @usage cd aimeat && pnpm exec vitest run test/unit/a2a-first-turn-kept.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 62).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { AgentCard, SendMessageRequest, Task } from '@a2a-js/sdk';
import { Role } from '@a2a-js/sdk';
import type { ServerCallContext } from '@a2a-js/sdk/server';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { AimeatA2ARequestHandler } from '../../src/services/a2a/handler.js';
import { validateTaskInput } from '../../src/models/agent-v2-task.js';
import { EXCHANGE_LIMITS, validateMessageInput } from '../../src/models/agent-v2-message.js';

let storage: Storage;
let config: AimeatConfig;
let handler: AimeatA2ARequestHandler;
const ctx = {} as ServerCallContext;
const now = new Date().toISOString();
const ghii = () => `alice@${config.nodeId}`;
const agent = () => `worker#${ghii()}`;

const handlerOn = async (s: Storage) => new AimeatA2ARequestHandler(s, config, (await storage.getAgent(agent()))!,
  { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] } as never, {} as AgentCard, async () => true);
const message = (more: Record<string, unknown>, words = 'Proofread this.'): SendMessageRequest => ({
  message: { messageId: 'm', role: Role.ROLE_USER, contextId: '', taskId: '', extensions: [], referenceTaskIds: [], metadata: undefined,
    parts: [{ content: { $case: 'text', value: words }, metadata: undefined, filename: '', mediaType: '' }], ...more },
}) as unknown as SendMessageRequest;
const send = async (more: Record<string, unknown>, words?: string) => await handler.sendMessage(message(more, words), ctx) as Task;
const turns = (taskId: string) => storage.listAgentV2Messages('alice', { taskId, limit: 50 });
const tasks = () => storage.listAgentV2Tasks('alice', { limit: 50 });

beforeEach(async () => {
  config = loadConfig().config;
  setThisNodeId(config.nodeId);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: now });
  await storage.createGHII({ username: 'alice', nodeId: config.nodeId, ghii: ghii(), displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now });
  await storage.createAgent({ name: 'worker', owner: 'alice', gaii: agent(), publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: [], createdAt: now, lastSeen: now } as never);
  handler = await handlerOn(storage);
});

describe('the first message of a task over A2A', () => {
  it.each([
    ['a context id of 200 characters', { contextId: 'c'.repeat(200) }],
    ['metadata of 20 000 bytes', { metadata: { note: 'x'.repeat(20_000) } }],
  ])('%s: the message is stored, and the next turn on the task lands', async (_what, more) => {
    const task = await send(more);
    expect((await turns(task.id)).map(t => [t.to, t.parts])).toEqual([[agent(), [{ kind: 'text', text: 'Proofread this.' }]]]);
    expect(task.history).toHaveLength(1);
    const after = await send({ taskId: task.id }, 'And this.');
    expect(after.history).toHaveLength(2);
  });

  it('usage: an ordinary message makes one task with its turn', async () => {
    const task = await send({ contextId: 'c'.repeat(128), metadata: { from: 'desk' } });
    expect(task.contextId).toBe('c'.repeat(128));
    expect(await turns(task.id)).toHaveLength(1);
    expect(await tasks()).toHaveLength(1);
  });

  it.each([
    ['contextId', { contextId: 'c'.repeat(513) }],
    ['metadata', { metadata: { note: 'x'.repeat(64_001) } }],
  ])('over the limit of %s the caller is told, and no task is left', async (field, more) => {
    const refused = await send(more).then(() => null, (e: Error & { data?: { defects?: Array<{ field: string }> } }) => e);
    expect(refused).toMatchObject({ data: { aimeatCode: 'INVALID_TASK', defects: [{ field }] } });
    expect(await tasks()).toEqual([]);
  });

  it('a first turn that is refused after the task was stored is told to the caller', async () => {
    // The agent is deleted between the two writes.
    let made = false;
    handler = await handlerOn(new Proxy(storage, {
      get(target, prop) {
        const v = Reflect.get(target, prop, target) as unknown;
        if (typeof v !== 'function') return v;
        if (prop === 'getAgent' && made) return async () => null;
        return (...a: unknown[]) => { if (prop === 'createAgentV2Task') made = true; return (v as (...x: unknown[]) => unknown).apply(target, a); };
      },
    }) as Storage);
    await expect(send({})).rejects.toMatchObject({ data: { aimeatCode: 'NOT_FOUND' } });
  });
});

describe('one limit for a task and the turn that opens it', () => {
  const task = (more: Record<string, unknown>) => validateTaskInput({ assignedTo: 'worker', input: [{ kind: 'text', text: 'x' }], ...more });
  const turn = (more: Record<string, unknown>) => validateMessageInput({ to: 'worker', parts: [{ kind: 'text', text: 'x' }], ...more }, { opensTask: true });
  it('both take the longest context id and the largest metadata, and both refuse one more', () => {
    for (const check of [task, turn]) {
      expect(check({ contextId: 'c'.repeat(EXCHANGE_LIMITS.maxContextIdChars) }).ok).toBe(true);
      expect(check({ contextId: 'c'.repeat(EXCHANGE_LIMITS.maxContextIdChars + 1) }).defects).toEqual([{ field: 'contextId', reason: 'At most 512 characters.' }]);
      expect(check({ metadata: { n: 'x'.repeat(EXCHANGE_LIMITS.maxMetadataBytes - 8) } }).ok).toBe(true);
      expect(check({ metadata: { n: 'x'.repeat(EXCHANGE_LIMITS.maxMetadataBytes) } }).defects).toEqual([{ field: 'metadata', reason: 'At most 64000 bytes serialized.' }]);
    }
  });
  it('usage: any other turn keeps its limit of 16 000 bytes of metadata', () => {
    const plain = (n: number) => validateMessageInput({ to: 'worker', parts: [{ kind: 'text', text: 'x' }], metadata: { n: 'x'.repeat(n) } });
    expect(plain(15_992).ok).toBe(true);
    expect(plain(16_000).defects).toEqual([{ field: 'metadata', reason: 'At most 16000 bytes serialized.' }]);
  });
  it('usage: a task without a context id, or with an empty one, names itself as before', () => {
    expect(task({}).task?.contextId).toBeNull();
    expect(task({ contextId: '' }).task?.contextId).toBeNull();
    expect(task({ context_id: 'a' }).task?.contextId).toBe('a');
  });
});

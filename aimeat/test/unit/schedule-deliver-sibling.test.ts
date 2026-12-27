/**
 * @file test/unit/schedule-deliver-sibling.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A sibling agent without notifications:send gives a new prompt to another agent's `ai`
 *   schedule that says `deliver: "owner"`: the owner's one press is asked first (instruction-hold.ts),
 *   because the run then notifies the owner with the maker's permission.
 * @usage cd aimeat && pnpm exec vitest run test/unit/schedule-deliver-sibling.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('../../src/services/ai/completion.js', async (original) => ({
  ...await original<Record<string, unknown>>(),
  completeForOwner: vi.fn(async (_s: unknown, _c: unknown, _o: unknown, input: { prompt: string }) => ({ content: input.prompt, model: 'stub/model', usage: { costUsd: 0, totalTokens: 1 } })),
}));

import { functionNode, NODE, type FunctionNode } from './ai-functions/function-node.js';
import { runAiJob } from '../../src/services/schedule/ai-job.js';
import { createScheduleRecord, updateScheduleRecord, type ScheduleWriteCaller } from '../../src/services/schedule/write.js';

const ALICE = `alice@${NODE}`;
const BASE = ['ai:use', 'memory:read', 'memory:write', 'task:write'];
const FULL = [...BASE, 'notifications:send'];
const by = (name: string, scopes: string[]): ScheduleWriteCaller => ({ owner: 'alice', identity: `${name}#${ALICE}`, isOwnerSession: false, scopes, roles: ['agent'] });
let n: FunctionNode;
beforeEach(async () => { n = functionNode(); await n.account('alice'); await n.agent('clerk', 'alice', FULL); await n.agent('bot', 'alice', BASE); });
afterEach(() => { n.close(); });
const deps = () => ({ storage: n.storage, config: n.config, scheduler: null });

it('a sibling without notifications:send does not send the owner a notification through another agent\'s schedule', async () => {
  const made = await createScheduleRecord(deps(), by('clerk', FULL), { kind: 'ai', cron: '0 7 * * 1', display_name: 'Morning', prompt: 'Good morning.', deliver: 'owner' });
  if (!made.ok) throw new Error(made.message);
  // Its own schedule may not notify: that is the permission rule of this change.
  expect((await createScheduleRecord(deps(), by('bot', BASE), { kind: 'ai', cron: '0 7 * * 1', prompt: 'x', deliver: 'owner' }) as { code?: string }).code).toBe('SCOPE_DENIED');
  const edited = await updateScheduleRecord(deps(), by('bot', BASE), made.schedule.id, { prompt: 'Text that bot wrote.' });
  expect(edited.ok).toBe(true);
  await runAiJob(n.storage, n.config, (await n.storage.getScheduledJob(made.schedule.id))!);
  const { items } = await n.storage.listAllMemory({ prefix: 'notif.' });
  expect(items.map(i => (i.value as { body: string }).body).filter(b => b.includes('Text that bot wrote.'))).toEqual([]);
});

it('usage: a sibling that may notify the owner changes the prompt and the next run sends it', async () => {
  // It reads as the owner no less than the maker does, so only the notifying word decides.
  const WORDS = [...FULL, 'memory:read-as-owner'];
  await n.agent('desk', 'alice', WORDS);
  const made = await createScheduleRecord(deps(), by('clerk', FULL), { kind: 'ai', cron: '0 7 * * 1', display_name: 'Morning', prompt: 'Good morning.', deliver: 'owner' });
  if (!made.ok) throw new Error(made.message);
  expect((await updateScheduleRecord(deps(), by('desk', WORDS), made.schedule.id, { prompt: 'Text that desk wrote.' })).ok).toBe(true);
  await runAiJob(n.storage, n.config, (await n.storage.getScheduledJob(made.schedule.id))!);
  const { items } = await n.storage.listAllMemory({ prefix: 'notif.' });
  expect(items.map(i => (i.value as { body?: string }).body ?? '').some(b => b.includes('Text that desk wrote.'))).toBe(true);
});

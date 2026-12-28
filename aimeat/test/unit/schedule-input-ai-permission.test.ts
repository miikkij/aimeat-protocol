/**
 * @file test/unit/schedule-input-ai-permission.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A schedule of kind `ai` names a record of a workspace whose organism has written down which AI
 *   may use its material. The node runs the owner's own schedule and its own model reads the record, so the
 *   rule decides by that model: `approved` lets it in, whatever list of client programs the node keeps. An
 *   agent's schedule is still decided by the agent's program. A record that the rule keeps out ends the run
 *   with the reason: the prompt never says "(empty)" of a record that is there.
 * @usage cd aimeat && pnpm exec vitest run test/unit/schedule-input-ai-permission.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const model = vi.hoisted(() => ({ asked: [] as string[] }));
vi.mock('../../src/services/ai/completion.js', async (original) => ({
  ...await original<Record<string, unknown>>(),
  completeForOwner: vi.fn(async (_s: unknown, _c: unknown, _o: unknown, input: { prompt: string }) => {
    model.asked.push(input.prompt);
    return { content: 'Done.', model: 'stub/model', usage: { costUsd: 0, totalTokens: 1 } };
  }),
}));

import { runAiJob } from '../../src/services/schedule/ai-job.js';
import { createScheduleRecord, type ScheduleWriteCaller } from '../../src/services/schedule/write.js';
import { setPermission, type PermissionInput } from '../../src/services/ai-permission/service.js';
import { unattendedReader } from '../../src/services/ai-jobs/starter.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { memoryTarget } from '../../src/services/classification/labels.js';
import { ORG, ghii, makeRiskWorld, type RiskWorld } from '../helpers/content-risk-world.js';

const TEXT = 'The harbour price is 1000 euros.';
const SCOPES = ['ai:use', 'memory:read', 'memory:write', 'memory:read-as-owner', 'organism:read'];
const AGENT = `helper#${ghii('carol')}`;
let w: RiskWorld;
let key = '';

beforeEach(async () => {
  w = await makeRiskWorld({ approvedClients: true, approvedClientList: ['claude-code'] });
  model.asked = [];
  key = await w.publish('carol', 'n1', { title: 'Price', body: TEXT });
  const now = new Date().toISOString();
  await w.storage.createAgent({
    name: 'helper', owner: 'carol', gaii: AGENT, publicKey: 'pk-a', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: SCOPES, createdAt: now, lastSeen: now, registeredBy: 'carol',
  } as never);
});
afterEach(() => { w.close(); });

const person: ScheduleWriteCaller = { owner: 'carol', identity: ghii('carol'), isOwnerSession: true, scopes: ['*'], roles: ['owner'] };
const agent: ScheduleWriteCaller = { owner: 'carol', identity: AGENT, isOwnerSession: false, scopes: SCOPES, roles: ['agent'] };
const rule = (input: PermissionInput) => setPermission(w.deps, w.decider('dave'), ORG, { given_by: 'Erin Buyer', ...input });

/** One run of `by`'s schedule over the record: the prompt the model was given, or the reason it was not asked. */
async function run(by: ScheduleWriteCaller): Promise<{ prompt?: string; failed?: string }> {
  const out = await createScheduleRecord({ storage: w.storage, config: w.config, scheduler: null } as never, by, {
    kind: 'ai', cron: '0 7 * * 1', prompt: 'Summarise.', input_keys: [key],
  });
  if (!out.ok) throw new Error(`${out.code}: ${out.message}`);
  try { await runAiJob(w.storage, w.config, (await w.storage.getScheduledJob(out.schedule.id))!); } catch (e) { return { failed: (e as Error).message }; }
  return { prompt: model.asked.at(-1) };
}

describe('the owner\'s own schedule reads a workspace record', () => {
  it('KEPT: with no rule the model is given the record', async () => {
    expect((await run(person)).prompt).toContain(TEXT);
  });

  it('under `approved` the node\'s own model is given the record, on a node with a list of client programs', async () => {
    await rule({ allow: 'approved' });
    const out = await run(person);
    expect(out.failed).toBeUndefined();
    expect(out.prompt).toContain(TEXT);
  });

  it('under `none` the run ends with the reason and no model is asked', async () => {
    await rule({ allow: 'none' });
    expect((await run(person)).failed).toContain('No AI may be used on this material');
    expect(model.asked).toEqual([]);
  });
});

describe('an agent\'s schedule is decided by the agent\'s program', () => {
  it('a program that is not on the list: the run ends with the reason, never with an empty input', async () => {
    await w.storage.updateAgent(AGENT, { mcpClient: 'copilot' } as never);
    await rule({ allow: 'approved' });
    const out = await run(agent);
    expect(out.prompt).toBeUndefined();
    expect(out.failed).toContain('Only the AI programs this server\'s operator approved');
    expect(model.asked).toEqual([]);
  });

  it('KEPT: a program on the list gets the record', async () => {
    await w.storage.updateAgent(AGENT, { mcpClient: 'claude-code' } as never);
    await rule({ allow: 'approved' });
    expect((await run(agent)).prompt).toContain(TEXT);
  });
});

describe('what the run was not let through for stays held back', () => {
  const target = () => memoryTarget(ghii('carol'), key);

  it('the unattended reader shows nothing it did not ask a model for', async () => {
    await rule({ allow: 'approved' });
    expect(await unattendedReader(w.deps, ghii('carol')).show([key], target)).toEqual([]);
  });

  it('an agent\'s reader is not opened by an accepted call', async () => {
    await w.storage.updateAgent(AGENT, { mcpClient: 'copilot' } as never);
    await rule({ allow: 'approved' });
    const reader = readerFor(w.deps, { sub: AGENT, owner: 'carol', roles: ['agent'], scopes: SCOPES });
    await reader.useForAi([target()], { capability: 'text' });
    expect(await reader.show([key], target)).toEqual([]);
  });
});

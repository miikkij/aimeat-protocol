/**
 * @file test/unit/workflow-daily-limit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The daily limit a member may put on their consent to a step of a workspace workflow
 *   (services/workflow/internal/team-daily-limit.ts), on a real storage and with the real engine: without one nothing is
 *   counted; with one the step waits when the day is full and goes on the next day or when the member raises it; a
 *   list counts once per item; the limit outlives a new version; only the member sets it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-daily-limit.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-23 -- Initial.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/services/notify.js', () => ({ notify: vi.fn(async () => undefined) }));
import { notify } from '../../src/services/notify.js';
import { readStepConsents } from '../../src/services/workflow/team-consent.js';
import { decideStepConsent, listConsentsOf } from '../../src/services/workflow/team-ops.js';
import type { WorkflowStep } from '../../src/models/workflow-schemas.js';
import { until } from '../helpers/workflow-engine-unit.js';
import { TEAM_NODE, spaceKey, workflowTeamUnit } from '../helpers/workflow-team-unit.js';

const CALLER = { roles: ['owner'], scopes: ['*'], principal: `alice@${TEAM_NODE}` };
const today = (): string => new Date().toISOString().slice(0, 10);
const write = (over: Record<string, unknown> = {}): WorkflowStep => ({
  id: 'write', description: 'Write the digest', required_to_function: 'none', by: { owner: 'carol' },
  action: { kind: 'ai', prompt: 'Write.', result_to_key: spaceKey('digest-{run}') }, ...over,
} as unknown as WorkflowStep);
const perItem = write({
  for_each: { from_var: 'names', as: 'name', max: 10 },
  action: { kind: 'ai', prompt: 'Write about {name}.', result_to_key: spaceKey('digest-{run}-{name}') },
});

describe('the daily limit of a member\'s consent', () => {
  let t: Awaited<ReturnType<typeof workflowTeamUnit>>;
  const deps = () => ({ storage: t.storage, config: t.config });
  const holder = () => t.ghii('alice');
  const publish = async (step = write(), over: Record<string, unknown> = {}) => {
    const d = await t.draft('alice', 'digest', { steps: [step], vars: [{ name: 'names', type: 'string', description: 'n' }], parallel: true, ...over });
    expect(d.ok ? '' : JSON.stringify(d)).toBe('');
    const p = await t.publish('alice', 'digest');
    expect(p.ok ? '' : JSON.stringify(p)).toBe('');
  };
  const decide = (input: Record<string, unknown>, who = t.person('carol')) => decideStepConsent(deps(), who, t.where(), 'digest', 'write', input);
  const entry = async () => (await readStepConsents(t.storage, TEAM_NODE, t.where(), 'digest', 'carol')).write!;
  const start = async (vars: Record<string, string> = {}): Promise<string> => {
    const out = await t.engine.startRun(holder(), 'alice', t.installedId('digest'), { mode: 'full-live', caller: CALLER, vars } as never) as { runId: string };
    expect(out.runId).toMatch(/.+/);
    return out.runId;
  };
  const stepOf = async (runId: string) => (await t.read(runId, t.installedId('digest'), holder()))?.steps.write;
  /** The step got past its doer: it started, whatever its model call then answered. */
  const started = (runId: string) => until(async () => !!(await stepOf(runId))?.startedAt);
  const waits = (runId: string) => until(async () => (await stepOf(runId))?.waitingDoer?.reason === 'daily-limit');
  const told = () => vi.mocked(notify).mock.calls.filter(c => (c[2] as { i18n?: { key?: string } }).i18n?.key === 'workflow_waiting_doer_daily_limit').map(c => String(c[1]));

  beforeEach(async () => {
    vi.mocked(notify).mockClear();
    t = await workflowTeamUnit({ alice: 'creator', carol: 'member' });
    await publish();
  });

  it('USE KEPT: without a limit every run starts the step and nothing is counted', async () => {
    expect(await decide({ decision: 'allow' })).toMatchObject({ ok: true, data: { state: 'allowed' } });
    for (let i = 0; i < 4; i++) expect(await started(await start())).toBe(true);
    expect(await entry()).not.toHaveProperty('used');
    expect(await listConsentsOf(deps(), t.person('carol'))).toEqual([expect.not.objectContaining({ per_day: expect.anything() })]);
  });

  it('a full day makes the step wait, the owner is told once, and the next day it starts', async () => {
    expect(await decide({ decision: 'allow', per_day: 2 })).toMatchObject({ ok: true, data: { state: 'allowed', per_day: 2, used_today: 0 } });
    expect(await started(await start())).toBe(true);
    expect(await started(await start())).toBe(true);
    const third = await start();
    expect(await waits(third)).toBe(true);
    await t.engine.kick(holder(), t.installedId('digest'));
    expect(await stepOf(third)).toMatchObject({ state: 'waiting-doer', waitingDoer: { reason: 'daily-limit', owner: 'carol' } });
    expect((await stepOf(third))?.startedAt).toBeUndefined();
    expect((await entry()).used).toEqual({ day: today(), count: 2 });
    expect(told()).toEqual([holder()]);
    expect(await listConsentsOf(deps(), t.person('carol'))).toEqual([expect.objectContaining({ per_day: 2, used_today: 2 })]);

    // The day changes: what was counted belongs to yesterday.
    const key = `workflows.consent.${t.where().organism}.${t.where().ws}.digest`;
    const rec = (await t.storage.getMemory(t.ghii('carol'), key))!;
    const value = structuredClone(rec.value) as { steps: Record<string, { used: { day: string } }> };
    value.steps.write!.used.day = '2026-01-01';
    await t.put(key, value, t.ghii('carol'));
    await t.engine.kick(holder(), t.installedId('digest'));
    expect(await started(third)).toBe(true);
    expect((await entry()).used).toEqual({ day: today(), count: 1 });
  });

  it('the member raises the limit alone: the consent keeps its end, and the waiting step goes on', async () => {
    await decide({ decision: 'allow', days: 30, per_day: 1 });
    const before = await entry();
    await started(await start());
    const second = await start();
    expect(await waits(second)).toBe(true);
    expect(await decide({ decision: 'allow', per_day: 5 })).toMatchObject({ ok: true, data: { per_day: 5, used_today: 1, expires: before.expires } });
    expect((await entry()).allowedAt).toBe(before.allowedAt);
    await t.engine.kick(holder(), t.installedId('digest'));
    expect(await started(second)).toBe(true);
    // 0 takes the limit off, and nothing is counted any more.
    expect(await decide({ decision: 'allow', per_day: 0 })).toMatchObject({ ok: true, data: { state: 'allowed', expires: before.expires } });
    expect(await entry()).not.toHaveProperty('perDay');
    expect(await started(await start())).toBe(true);
    expect(await entry()).not.toHaveProperty('used');
  });

  it('a step that goes through a list counts once per item', async () => {
    await publish(perItem, { maxCostUsd: 5 });
    await decide({ decision: 'allow', per_day: 5 });
    expect(await started(await start({ names: '["a","b","c"]' }))).toBe(true);
    expect((await entry()).used?.count).toBe(3);
    const second = await start({ names: '["d","e","f"]' });
    expect(await waits(second)).toBe(true);
    expect((await entry()).used?.count).toBe(3);
    // A shorter list still fits into the day.
    expect(await started(await start({ names: '["g","h"]' }))).toBe(true);
    expect((await entry()).used?.count).toBe(5);
    expect(told()).toHaveLength(1);
  });

  it('runs that start at the same time do not pass the limit together', async () => {
    await decide({ decision: 'allow', per_day: 3 });
    const runs = await Promise.all(Array.from({ length: 6 }, () => start()));
    expect(await until(async () => (await Promise.all(runs.map(stepOf))).every(s => s?.startedAt || s?.state === 'waiting-doer'))).toBe(true);
    const steps = await Promise.all(runs.map(stepOf));
    expect(steps.filter(s => s?.startedAt)).toHaveLength(3);
    expect((await entry()).used?.count).toBe(3);
  });

  it('the limit stays when a new version asks again, and the member takes it off', async () => {
    await decide({ decision: 'allow', per_day: 1 });
    await started(await start());
    await publish(write({ action: { kind: 'ai', prompt: 'Write another way.', result_to_key: spaceKey('digest-{run}') } }));
    expect(await listConsentsOf(deps(), t.person('carol'))).toEqual([expect.objectContaining({ state: 'waiting', per_day: 1, used_today: 1 })]);
    expect(await decide({ decision: 'allow' })).toMatchObject({ ok: true, data: { state: 'allowed', per_day: 1, used_today: 1 } });
    expect(await waits(await start())).toBe(true);
  });

  it('only the member the step names sets it, and a value that is no limit changes nothing', async () => {
    await decide({ decision: 'allow', per_day: 4 });
    expect(await decide({ decision: 'allow', per_day: 100 }, t.person('alice'))).toMatchObject({ ok: false, status: 403, code: 'NOT_YOURS' });
    // An agent of the member without the permission the step spends.
    expect(await decide({ decision: 'allow', per_day: 100 }, t.agentOf('carol', 'bot', ['workflow:write']))).toMatchObject({ ok: false, status: 403, code: 'SCOPE_DENIED' });
    for (const per_day of [-1, 1.5, '5', null, 100_001]) expect(await decide({ decision: 'allow', per_day })).toMatchObject({ ok: false, status: 400, code: 'INVALID_INPUT' });
    expect(await decide({ decision: 'withdraw', per_day: 3 })).toMatchObject({ ok: false, status: 400, code: 'INVALID_INPUT' });
    expect(await entry()).toMatchObject({ perDay: 4 });
    // USE KEPT: the same agent with the permission sets it for its owner.
    expect(await decide({ decision: 'allow', per_day: 7 }, t.agentOf('carol', 'bot', ['workflow:write', 'ai:use']))).toMatchObject({ ok: true, data: { per_day: 7 } });
  });
});

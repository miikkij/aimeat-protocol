/**
 * @file test/unit/onboarding-step-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A step an agent has just passed stays passed when an owner's page refreshes the same
 *   onboarding at the same moment.
 *
 *   refreshOnboarding (every GET of the onboarding, which the owner's agent page makes on each live
 *   event) read the record, ran the auto-checks and wrote the whole step list back. A step confirmed
 *   between that read and that write was overwritten with the copy the refresh had read, so the
 *   agent's "passed" turned back into "pending" on the owner's page. Seen on aimeat.io on 2026-12-03:
 *   the step route answered identify_platform "passed" and the page kept showing it pending.
 * @version-history
 *   v1.0.0 — 2026-12-03 — Initial.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, AgentOnboardingRecord } from '../../src/storage/interface.js';
import { createDefaultSteps } from '../../src/models/agent-onboarding-schemas.js';
import { refreshOnboarding, persistStepResult } from '../../src/services/onboarding/progress.js';

const GAII = 'hello#alice@node-test';
let storage: Storage;

async function seed(): Promise<AgentOnboardingRecord> {
  const steps = createDefaultSteps('interactive');
  for (const s of steps) if (s.id === 'authenticate') s.status = 'passed';
  return storage.createOnboarding({ agentGaii: GAII, status: 'in_progress', startedAt: '2026-12-03T17:00:00.000Z', steps });
}

/** What the step route writes when the agent confirms identify_platform. */
async function confirmIdentify(): Promise<void> {
  const now = await storage.getOnboarding(GAII);
  const steps = now!.steps.map(s => (s.id === 'identify_platform' ? { ...s, status: 'passed' as const, validatedAt: '2026-12-03T17:00:05.000Z' } : s));
  await storage.updateOnboarding(GAII, { steps });
}

const statusOf = async (id: string) => (await storage.getOnboarding(GAII))!.steps.find(s => s.id === id)?.status;

describe('an onboarding step confirmed during a refresh', () => {
  beforeEach(() => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
  });

  it('stays passed when the refresh had read the record before the step was confirmed', async () => {
    await seed();
    const readByThePage = (await storage.getOnboarding(GAII))!;
    await confirmIdentify();
    await refreshOnboarding(storage, GAII, readByThePage);
    expect(await statusOf('identify_platform')).toBe('passed');
  });

  it('stays passed when another step is persisted from a copy read before it', async () => {
    await seed();
    const readByTheOtherCall = (await storage.getOnboarding(GAII))!;
    await confirmIdentify();
    readByTheOtherCall.steps = readByTheOtherCall.steps.map(s => (s.id === 'install_skill' ? { ...s, status: 'passed' as const } : s));
    await persistStepResult(storage, GAII, readByTheOtherCall, true);
    expect(await statusOf('identify_platform')).toBe('passed');
    expect(await statusOf('install_skill')).toBe('passed');
  });

  it('does not carry the old run into a re-run started meanwhile', async () => {
    await seed();
    const readBeforeTheRerun = (await storage.getOnboarding(GAII))!;
    readBeforeTheRerun.steps = readBeforeTheRerun.steps.map(s => (s.id === 'identify_platform' ? { ...s, status: 'passed' as const } : s));
    await storage.updateOnboarding(GAII, { startedAt: '2026-12-03T17:10:00.000Z', steps: createDefaultSteps('interactive') });
    await refreshOnboarding(storage, GAII, readBeforeTheRerun);
    expect(await statusOf('identify_platform')).toBe('pending');
  });
});

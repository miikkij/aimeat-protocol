/**
 * @file test/unit/workflow-computer-times.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workspace workflow's step that waits for its member's computer: everybody who reads the
 *   workspace learns that it waits, and nobody learns when that person's computer was on and off
 *   (services/workflow/internal/run-served.ts, team-run.ts, run-log.ts). The person's own workflow keeps
 *   the times.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-computer-times.test.ts
 * @version-history
 *   2026-12-29 — Initial (security reading of the wait).
 */
import { describe, it, expect } from 'vitest';
import type { WorkflowRun } from '../../src/models/workflow-schemas.js';
import { servedRun } from '../../src/services/workflow/internal/run-served.js';
import { runRowOf } from '../../src/services/workflow/internal/team-run.js';
import { deriveRunEvents, logMarkOf } from '../../src/services/workflow/internal/run-log.js';

const AWAY = '2026-12-29T06:01:00.000Z';
const BACK = '2026-12-29T07:12:00.000Z';
const run = (scope: boolean, step: Record<string, unknown>) => ({
  runId: 'r1', workflowId: 'w1', status: 'waiting-step', mode: 'full-live', startedAt: '2026-12-29T06:00:00.000Z', vars: {}, keyPrefix: '', resolved: [],
  defSnapshot: { id: 'w1', title: 'w1', description: '', vars: [], steps: [{ id: 'a', agent: 'bot', offer: 'o', description: 'x', by: { owner: 'carol' } }], ...(scope ? { scope: { organism: 'o1', ws: 'ws1', id: 'w1', version: 1 } } : {}) },
  steps: { a: { state: 'dispatched', attempt: 0, reads: [], writes: [], startedAt: '2026-12-29T06:00:00.000Z', ...step } },
}) as unknown as WorkflowRun;

describe('the times of a member\'s computer', () => {
  it('are not in a workspace run or its row, and that the step waits is', () => {
    const waiting = run(true, { waitingComputer: { since: AWAY }, computerWaitFrom: AWAY });
    expect(servedRun(waiting).steps.a.waitingComputer).toEqual({});
    expect(JSON.stringify([servedRun(waiting), runRowOf(waiting)])).not.toContain(AWAY);
    expect((runRowOf(waiting).steps as Array<Record<string, unknown>>)[0].waiting_computer).toBe(true);
    expect(JSON.stringify(servedRun(run(true, { computerBackAt: BACK })))).not.toContain(BACK);
  });

  it('stay in the run of the person\'s own workflow', () => {
    expect(servedRun(run(false, { waitingComputer: { since: AWAY } })).steps.a.waitingComputer?.since).toBe(AWAY);
    expect(servedRun(run(false, { computerBackAt: BACK })).steps.a.computerBackAt).toBe(BACK);
  });

  it('the log says once that the step waits, however often the computer goes on and off', () => {
    const kinds = (prev: WorkflowRun | null, now: WorkflowRun) => deriveRunEvents(prev ? logMarkOf(prev, 1, 'h') : undefined, now, 'alice@n', 'n', 't').map(e => e.kind);
    const first = run(true, { waitingComputer: { since: AWAY } });
    expect(kinds(run(true, {}), first)).toEqual(['step-waiting-computer']);
    expect(kinds(run(true, { computerBackAt: BACK }), run(true, { computerBackAt: BACK, waitingComputer: { since: '2026-12-29T09:00:00.000Z' } }))).toEqual([]);
  });
});

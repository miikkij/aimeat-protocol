/**
 * @file test/unit/workflow-page-last-run.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the Workflows page counts from each workflow's last run (public/views/profile/workflows/
 *   cover.js): which last runs stopped short, the same runs whose own word is drawn as bad (frame.js
 *   runTone), and which wait for a member who may do a step.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-page-last-run.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (coherence review of portion 39, C7).
 */
import { describe, expect, it } from 'vitest';

// @ts-expect-error a browser module without types
const cover = await import('../../public/views/profile/workflows/cover.js') as {
  stoppedShort: (i: unknown) => boolean; waitsForDoer: (i: unknown) => boolean;
};
const last = (status: string, steps: Record<string, { state: string }> = {}) => ({ def: { id: status }, lastRun: { status, steps } });

describe('the Workflows page and each workflow\'s last run', () => {
  it('counts a run that was stopped or refused as stopped short, as its own word says', () => {
    expect(cover.stoppedShort(last('stopped'))).toBe(true);
    expect(cover.stoppedShort(last('refused'))).toBe(true);
  });

  it('USE KEPT: a partial and a red run stopped short; a finished, a running and a cancelled one did not, nor a workflow with no run', () => {
    expect(['partial', 'red'].map(s => cover.stoppedShort(last(s)))).toEqual([true, true]);
    expect(['done', 'running', 'waiting-step', 'cancelled'].map(s => cover.stoppedShort(last(s)))).toEqual([false, false, false, false]);
    expect(cover.stoppedShort({ def: { id: 'x' } })).toBe(false);
  });

  it('a step waits for a member only while its run goes on', () => {
    const steps = { a: { state: 'waiting-doer' } };
    expect(cover.waitsForDoer(last('waiting-step', steps))).toBe(true);
    expect(['stopped', 'refused', 'cancelled', 'partial'].map(s => cover.waitsForDoer(last(s, steps)))).toEqual([false, false, false, false]);
    expect(cover.waitsForDoer(last('waiting-step', { a: { state: 'dispatched' } }))).toBe(false);
    expect(cover.waitsForDoer({ def: { id: 'x' } })).toBe(false);
  });
});

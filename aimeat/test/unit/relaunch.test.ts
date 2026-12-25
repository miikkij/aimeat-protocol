/**
 * @file test/unit/relaunch.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A node that restarted itself stops with the process its owner started, also after more
 *   than one restart (src/server-bootstrap/relaunch.ts). After two restarts the process in the middle
 *   waits blocked and cannot see that the first one ended, so the newest process has to. Windows ends
 *   the children of an ended process by itself, so only a Linux run of e2e-node-backup shows the
 *   defect end to end; this file holds the rule on every system.
 * @usage cd aimeat && pnpm exec vitest run test/unit/relaunch.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { spawnSync } = vi.hoisted(() => ({ spawnSync: vi.fn((..._args: unknown[]) => ({ status: 0 })) }));
vi.mock('node:child_process', async (importOriginal) => ({ ...await importOriginal<object>(), spawnSync }));

const CHAIN = 'AIMEAT_RELAUNCHED_FROM';
const FIRST = 111_111;
const MIDDLE = 222_222;

describe('a node that restarted itself', () => {
  let running: Set<number>;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    spawnSync.mockClear();
    running = new Set([FIRST, MIDDLE]);
    vi.spyOn(process, 'kill').mockImplementation((pid) => {
      if (running.has(pid)) return true;
      throw Object.assign(new Error('no such process'), { code: 'ESRCH' });
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete process.env[CHAIN];
  });

  const watch = async (chain: string | undefined) => {
    if (chain !== undefined) process.env[CHAIN] = chain;
    const relaunch = await import('../../src/server-bootstrap/relaunch.js');
    const onGone = vi.fn();
    relaunch.watchRelaunchParent(onGone);
    return { relaunch, onGone };
  };

  it.each([
    ['the first process', FIRST],
    ['the process in the middle', MIDDLE],
  ])('stops once when %s of two has ended', async (_which, ended) => {
    const { onGone } = await watch(`${FIRST},${MIDDLE}`);
    vi.advanceTimersByTime(10_000);
    expect(onGone).not.toHaveBeenCalled();
    running.delete(ended);
    vi.advanceTimersByTime(10_000);
    expect(onGone).toHaveBeenCalledTimes(1);
  });

  it('runs on when no restart started it', async () => {
    const { onGone } = await watch(undefined);
    running.clear();
    vi.advanceTimersByTime(10_000);
    expect(onGone).not.toHaveBeenCalled();
  });

  it('hands the whole chain and itself to the next process', async () => {
    const { relaunch } = await watch(String(FIRST));
    // The restart takes the signal handlers off the process; the test runner keeps its own.
    vi.spyOn(process, 'removeAllListeners').mockReturnValue(process);
    vi.spyOn(process, 'on').mockReturnValue(process);
    vi.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit ${code}`); });
    expect(() => relaunch.relaunchProcess({})).toThrow('exit 0');
    const options = spawnSync.mock.calls[0]?.[2] as { env: Record<string, string> };
    expect(options.env[CHAIN]).toBe(`${FIRST},${process.pid}`);
  });
});

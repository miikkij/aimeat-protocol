/**
 * @file src/services/workflow/internal/sweep-round.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The order of the watchdog's round over every account's runs in flight. A run's check can be a model
 *   call, or a read of a large record, and the round took the runs one after another: one account's slow check
 *   held every later account's timeouts and retries, and one run whose pass failed ended the round for the rest.
 *
 *   Now the accounts are swept side by side, at most ACCOUNTS_AT_ONCE of them, and the runs of one account one
 *   after another. The round waits for one run at most RUN_WAIT_MS: a pass that takes longer goes on by itself,
 *   under its own run's lock, its answer counts as before, and the rounds leave that run alone until it is done.
 *   A run whose pass fails is logged, and the round goes on with the next.
 * @structure ACCOUNTS_AT_ONCE · RUN_WAIT_MS · SweepRound
 * @usage await this.round.run(await readActiveRuns(storage, nodeId), e => this.sweepOne(e));
 * @version-history
 *   v1.0.0 -- 2026-12-23 -- Initial (security review portion 39, F-19cbc959ce, F-f9eb198438).
 */
import { logger } from '../../../utils/logger.js';

/** The most accounts whose runs are swept at the same time. */
export const ACCOUNTS_AT_ONCE = 8;
/** The longest a round waits for the pass of one run. */
export const RUN_WAIT_MS = 60_000;

interface RunRef { ownerGhii: string; workflowId: string; runId: string }

/** One engine's rounds. Its state is this process's own: the run lock keeps two processes from one run (engine-lock.ts). */
export class SweepRound {
  /** Accounts whose runs a round is working through now. */
  private readonly busy = new Set<string>();
  /** Runs whose pass took longer than a round waits, until it is done. */
  private readonly left = new Set<string>();

  /** One round over `active`. `sweepOne` makes the pass of one run. */
  async run(active: readonly RunRef[], sweepOne: (e: RunRef) => Promise<void>): Promise<void> {
    const byAccount = new Map<string, RunRef[]>();
    for (const e of active) byAccount.set(e.ownerGhii, [...(byAccount.get(e.ownerGhii) ?? []), e]);
    const queue = [...byAccount];
    // The accounts an earlier round still works on take their places: together the rounds never pass the limit.
    const places = Math.min(queue.length, ACCOUNTS_AT_ONCE - this.busy.size);
    await Promise.all(Array.from({ length: Math.max(0, places) }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const [account, runs] = next;
        if (this.busy.has(account)) continue;
        this.busy.add(account);
        try { for (const e of runs) if (!this.left.has(e.runId)) await this.waitFor(e, sweepOne); }
        finally { this.busy.delete(account); }
      }
    }));
  }

  /** The pass of one run, waited for at most RUN_WAIT_MS. Never throws. */
  private async waitFor(e: RunRef, sweepOne: (e: RunRef) => Promise<void>): Promise<void> {
    const pass = sweepOne(e).catch((err: unknown) => {
      logger.error(`workflow ${e.workflowId} run ${e.runId}: the watchdog's pass failed; the round goes on`, { error: String(err) });
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = await Promise.race([
      pass.then(() => true),
      new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), RUN_WAIT_MS); }),
    ]);
    clearTimeout(timer);
    if (waited) return;
    logger.warn(`workflow ${e.workflowId} run ${e.runId}: its checks take longer than ${RUN_WAIT_MS / 1000} s; the round goes on without it`);
    this.left.add(e.runId);
    void pass.then(() => { this.left.delete(e.runId); });
  }
}

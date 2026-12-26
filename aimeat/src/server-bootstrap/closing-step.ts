/**
 * @file src/server-bootstrap/closing-step.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The once-per-node boot steps that take away a read or a right somebody should not have.
 *   A keep step that is late costs a permission until the next start; a closing step that is late
 *   leaves something open, so a start does not leave one out without a word:
 *   - a step another live process runs is waited for, WAIT_MS for all the steps of one start together;
 *   - one that fails, or is still not done after the wait, is tried again every RETRY_MS while the node
 *     serves, and the operator has one entry on the Security page until every step is done;
 *   - the node starts in every case, whatever the store answers.
 *   A step whose process was stopped is taken over by the claim itself (services/once-only-step.ts).
 * @structure CLOSING_STEP_INCIDENT_TYPE · closingSteps(storage, config, waitMs?) → { run(step), settle() }
 * @usage
 *   const closing = closingSteps(storage, config);
 *   await closing.run({ key: CLOSED_APP_MAPS_KEY, what: 'make the data maps of closed apps private', run: () => closeMapsOfClosedAppsOnce(storage, config) });
 *   … every other step …
 *   await closing.settle();
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 77, F-5b6f8e418d).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { onceOnlyStepState } from '../services/once-only-step.js';
import { recordSecurityIncident, resolveSecurityIncident, securityIncidentsOfType } from '../services/security-incident.js';
import { logger } from '../utils/logger.js';

export const CLOSING_STEP_INCIDENT_TYPE = 'closing_step_unfinished';

const WAIT_MS = 30_000;
const POLL_MS = 500;
const RETRY_MS = 60_000;

export interface ClosingStep {
  /** The key of the step's own record. */
  key: string;
  /** What the step does, for the log and the incident: `make the data maps of closed apps private`. */
  what: string;
  run: () => Promise<unknown>;
}

export interface ClosingSteps {
  /** Run one step now. Never throws; a step that is not done is kept for settle(). */
  run(step: ClosingStep): Promise<void>;
  /** After the last step: put what is not done on the Security page and keep trying it. Never throws. */
  settle(): Promise<void>;
}

export function closingSteps(storage: Storage, config: AimeatConfig, waitMs: number = WAIT_MS): ClosingSteps {
  const owner = `system@${config.nodeId}`;
  const until = Date.now() + waitMs;
  let unfinished: ClosingStep[] = [];

  /** Run the step, and again when the process that held it gave it up. True when its record says done. */
  const attempt = async (step: ClosingStep, mayWait: boolean): Promise<boolean> => {
    try {
      for (;;) {
        await step.run();
        let state = await onceOnlyStepState(storage, owner, step.key);
        if (state === 'done') return true;
        // Not held and not done: another process gave it up in this moment. The next round takes it.
        if (state !== 'held' || !mayWait) break;
        while (state === 'held' && Date.now() < until) {
          await new Promise<void>(resolve => { setTimeout(resolve, POLL_MS); });
          state = await onceOnlyStepState(storage, owner, step.key);
        }
        if (state === 'done') return true;
        if (state === 'held') break;
      }
      logger.warn(`Another node process has not finished a start step: ${step.what}; trying again every minute`);
    } catch (err) {
      logger.error(`Failed to ${step.what}; trying again every minute`, { error: String(err) });
    }
    return false;
  };

  const openIncidents = async (): Promise<string[]> => (await securityIncidentsOfType(storage, config, CLOSING_STEP_INCIDENT_TYPE))
    .map(r => r.value as { id: string; status?: string }).filter(i => i.status === 'open').map(i => i.id);

  /** Every step is done: the entry this start or an earlier one opened is closed. */
  const closeEntries = async (): Promise<void> => {
    try {
      for (const id of await openIncidents()) await resolveSecurityIncident(storage, config, id);
    } catch (err) {
      logger.warn('The Security page entry of the finished start steps could not be closed; the next start tries again', { error: String(err) });
    }
  };

  const retryLater = (): void => {
    // process-local: this process tries its own list again; the step's stored claim keeps two processes apart.
    setTimeout(() => {
      void (async () => {
        const left: ClosingStep[] = [];
        for (const step of unfinished) if (!await attempt(step, false)) left.push(step);
        unfinished = left;
        if (left.length > 0) { retryLater(); return; }
        logger.info('The start steps that were not finished at start are done');
        await closeEntries();
      })();
    }, RETRY_MS).unref();
  };

  return {
    async run(step) {
      if (!await attempt(step, true)) unfinished.push(step);
    },
    async settle() {
      if (unfinished.length === 0) { await closeEntries(); return; }
      retryLater();
      try {
        if ((await openIncidents()).length > 0) return;
        await recordSecurityIncident(storage, config, {
          type: CLOSING_STEP_INCIDENT_TYPE, code: 'START_STEP_UNFINISHED', actorGhii: owner, source: 'boot',
          detail: `The node started before it had finished steps that close something an earlier version left open: ${unfinished.map(s => s.what).join('; ')}. `
            + 'Until they are done, what they close stays as it was. The node tries again every minute and closes this entry when they are done; the log says why a step failed.',
          params: {},
        });
      } catch (err) {
        logger.error('The unfinished start steps could not be put on the Security page', { error: String(err) });
      }
    },
  };
}

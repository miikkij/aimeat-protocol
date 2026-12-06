/**
 * @file src/server-bootstrap/after-listen.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Start steps that run once the node listens, in the background: a step that reads
 *   every row of a kind (a finder that names what older code left behind on the Security page) and
 *   that no request needs before it is done. The once-only steps (once-only-keep-steps.ts) queue such
 *   a step here instead of awaiting it, so a node with a large store opens its port without waiting
 *   for the read; index-start.ts drains the queue in its listen callback. Each step logs its own
 *   failure and does not stop the others; a step that claims a once-only marker tries again at the
 *   next start when it fails.
 * @structure queueAfterListen(name, step) · runAfterListen()
 * @usage queueAfterListen('lost workspaces', () => reportLostWorkspacesOnce(storage, config));
 *        runAfterListen();   // in the listen callback
 * @version-history
 *   v1.0.0 — 2026-12-06 — Initial: the lost-workspace finder moves off the boot path.
 */
import { logger } from '../utils/logger.js';

type Step = { name: string; run: () => Promise<unknown> };

// process-local: the steps this process queued during its own start; each process runs its own.
const queued: Step[] = [];

/** Queue a background step for when the node listens. */
export function queueAfterListen(name: string, run: () => Promise<unknown>): void {
  queued.push({ name, run });
}

/** Start every queued step, without waiting for any. Called once, after listen(). */
export function runAfterListen(): void {
  for (const step of queued.splice(0)) {
    const began = Date.now();
    void step.run()
      .then(() => logger.info(`start step "${step.name}" finished in the background`, { ms: Date.now() - began }))
      .catch((err) => logger.error(`start step "${step.name}" failed in the background; the next start tries again`, { error: String(err) }));
  }
}

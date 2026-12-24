/**
 * @file src/server-bootstrap/ai-functions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the AI function service hands the rest of the node at boot, because each of
 *   them is reached by the function service itself and so cannot import it without a cycle:
 *     ctx.ai.fn    an extension's call of a function (services/ai-functions/ext-fn.ts)
 *     function     the schedule kind that runs a function on a cron (services/ai-functions/schedule-job.ts)
 *     extension    the runner of a function whose body is an extension's action (services/ai-functions/body-extension.ts)
 * @structure registerAiFunctions(scheduler, storage, config)
 * @usage registerAiFunctions(scheduler, storage, config);   // service-init.ts, beside registerScheduleKinds
 * @version-history
 *   2026-12-23 — The runner of extension bodies is registered here.
 *   v1.0.1 — 2026-12-22 — The function kind gets the run beside the job (security review portion 31, round 5).
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 2).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { Scheduler } from '../services/scheduler.js';
import { registerExtensionFnBuilder } from '../services/extension/ai-fn-hook.js';
import { buildExtensionFnCall } from '../services/ai-functions/ext-fn.js';
import { runFunctionScheduleJob } from '../services/ai-functions/schedule-job.js';
import { registerExtensionBodyRunner } from '../services/ai-functions/body-extension-hook.js';
import { runExtensionBody } from '../services/ai-functions/body-extension.js';

export function registerAiFunctions(scheduler: Scheduler, storage: Storage, config: AimeatConfig): void {
  registerExtensionFnBuilder(buildExtensionFnCall({ storage, config }));
  registerExtensionBodyRunner(runExtensionBody);
  scheduler.registerKindExecutor('function', (job, run) => runFunctionScheduleJob(storage, config, job, run));
}

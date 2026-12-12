/**
 * @file src/services/ai-functions/ext-fn.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `ctx.ai.fn(ref, input, opts)` in an extension: one AI function by its id, run while
 *   the action waits, answered as a decision ({ ok, output, ... } or { ok: false, code, message }).
 *
 *   WHO RUNS IT AND WHO PAYS: the extension's installer, as for ctx.ai.start (ai-jobs/ext-capability.ts):
 *   an extension's model calls are its installer's, never its caller's. The code's writer invoking its
 *   own extension runs it as itself, as its ctx.ai.start reads as itself. The installer allowed model
 *   calls by installing an extension that declares the capability `ai` (the ctx has no `ai` otherwise),
 *   and the call takes one turn of the installer's AI call limit, as ctx.ai.start does. The spend is
 *   counted per app as `ext:<name>`.
 *
 *   INSIDE A FUNCTION'S BODY the run's chain comes with the call (invoke.ts functionChain), so the
 *   call must be one the function declares and runs its locked version.
 * @structure buildExtensionFnCall(deps)
 * @usage registerExtensionFnBuilder(buildExtensionFnCall({ storage, config }));   // at boot
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 2).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { principalCaller } from '../caller-facts.js';
import { aiCallerOfPrincipal } from '../ai/caller-context.js';
import type { ExtensionFnBuilder } from '../extension/ai-fn-hook.js';
import { reachableFunction } from './job.js';
import { runAiFunction, FunctionRunError } from './run.js';
import type { RunChain } from './chain.js';

const isChain = (v: unknown): v is RunChain => !!v && typeof v === 'object' && Array.isArray((v as RunChain).path) && Array.isArray((v as RunChain).trace);

export function buildExtensionFnCall(deps: { storage: Storage; config: AimeatConfig }): ExtensionFnBuilder {
  return ({ extName, installerGhii, asPrincipal, chain }) => async (ref, input, opts) => {
    const principal = asPrincipal ?? installerGhii;
    try {
      if (typeof ref !== 'string' || !ref) return { ok: false, code: 'INVALID_INPUT', message: 'ctx.ai.fn takes the function\'s id, aifn:<owner>/<name>.' };
      const rec = await reachableFunction(deps.storage, principal, ref);
      const session = { principal, ownerGhii: ownerGhiiOf(principal), payer: principalCaller(principal).payer, visitor: false, anonymous: false };
      const run = await runAiFunction(deps, { session, ai: aiCallerOfPrincipal(principal), aiAllowed: true, appId: `ext:${extName}` }, rec, input, {
        ...(typeof opts?.version === 'string' ? { version: opts.version } : {}),
        ...(isChain(chain) ? { chain } : {}),
      });
      return { ok: true, output: run.output, function: run.function, version: run.version, model: run.model, cached: run.cached, cost_usd: run.costUsd };
    } catch (err) {
      if (err instanceof FunctionRunError) return { ok: false, code: err.code, message: err.message };
      logger.warn(`[ext:${extName}] ctx.ai.fn failed`, { ref, error: String(err) });
      return { ok: false, code: 'AI_FUNCTION_FAILED', message: 'The function did not run.' };
    }
  };
}

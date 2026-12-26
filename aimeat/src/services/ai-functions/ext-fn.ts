/**
 * @file src/services/ai-functions/ext-fn.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `ctx.ai.fn(ref, input, opts)` in an extension: one AI function by its id, run while
 *   the action waits, answered as a decision ({ ok, output, ... } or { ok: false, code, message }).
 *
 *   WHO RUNS IT AND WHO PAYS: the extension's installer, as for ctx.ai.start (ai-jobs/internal/ext-capability.ts):
 *   an extension's model calls are its installer's, never its caller's. The code's writer invoking its
 *   own extension runs it as itself, as its ctx.ai.start reads as itself. The installer allowed model
 *   calls by installing an extension that declares the capability `ai` (the ctx has no `ai` otherwise),
 *   and the call takes one turn of the extension's AI call bucket for the calling account, as
 *   ctx.ai.start does, never of the installer's own allowance (services/account/limits.ts
 *   takeExtensionAiCallOnNode; Jouni, 2026-12-15). The spend is counted per app as `ext:<name>`.
 *
 *   INSIDE A FUNCTION'S BODY the run's chain comes with the call (invoke.ts functionChain), so the
 *   call must be one the function declares and runs its locked version.
 * @structure buildExtensionFnCall(deps)
 * @usage registerExtensionFnBuilder(buildExtensionFnCall({ storage, config }));   // at boot
 *
 *   A WORKFLOW OR EXTENSION BODY runs only for a caller on the owner's side, as that caller; a call
 *   another account, a visitor or a party started runs a prompt body only (secreview phase 2, finding 2).
 * @version-history
 *   2026-12-22 — A function in its owner's name with only some words keeps them in the functions its
 *     extension body calls (security review portion 33, C2).
 *   2026-12-22 — A run whose installer's account was erased meanwhile runs no further function
 *     (security review portion 31).
 *   2026-12-15 — The call counts in the extension's bucket for the calling account, not in the
 *     installer's own AI call allowance; the installer still pays (u005 lead).
 *   v1.0.2 — 2026-12-12 — A hosted app or an ecosystem app is not the owner's side (change-prover phase 2).
 *   v1.0.1 — 2026-12-12 — A caller outside the owner's side runs prompt bodies only (secreview phase 2, finding 2).
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 2).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { principalCaller } from '../caller-facts.js';
import { aiCallerOfPrincipal } from '../ai/caller-context.js';
import { ACCOUNT_GONE } from '../ai/account-watch.js';
import type { ExtensionFnBuilder } from '../extension/ai-fn-hook.js';
import { reachableFunction } from './job.js';
import { runAiFunction, FunctionRunError } from './run.js';
import type { RunChain } from './chain.js';

const isChain = (v: unknown): v is RunChain => !!v && typeof v === 'object' && Array.isArray((v as RunChain).path) && Array.isArray((v as RunChain).trace);

export function buildExtensionFnCall(deps: { storage: Storage; config: AimeatConfig }): ExtensionFnBuilder {
  return ({ extName, installerGhii, asPrincipal, chain, caller, account }) => async (ref, input, opts) => {
    // A caller on the owner's side (the owner, or one of the owner's agents) runs the function as itself,
    // with what it holds now, and may run a workflow or extension body. Anyone else's call runs a prompt
    // body only, on the installer's AI: extension code must not run the owner's workflows and actions in
    // the owner's name on input another account, a visitor or a party chose (secreview phase 2, finding 2).
    // A hosted app's grant and an ecosystem app carry the owner's account but are not the owner's side:
    // an app runs with the scopes it was granted, never the owner's (change-prover phase 2, finding 1).
    const onOwnersSide = !!caller && caller.kind !== 'party' && caller.kind !== 'app' && caller.kind !== 'ecosystem'
      && ownerGhiiOf(caller.gaii) === installerGhii;
    const principal = asPrincipal ?? (onOwnersSide ? caller!.gaii : installerGhii);
    try {
      if (await account?.gone()) return { ok: false, code: ACCOUNT_GONE, message: 'The account that installed this extension was removed, so the function did not run.' };
      if (typeof ref !== 'string' || !ref) return { ok: false, code: 'INVALID_INPUT', message: 'ctx.ai.fn takes the function\'s id, aifn:<owner>/<name>.' };
      const rec = await reachableFunction(deps.storage, principal, ref);
      const session = { principal, ownerGhii: ownerGhiiOf(principal), payer: principalCaller(principal).payer, visitor: false, anonymous: false };
      // An agent-kind caller under the account's own name is an AI function in its owner's name
      // (body-extension.ts): the functions its action calls keep the words that function was given.
      const narrow = onOwnersSide && caller?.kind === 'agent' && !caller.gaii.includes('#') ? { narrow: caller.scopes ?? [] } : {};
      const run = await runAiFunction(deps, { session, ai: aiCallerOfPrincipal(principal), aiAllowed: true, appId: `ext:${extName}`, bodiesAllowed: onOwnersSide || !!asPrincipal, ...narrow }, rec, input, {
        ...(typeof opts?.version === 'string' ? { version: opts.version } : {}),
        ...(isChain(chain) ? { chain } : {}),
        // The turn is the extension's, for the calling account, paid by the installer (limits.ts).
        extension: { name: extName, installerGhii, caller: caller?.gaii ?? installerGhii },
      });
      return { ok: true, output: run.output, function: run.function, version: run.version, model: run.model, cached: run.cached, cost_usd: run.costUsd };
    } catch (err) {
      if (err instanceof FunctionRunError) return { ok: false, code: err.code, message: err.message };
      logger.warn(`[ext:${extName}] ctx.ai.fn failed`, { ref, error: String(err) });
      return { ok: false, code: 'AI_FUNCTION_FAILED', message: 'The function did not run.' };
    }
  };
}

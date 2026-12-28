/**
 * @file src/services/ai-functions/body-extension.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An AI function whose body is an action of an extension installed in the owner's
 *   account: one run of the action through the same invoke sequence every surface uses
 *   (services/extension/invoke.ts), as the caller, with the function's input as the action's input.
 *
 *   THE CALLER RUNS IT with the permissions it holds now (publish-requests/actors.ts principalActor), so the
 *   action's ctx sees the caller, its paywall asks the caller, and nothing runs with more than the
 *   caller has. Phase 2 runs an extension body only for a caller acting in the function owner's
 *   account (run.ts asks it first).
 *
 *   THE CHAIN goes into the run (functionChain), so the action's ctx.ai.fn calls are held to the
 *   function's declared calls and locks.
 *
 *   THE EXTENSION is the one the function's owner has installed under the name, found as the save finds it
 *   (internal/references.ts bodyExtensionOf). A name the owner no longer has is refused NOT_FOUND.
 * @structure runExtensionBody
 * @version-history
 *   v1.2.0 — 2026-12-28 — The extension is the function owner's own, never the plain one of another account
 *     or the caller's (security review portions 85 and 86, F-2).
 *   2026-12-23 — Registered at boot (body-extension-hook.ts) instead of imported by run.ts: that import closed a cycle.
 *   v1.1.1 — 2026-12-22 — A dry run does not run the action: NO_DRY_RUN (security review portion 33, F-b59585aabe).
 *   v1.1.0 — 2026-12-12 — `who.narrow`: in the owner's name, an agent-kind caller with only the words the owner gave (phase 3).
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 2).
 */
import { localAccountName } from '../../utils/gaii.js';
import { invokeExtensionAction } from '../extension/invoke.js';
import { enforcePaywall } from '../extension-access/paywall.js';
import { createRefusalRecorder, refusalText } from '../extension-access/metered-response.js';
import { principalActor } from '../publish-requests/actors.js';
import { principalKindOf } from '../caller-facts.js';
import { agentSessionCaller } from '../caller-context.js';
import { FunctionRunError } from '../ai-functions-record/run-error.js';
import { namespacedName, shortNameOf } from '../component-address/address.js';
import { parseFunctionRef } from '../ai-functions-record/definition.js';
import { bodyExtensionOf } from './internal/references.js';
import type { ExtensionBodyRunner } from './body-extension-hook.js';

/** Registered at boot (server-bootstrap/ai-functions.ts); run.ts reads it from body-extension-hook.ts. */
export const runExtensionBody: ExtensionBodyRunner = async (deps, who, ref, body, input, chain) => {
  const { storage, config } = deps;
  // An action has no sandbox run, and nothing in its declaration says that it changes nothing.
  if (chain.dryRun) {
    throw new FunctionRunError('NO_DRY_RUN', 409,
      `${ref} runs an extension action, and an action has no dry run: it could write data, send something or take a payment. Nothing was run. Run it without dry_run to see its answer.`);
  }
  // The name is the function owner's, as the save read it; `who` is the caller, whose own extension of the
  // name, or the plain one another account holds, is not what the function was checked with. An owner who
  // has none of the name any more: the exact name it would have in their account, which the run answers NOT_FOUND.
  const functionOwner = parseFunctionRef(ref)?.ownerName ?? '';
  const extension = (await bodyExtensionOf(storage, functionOwner, body.extension))?.name
    ?? namespacedName(functionOwner, shortNameOf(body.extension));
  const ownerName = localAccountName(who.ownerGhii);
  const pk = principalKindOf(who.principal);
  // In the owner's name (runAs owner): an agent-kind caller of the owner's account holding only the
  // words the owner gave the function, so the action's own scope checks narrow it as they narrow an agent.
  const kind = who.narrow ? 'agent' as const : pk === 'person' ? 'owner' as const : pk === 'eco' ? 'ecosystem' as const : 'agent' as const;
  const actor = who.narrow
    ? { caller: agentSessionCaller(who.ownerGhii, ownerName, who.narrow, config.nodeId, storage) }
    : await principalActor(storage, config.nodeId, ownerName, { kind, id: who.principal });
  const recorder = createRefusalRecorder();
  const out = await invokeExtensionAction({
    config, storage, enforcePaywall,
    extRef: extension, storedName: true, actionId: body.action, input,
    caller: {
      gaii: who.principal, metered: who.principal, owner: ownerName, kind,
      roles: [...actor.caller.roles], scopes: [...actor.caller.scopes], appGrantId: null,
    },
    paywall: { res: recorder },
    functionChain: chain,
  });
  if (out.kind === 'paywall') {
    throw new FunctionRunError('PAYMENT_REQUIRED', 402, `The extension action ${body.extension}/${body.action} of ${ref} asks for a payment: ${recorder.refusal ? refusalText(recorder.refusal) : 'the call was refused'}.`);
  }
  if (out.kind === 'awaiting') {
    throw new FunctionRunError('PERSON_DECIDES', 409, `The extension action ${body.extension}/${body.action} of ${ref} is the person's decision, so it cannot be a function's body.`);
  }
  if (out.kind === 'refused') {
    throw new FunctionRunError(out.code, out.status, `The extension action ${body.extension}/${body.action} of ${ref} answered ${out.code}: ${out.message}`,
      out.reason ? { reason: out.reason } : undefined);
  }
  const result = out.result;
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    throw new FunctionRunError('OUTPUT_SHAPE', 502, `The extension action ${body.extension}/${body.action} of ${ref} returned no JSON object.`);
  }
  return { output: result as Record<string, unknown> };
};

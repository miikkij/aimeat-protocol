/**
 * @file src/services/decide/asking-app.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The app a decision counts under. One answer for the decision itself (service.ts), the
 *   record of a run (runs.ts) and the app that lists its own decisions (routes/ai-decide.ts), and the
 *   same answer a completion has (ai/completion.ts planAiCall).
 *
 *   THE CREDENTIAL FIRST. An app grant names its app with the author, and an ecosystem app is named by
 *   its identity. The name the caller states counts only when the credential names no app: the owner's
 *   own session, or an agent that works for an app.
 * @structure AskingCaller · verifiedAppOf · decideAppOf
 * @usage const appId = decideAppOf(caller);
 * @version-history
 *   v1.0.0 — 2026-12-23 — First version (coherence review of security review portion 42, C1).
 */

import { canonicalAiAppId } from '../ai/app-id.js';
import { principalCaller } from '../caller-facts.js';

/** The parts of a DecideCaller (service.ts) the name is read from. */
export interface AskingCaller { gaii: string; principal: string; appRef?: string; appId?: string }

/** The app the credential names (`bob/notes.html`, or `eco:<app>` for an ecosystem app), never a body's app_id. */
export const verifiedAppOf = (caller: Pick<AskingCaller, 'appRef' | 'principal'>): string | undefined =>
  caller.appRef ?? principalCaller(caller.principal).payer.ecoApp;

/**
 * The one name a decision counts under (services/ai/app-id.ts): the app the credential names, as a
 * completion has it, and the name the caller states only when no credential names one. By the stated
 * name, an app at its cap went on under another name, and `bob/notes` in the owner's allowlist let
 * bob's app in for a completion and not for a decision.
 */
export function decideAppOf(caller: AskingCaller): string | undefined {
  return canonicalAiAppId(verifiedAppOf(caller) ?? caller.appId, caller.gaii);
}

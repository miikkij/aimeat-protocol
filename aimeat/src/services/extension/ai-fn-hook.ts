/**
 * @file src/services/extension/ai-fn-hook.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where an extension run finds `ctx.ai.fn`, the call of an AI function by name. The AI
 *   function service builds it (services/ai-functions/ext-fn.ts) and registers it at boot, because
 *   that service runs an extension action as a function body and so imports this module's invoke:
 *   a direct import back would be a cycle (dependency-cruiser no-circular).
 *
 *   `chain` is opaque here: the chain of functions an extension body runs inside, which only the
 *   function service reads.
 * @structure ExtensionFnBuilder · registerExtensionFnBuilder · extensionFnBuilder
 * @version-history
 *   v1.0.2 — 2026-12-22 — `caller.scopes`: what the caller may do, so a limited caller stays limited (security review portion 33, C2).
 *   v1.0.1 — 2026-12-22 — `account`: the watch on the installer's account (security review portion 31).
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 2).
 */
import type { ExtensionCtx } from '../extension-record/ctx-contract.js';
import type { AccountWatch } from '../ai/account-watch.js';

export type ExtensionFnCall = NonNullable<NonNullable<ExtensionCtx['ai']>['fn']>;

export type ExtensionFnBuilder = (args: {
  extName: string;
  /** The installer's GHII: whose AI pays, as for ctx.ai.start. */
  installerGhii: string;
  /** The code's writer invoking its own extension runs the function as itself (ext-capability.ts attendedReadAs). */
  asPrincipal?: string;
  /** The chain of functions this run is the body of, when it is one. */
  chain?: unknown;
  /** Who invoked the action: a caller on the owner's side runs a workflow or extension body as itself, anyone else a prompt only. */
  caller?: { gaii: string; kind: string; scopes?: string[] };
  /** The installer's account, watched from when the run started: no call for one erased meanwhile. */
  account?: AccountWatch;
}) => ExtensionFnCall;

// Set once at boot (server-bootstrap/ai-functions.ts) and read by every extension run.
// process-local: each process registers the same builder at its own boot, so a second process has its own
let builder: ExtensionFnBuilder | null = null;

export function registerExtensionFnBuilder(b: ExtensionFnBuilder): void { builder = b; }
export function extensionFnBuilder(): ExtensionFnBuilder | null { return builder; }

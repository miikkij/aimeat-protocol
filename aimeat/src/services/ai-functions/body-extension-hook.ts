/**
 * @file src/services/ai-functions/body-extension-hook.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where a function run finds the runner of an extension body (body-extension.ts). The runner
 *   invokes an extension action, an action can buy a capability, and a capability can be a function, so a
 *   direct import from run.ts would be a cycle (dependency-cruiser no-circular). It is registered at boot,
 *   as extension/ai-fn-hook.ts is for the other direction.
 * @structure ExtensionBodyRunner · registerExtensionBodyRunner · extensionBodyRunner
 * @usage const run = extensionBodyRunner();   // run.ts, for a function whose body is an extension's action
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (the import cycle capabilities/invoke, ai-functions/run, extension/purchase).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { RunChain } from './chain.js';
import type { AiFunctionDefinition } from '../ai-functions-record/definition.js';

export type ExtensionBody = Extract<AiFunctionDefinition['body'], { kind: 'extension' }>;

export type ExtensionBodyRunner = (
  deps: { storage: Storage; config: AimeatConfig },
  who: { principal: string; ownerGhii: string; narrow?: string[] },
  ref: string,
  body: ExtensionBody,
  input: Record<string, unknown>,
  chain: RunChain,
) => Promise<{ output: Record<string, unknown> }>;

// Set once at boot (server-bootstrap/ai-functions.ts) and read by every run with an extension body.
// process-local: each process registers the same runner at its own boot, so a second process has its own
let runner: ExtensionBodyRunner | null = null;

export function registerExtensionBodyRunner(r: ExtensionBodyRunner): void { runner = r; }

/** The runner; an error that names the missing boot step when nothing registered it. */
export function extensionBodyRunner(): ExtensionBodyRunner {
  if (!runner) throw new Error('No runner of extension bodies is registered (server-bootstrap/ai-functions.ts)');
  return runner;
}

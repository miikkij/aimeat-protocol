/**
 * @file src/services/config/unreadable-binding.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A stored hook binding (`hooks.<name>`) as the start loads it, and what a row that
 *   cannot be read means. A blocking hook whose binding cannot be read does not know what to ask, and
 *   a hook that has not asked refuses, the rule services/hooks/hooks.ts applies when the published actions
 *   cannot be read. The start itself goes on. The mark belongs to the empty list the hook
 *   runs with, so a binding that is written, cleared or read again takes it away with that list.
 * @structure loadStoredBinding(config, name, raw) · bindingUnreadable(config, name)
 * @usage if (loadStoredBinding(config, 'pre_board_post', raw)) loaded++;
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 77, F-fb53750a7a).
 */
import type { AimeatConfig, HookName } from '../../config-types.js';
import { logger } from '../../utils/logger.js';

// process-local: the empty lists standing in the running config for a row this process could not read.
const unreadable = new WeakSet<object>();

/** Take one stored binding into the running config. False when the row is not a JSON list. */
export function loadStoredBinding(config: Pick<AimeatConfig, 'extensionHooks'>, name: HookName, raw: string): boolean {
  let why = 'it is not a list';
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      config.extensionHooks[name] = parsed as string[];
      return true;
    }
  } catch (err) {
    why = String(err);
  }
  const none: string[] = [];
  unreadable.add(none);
  config.extensionHooks[name] = none;
  logger.error('hooks: a stored hook binding could not be read; a blocking hook refuses until it is bound again or cleared on the Hooks page', { hook: name, error: why });
  return false;
}

/** Whether the binding this process runs with stands for a stored row that could not be read. */
export function bindingUnreadable(config: Pick<AimeatConfig, 'extensionHooks'>, name: HookName): boolean {
  const list = config.extensionHooks[name];
  return !!list && unreadable.has(list);
}

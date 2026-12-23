/**
 * @file src/services/config/stored-rows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What this process knows of the stored setting rows it runs with, and the order in which
 *   it saves one and reads them all. A save (services/config/apply.ts, services/hooks/stored-row.ts)
 *   stores the row and then lets the running config take it, and a reload (services/config/reload.ts)
 *   reads the rows another process changed and applies them. The two never overlap: a reload that read
 *   the rows before a save and applied them after it took the older value back into use, and a save
 *   whose answer came after a newer row was applied did the same the other way round.
 *
 *   A row this process saved itself counts as seen. Without that, a value another process saved again
 *   after it looked like the one already in use here, and was not applied.
 * @structure inRowTurn(config, fn) · noteStoredRow(config, path, raw) · seenRows(config)
 * @usage await inRowTurn(config, async () => { await storeConfigValue(storage, config, path, raw); take(); });
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 50, C4).
 */
import type { AimeatConfig } from '../../config-types.js';

interface RowState { last: Promise<unknown>; seen: Map<string, string> }

// process-local: what this process's own running config took from the stored rows; each process has its own.
const states = new WeakMap<AimeatConfig, RowState>();

function stateOf(config: AimeatConfig): RowState {
  let state = states.get(config);
  if (!state) states.set(config, state = { last: Promise.resolve(), seen: new Map() });
  return state;
}

/**
 * Run `fn` after every earlier save and reload of this process's settings, and before every later one.
 * `fn` must not call inRowTurn itself: it would wait for its own end.
 */
export function inRowTurn<T>(config: AimeatConfig, fn: () => Promise<T>): Promise<T> {
  const state = stateOf(config);
  const run = state.last.then(fn);
  // The next one starts whether or not this one failed; its own caller gets the failure.
  state.last = run.then(() => undefined, () => undefined);
  return run;
}

/** The stored text of `path` as this process has just saved it, or null for a row it removed. */
export function noteStoredRow(config: AimeatConfig, path: string, raw: string | null): void {
  const { seen } = stateOf(config);
  if (raw === null) seen.delete(path);
  else seen.set(path, raw);
}

/** The rows, as stored text, that this process has read or saved last. */
export function seenRows(config: AimeatConfig): Map<string, string> {
  return stateOf(config).seen;
}

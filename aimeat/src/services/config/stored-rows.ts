/**
 * @file src/services/config/stored-rows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What this process knows of the stored setting rows it runs with, and the order in which
 *   it saves one and reads them all. A save (services/config/apply.ts, services/hooks/internal/stored-row.ts)
 *   stores the row and then lets the running config take it, and a reload (services/hooks/settings-reload.ts)
 *   reads the rows another process changed and applies them. The two never overlap: a reload that read
 *   the rows before a save and applied them after it took the older value back into use, and a save
 *   whose answer came after a newer row was applied did the same the other way round.
 *
 *   A row this process saved itself counts as seen. Without that, a value another process saved again
 *   after it looked like the one already in use here, and was not applied. The rows count as seen from the
 *   read the start applied (config/overrides.ts), so what another process saves while this one starts is
 *   taken at its first reload.
 *
 *   EVERY WRITER TAKES A TURN: applyConfigChanges, with its check of what an AI may change and the checks its
 *   caller makes on the settings in use, resetConfigValue, the hook rows (services/hooks/internal/stored-row.ts,
 *   hooks-overview.ts), the pass that encrypts a row (at-rest-rows.ts) and the date of the old refresh cookie
 *   (services/owner/session.ts). `aimeat config import` runs in a process of its own and has no reload.
 * @structure inRowTurn(config, fn) · noteStoredRow(config, path, raw) · seenRows(config)
 * @usage await inRowTurn(config, async () => { await storeConfigValue(storage, config, path, raw); take(); });
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 50, C4).
 */
interface RowState { last: Promise<unknown>; seen: Map<string, string> }

// process-local: what this process's own running config took from the stored rows; each process has its own.
const states = new WeakMap<object, RowState>();

function stateOf(config: object): RowState {
  let state = states.get(config);
  if (!state) states.set(config, state = { last: Promise.resolve(), seen: new Map() });
  return state;
}

/**
 * Run `fn` after every earlier save and reload of this process's settings, and before every later one.
 * `fn` must not call inRowTurn itself: it would wait for its own end.
 */
export function inRowTurn<T>(config: object, fn: () => Promise<T>): Promise<T> {
  const state = stateOf(config);
  const run = state.last.then(fn);
  // The next one starts whether or not this one failed; its own caller gets the failure.
  state.last = run.then(() => undefined, () => undefined);
  return run;
}

/** The stored text of `path` as this process has just saved it or read it at its start, or null for a row it removed. */
export function noteStoredRow(config: object, path: string, raw: string | null): void {
  const { seen } = stateOf(config);
  if (raw === null) seen.delete(path);
  else seen.set(path, raw);
}

/** The rows, as stored text, that this process has read or saved last. */
export function seenRows(config: object): Map<string, string> {
  return stateOf(config).seen;
}

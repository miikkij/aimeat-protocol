/**
 * @file src/config/env-file-at-start.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which .env file this process read when it started, and where a new one goes so that
 *   the next start reads it. index.ts records it once, where it loads the file; the setup route
 *   (routes/setup.ts) reads it to decide whether the setup wizard may save the server settings.
 *
 *   WHY. The setup route found its .env by paths relative to its own source file, which in a built
 *   package named dist/.env when no file existed, a file no start reads. The start's own reading is
 *   the one answer to both questions: a node that read a .env got its settings from it, so the
 *   wizard does not change them; a node that read none gets the new file where index.ts looks for
 *   one, in the package root.
 * @structure EnvFileAtStart · recordEnvFileAtStart(value) · envFileAtStart()
 * @usage recordEnvFileAtStart({ loaded: envPath ? resolve(envPath) : null, writeTo: join(pkgRoot, '.env') });
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial: the setup wizard saves the server settings and restarts the node.
 */

export interface EnvFileAtStart {
  /** The absolute path of the .env this process read at start, or null when it read none. */
  loaded: string | null;
  /** Where a new .env goes, so that the next start of this command reads it. */
  writeTo: string;
}

// process-local: what THIS process read when it started.
let recorded: EnvFileAtStart | null = null;

/** Record what the start read. index.ts calls it once, after it looked for the file. */
export function recordEnvFileAtStart(value: EnvFileAtStart): void {
  recorded = value;
}

/** What the start read, or null in a process that was not started by index.ts (a test that builds a server). */
export function envFileAtStart(): EnvFileAtStart | null {
  return recorded;
}

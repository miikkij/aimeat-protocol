/**
 * @file auth-events.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What `aimeat connect --events json` prints for a program that starts the sign-in and
 *   reads its output (AIMEAT Desktop's Connect button). One line per event: the prefix, then one
 *   JSON object. The sentences written for a person stay on the same output without the prefix, so
 *   their wording can change without breaking the reader.
 *
 *   authorize  the page where the owner allows the agent (`url`, `user_code`)
 *   connected  the credential is stored (`owner` is the account's own name, `agent`)
 *   failed     nothing was stored (`code`, and `message` for a person)
 *
 *   No event holds a token or a key.
 * @structure EVENT_PREFIX · AuthEvent · authEvents
 * @usage const emit = authEvents(args.events); emit({ event: 'connected', owner, agent });
 *   The reader is aimeat-desktop/src-tauri/src/claude_desktop.rs.
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */

export const EVENT_PREFIX = 'AIMEAT-EVENT ';

/** DENIED: the owner said no. TIMEOUT: nobody answered. FAILED: everything else, in `message`. */
export type AuthFailure = 'DENIED' | 'TIMEOUT' | 'FAILED';

export type AuthEvent =
  | { event: 'authorize'; url: string; user_code: string }
  | { event: 'connected'; owner: string; agent: string }
  | { event: 'failed'; code: AuthFailure; message: string };

/** The writer for `--events <format>`: writes nothing when the flag was not given. */
export function authEvents(format: string | undefined): (event: AuthEvent) => void {
  if (format === undefined) return () => {};
  return (event) => { process.stdout.write(`${EVENT_PREFIX}${JSON.stringify(event)}\n`); };
}

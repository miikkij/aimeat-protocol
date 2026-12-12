/**
 * @file src/services/ai-functions/log-input.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a capability call log keeps of an AI function's input: the names of its
 *   top-level fields, never their values. The function's owner reads the call log, and the owner
 *   never sees another caller's input or result (decision-ai-functions-seeing-and-using-are-separate-...).
 *   Pure, so the route and the MCP tool share it.
 * @structure fieldNamesOf(input)
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 1).
 */

/** `{ fields: [names] }` for an object, `{}` for anything else. At most 50 names. */
export function fieldNamesOf(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  return { fields: Object.keys(input as Record<string, unknown>).slice(0, 50) };
}

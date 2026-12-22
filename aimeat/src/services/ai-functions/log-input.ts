/**
 * @file src/services/ai-functions/log-input.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a capability call log and a run's trace keep of an AI function's input: the names
 *   of its top-level fields, never their values. The function's owner reads both, and the owner never
 *   sees another caller's input or result (decision-ai-functions-seeing-and-using-are-separate-...).
 *   Pure, so the route, the MCP tool and the run share it.
 *
 *   A NAME IS THE CALLER'S TEXT TOO when the input schema allows fields it does not name. Such names are
 *   counted, not kept, and every kept name is cut to NAME_MAX characters, so one call adds at most a few
 *   kilobytes to a record that is written again on each run.
 * @structure inputFieldNames(input, schema) · fieldNamesOf(input, schema)
 * @version-history
 *   v1.1.0 — 2026-12-22 — One rule for the log and the trace: the names the input schema declares, each
 *     of a bounded length, and a count of the others (security review portion 33, F-ff5a7aa293).
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 1).
 */

const NAMES_MAX = 50;
const NAME_MAX = 80;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * The names of the input's top-level fields. With a schema that declares properties, only those names,
 * and one entry that counts the rest; with a schema that declares none, the names as they are.
 */
export function inputFieldNames(input: unknown, schema?: unknown): string[] {
  if (!isObj(input)) return [];
  const names = Object.keys(input);
  const declared = isObj(schema) && isObj(schema.properties) ? schema.properties : null;
  const kept = declared ? names.filter(n => Object.hasOwn(declared, n)) : names;
  const others = names.length - kept.length;
  return [
    ...kept.slice(0, NAMES_MAX).map(n => (n.length > NAME_MAX ? `${n.slice(0, NAME_MAX)}…` : n)),
    ...(others > 0 ? [`(${others} not in the input schema)`] : []),
  ];
}

/** `{ fields: [names] }` for an object, `{}` for anything else. */
export function fieldNamesOf(input: unknown, schema?: unknown): Record<string, unknown> {
  return isObj(input) ? { fields: inputFieldNames(input, schema) } : {};
}

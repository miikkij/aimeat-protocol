/**
 * @file src/utils/name-map.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An object keyed by names a caller wrote (an app id, a model name), for sums that are
 *   stored or answered as JSON and so cannot be a Map.
 *
 *   A plain `{}` answers to names nobody put in it: `sums['constructor']` is a function, and
 *   `sums['__proto__']` is Object.prototype itself, so `sums[name] ??= …` followed by an addition
 *   writes the figures into every object of the process, and an assignment to `__proto__` replaces the
 *   prototype and loses the row. This object has no prototype, so every name is a name like any other
 *   (security review portion 31, F-0856a54d03).
 * @structure nameMap(from?)
 * @usage
 *   const perApp = nameMap<Totals>();
 *   const row = perApp[app] ?? (perApp[app] = blank());
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */

/** An empty object with no inherited names, or a copy of `from`'s own entries in one. */
export function nameMap<T>(from?: Record<string, T> | null): Record<string, T> {
  const out = Object.create(null) as Record<string, T>;
  for (const [name, value] of Object.entries(from ?? {})) out[name] = value;
  return out;
}

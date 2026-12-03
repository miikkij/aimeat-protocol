/**
 * @file src/storage/key-prefix.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One meaning for "the keys that start with this prefix", on both storage providers.
 *   A prefix is a literal string compared with regard to case. `LIKE prefix%` is not that: `_` and
 *   `%` inside the prefix are wildcards on both backends, and SQLite's LIKE ignores ASCII case. So a
 *   subtree delete of `a_b` also removed `aXb.*`, and on SQLite a listing of `Notes.` returned
 *   `notes.*` while PostgreSQL returned nothing for the same call (QA audit D4-07).
 *
 *   PostgreSQL: LIKE is case-sensitive and its default escape character is the backslash, so the
 *   prefix is escaped and LIKE keeps doing the work.
 *   SQLite: GLOB is case-sensitive and, unlike LIKE, can use the key index under the default BINARY
 *   collation. GLOB's own wildcards (`*`, `?`, `[`) are escaped by putting each in a bracket.
 * @structure likePrefix · globPrefix · likeShape · globShape · valueField
 * @usage q.where('key', 'like', likePrefix(prefix)) on PostgreSQL; `key GLOB ?` with globPrefix(prefix) on SQLite.
 * @version-history
 *   2026-12-03 — likeShape and globShape take an optional literal infix; valueField checks the field
 *     name of a key-shape read's valueEquals (the skills registry's manifest reads).
 *   2026-11-04 — likeShape and globShape: a literal prefix and a literal suffix, for the key-shape
 *     reads of methods/memory-shape.ts (codebase analysis 2026-11-03, item C7).
 *   2026-10-16 — Initial: the prefix helper both providers' memory methods use (QA audit D4-07).
 */

/** A PostgreSQL LIKE pattern that matches exactly the strings starting with `prefix`. */
export function likePrefix(prefix: string): string {
  return `${prefix.replace(/[\\%_]/g, m => `\\${m}`)}%`;
}

/** A SQLite GLOB pattern that matches exactly the strings starting with `prefix`, with regard to case. */
export function globPrefix(prefix: string): string {
  return `${prefix.replace(/[*?[]/g, m => `[${m}]`)}*`;
}

const likeLiteral = (s: string): string => s.replace(/[\\%_]/g, m => `\\${m}`);
const globLiteral = (s: string): string => s.replace(/[*?[]/g, m => `[${m}]`);

/**
 * A PostgreSQL LIKE pattern for the strings that start with `prefix` and end with `suffix`, both
 * literal, holding the literal `infix` somewhere between them when one is given.
 */
export function likeShape(prefix: string, suffix: string, infix?: string): string {
  const middle = infix ? `%${likeLiteral(infix)}%` : '%';
  return `${likeLiteral(prefix)}${middle}${likeLiteral(suffix)}`;
}

/**
 * A SQLite GLOB pattern for the strings that start with `prefix` and end with `suffix`, both literal,
 * holding the literal `infix` somewhere between them when one is given.
 */
export function globShape(prefix: string, suffix: string, infix?: string): string {
  const middle = infix ? `*${globLiteral(infix)}*` : '*';
  return `${globLiteral(prefix)}${middle}${globLiteral(suffix)}`;
}

/** The value field names a key-shape read may compare: a plain identifier, written into the SQL as a literal. */
const VALUE_FIELD_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * The field name of a key-shape read's `valueEquals`, checked: an error for any name that is not a
 * plain identifier, so a name never carries SQL. Undefined when there is no `valueEquals`.
 */
export function valueField(field: string | undefined): string | undefined {
  if (field === undefined) return undefined;
  if (!VALUE_FIELD_RE.test(field)) throw new Error(`listAllMemoryByKeyShape: valueEquals.field must match ${VALUE_FIELD_RE}`);
  return field;
}

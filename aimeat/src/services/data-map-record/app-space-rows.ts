/**
 * @file src/services/data-map-record/app-space-rows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The row spaces of an app's own space, as the app's data map declares them in
 *   `space.rows`. A row space is where the app's users append rows in their own name: a
 *   leaderboard's scores, a guest book's entries (app space spec §5, Development doc-mxeh7z642pg1).
 *   The rows themselves are in their own table (storage/types/app-rows.ts); this file is the
 *   declaration and its check.
 *
 *   ONE DECLARATION, every rule of the space in it, so a person reading the map reads the promise:
 *   - `audience`: who reads the rows (public, signed-in, members, builders; default builders);
 *   - `append`: who appends (users = anyone signed in to this node, members = the app's roster,
 *     builders; default builders);
 *   - `own`: what the author may do to their own row afterwards (edit, delete, none; default delete);
 *   - `onePerUser`: each person holds one row, and an append replaces it; `keep` says which of the
 *     two stays when the space ranks (latest, higher, lower);
 *   - `indexOn` (up to three fields a reader filters by) and `rankBy` (the number a reader orders by);
 *   - `maxRows` and `whenFull` (refuse, or drop the oldest), `perMinute` per person;
 *   - `schema`: a JSON Schema every row's body must meet, checked by the same code as a workspace row's.
 * @structure APP_ROW_SPACE_NAME · AppRowSpaceDecl · appRowSpaceProblems · normalizeRowSpaces · rowSpaceOf ·
 *   opensSpaceWider
 * @usage const decl = rowSpaceOf(map?.space, 'scores');
 * @version-history
 *   v1.1.0 — 2026-12-26 — opensSpaceWider: whether a new `space` opens a part to more people than the stored
 *     one (security review portion 72, F-bca65f6aec).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 2).
 */
import { APP_SPACE_AUDIENCES, audienceOfPart, type AppSpaceAudience, type AppSpaceParts } from './app-space-parts.js';
import { validateValueAgainstSchema } from '../schema-validator.js';

/** A row space's name: lowercase letters, digits, `_` and `-`, at most 64 characters. */
export const APP_ROW_SPACE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** A field a space indexes or ranks by: a top-level field of the row's body. */
export const APP_ROW_FIELD = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
export const APP_ROW_APPENDERS = ['users', 'members', 'builders'] as const;
export const APP_ROW_OWN = ['edit', 'delete', 'none'] as const;
export const APP_ROW_KEEP = ['latest', 'higher', 'lower'] as const;
export const APP_ROW_WHEN_FULL = ['refuse', 'drop-oldest'] as const;
/** The most row spaces one map declares, and the most bytes one space's schema may hold. */
export const APP_SPACE_MAX_ROW_SPACES = 20;
const MAX_SCHEMA_BYTES = 16 * 1024;

/** One row space as the map declares it, with every default filled in. */
export interface AppRowSpaceDecl {
  name: string;
  audience: AppSpaceAudience;
  append: typeof APP_ROW_APPENDERS[number];
  own: typeof APP_ROW_OWN[number];
  onePerUser: boolean;
  keep: typeof APP_ROW_KEEP[number];
  indexOn: string[];
  rankBy?: string;
  /** At most this many rows; the node's ceiling (quota.app_space_max_rows) when absent or higher. */
  maxRows?: number;
  whenFull: typeof APP_ROW_WHEN_FULL[number];
  /** At most this many appends per person per minute; the node's limit when absent or higher. */
  perMinute?: number;
  schema?: Record<string, unknown>;
  /** In the app's own words, what the rows are: "the high scores". */
  holds?: string;
}

const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** What is wrong with a declared `space.rows`, one sentence each; empty when nothing is. */
export function appRowSpaceProblems(rows: unknown): string[] {
  if (rows === undefined || rows === null) return [];
  if (!Array.isArray(rows)) return ['space.rows must be a list of row spaces, each { name, audience, append, ... }.'];
  if (rows.length > APP_SPACE_MAX_ROW_SPACES) return [`space.rows holds ${rows.length} row spaces; at most ${APP_SPACE_MAX_ROW_SPACES} are allowed.`];
  const problems: string[] = [];
  const seen = new Set<string>();
  rows.forEach((raw, i) => {
    const at = `space.rows[${i}]`;
    if (!isObject(raw)) { problems.push(`${at} must be an object.`); return; }
    const r = raw;
    if (typeof r.name !== 'string' || !APP_ROW_SPACE_NAME.test(r.name)) {
      problems.push(`${at}.name must be lowercase letters, digits, "_" or "-", at most 64 characters, such as "scores".`);
      return;
    }
    if (seen.has(r.name)) problems.push(`${at} names the row space "${r.name}" a second time.`);
    seen.add(r.name);
    if (r.audience !== undefined && !oneOf(APP_SPACE_AUDIENCES, r.audience)) problems.push(`${at}.audience must be one of ${APP_SPACE_AUDIENCES.join(', ')}.`);
    if (r.append !== undefined && !oneOf(APP_ROW_APPENDERS, r.append)) problems.push(`${at}.append must be one of ${APP_ROW_APPENDERS.join(', ')}.`);
    if (r.own !== undefined && !oneOf(APP_ROW_OWN, r.own)) problems.push(`${at}.own must be one of ${APP_ROW_OWN.join(', ')}.`);
    if (r.onePerUser !== undefined && typeof r.onePerUser !== 'boolean') problems.push(`${at}.onePerUser must be true or false.`);
    if (r.keep !== undefined && !oneOf(APP_ROW_KEEP, r.keep)) problems.push(`${at}.keep must be one of ${APP_ROW_KEEP.join(', ')}.`);
    if (r.whenFull !== undefined && !oneOf(APP_ROW_WHEN_FULL, r.whenFull)) problems.push(`${at}.whenFull must be one of ${APP_ROW_WHEN_FULL.join(', ')}.`);
    if (r.indexOn !== undefined && (!Array.isArray(r.indexOn) || r.indexOn.length > 3 || !r.indexOn.every(f => typeof f === 'string' && APP_ROW_FIELD.test(f)))) {
      problems.push(`${at}.indexOn must be a list of at most 3 field names of the row's body.`);
    }
    if (r.rankBy !== undefined && (typeof r.rankBy !== 'string' || !APP_ROW_FIELD.test(r.rankBy))) problems.push(`${at}.rankBy must be one field name of the row's body, holding a number.`);
    if ((r.keep === 'higher' || r.keep === 'lower') && (r.onePerUser !== true || typeof r.rankBy !== 'string')) {
      problems.push(`${at}.keep "${String(r.keep)}" needs onePerUser true and a rankBy field: it compares a person's new row with their old one by that number.`);
    }
    for (const n of ['maxRows', 'perMinute'] as const) {
      if (r[n] !== undefined && !(Number.isInteger(r[n]) && (r[n] as number) > 0)) problems.push(`${at}.${n} must be a whole number above 0.`);
    }
    if (r.holds !== undefined && (typeof r.holds !== 'string' || r.holds.length > 200)) problems.push(`${at}.holds must be text of at most 200 characters.`);
    if (r.schema !== undefined) {
      if (!isObject(r.schema)) problems.push(`${at}.schema must be a JSON Schema object.`);
      else if (JSON.stringify(r.schema).length > MAX_SCHEMA_BYTES) problems.push(`${at}.schema is larger than ${MAX_SCHEMA_BYTES} bytes.`);
      else {
        const res = validateValueAgainstSchema({}, r.schema);
        const why = res.ok ? '' : (res.errors ?? []).join('; ');
        if (/^invalid schema/.test(why)) problems.push(`${at}.schema is not a valid JSON Schema (${why}).`);
      }
    }
  });
  return problems;
}

/** The declared row spaces with every default filled in. Call after appRowSpaceProblems found none. */
export function normalizeRowSpaces(rows: unknown): AppRowSpaceDecl[] {
  if (!Array.isArray(rows)) return [];
  return rows.filter(isObject).filter(r => typeof r.name === 'string' && APP_ROW_SPACE_NAME.test(r.name)).map(r => ({
    name: r.name as string,
    audience: oneOf(APP_SPACE_AUDIENCES, r.audience) ? r.audience : 'builders',
    append: oneOf(APP_ROW_APPENDERS, r.append) ? r.append : 'builders',
    own: oneOf(APP_ROW_OWN, r.own) ? r.own : 'delete',
    onePerUser: r.onePerUser === true,
    keep: oneOf(APP_ROW_KEEP, r.keep) ? r.keep : 'latest',
    indexOn: Array.isArray(r.indexOn) ? r.indexOn.filter((f): f is string => typeof f === 'string' && APP_ROW_FIELD.test(f)).slice(0, 3) : [],
    ...(typeof r.rankBy === 'string' && APP_ROW_FIELD.test(r.rankBy) ? { rankBy: r.rankBy } : {}),
    ...(Number.isInteger(r.maxRows) && (r.maxRows as number) > 0 ? { maxRows: r.maxRows as number } : {}),
    whenFull: oneOf(APP_ROW_WHEN_FULL, r.whenFull) ? r.whenFull : 'refuse',
    ...(Number.isInteger(r.perMinute) && (r.perMinute as number) > 0 ? { perMinute: r.perMinute as number } : {}),
    ...(isObject(r.schema) ? { schema: r.schema } : {}),
    ...(typeof r.holds === 'string' ? { holds: r.holds.slice(0, 200) } : {}),
  }));
}

/** One declared row space by name, defaults filled in, or null when the map declares none by that name. */
export function rowSpaceOf(space: { rows?: unknown } | null | undefined, name: string): AppRowSpaceDecl | null {
  return normalizeRowSpaces(space?.rows).find(r => r.name === name) ?? null;
}

/** From the fewest people to the most, for readers and for appenders. */
const AUDIENCE_RANK: Record<AppSpaceAudience, number> = { builders: 0, members: 1, 'signed-in': 2, public: 3 };
const APPEND_RANK: Record<typeof APP_ROW_APPENDERS[number], number> = { builders: 0, members: 1, users: 2 };

/**
 * Whether `after` opens some part of the app's space to more people than `before` does: a key or a file
 * to more readers, or a row space to more readers or more appenders. What neither declares is for the
 * builders. The audience of a path changes only at a declared prefix, so the prefixes of the two (and the
 * empty one) are every place to compare.
 */
export function opensSpaceWider(
  before: Partial<AppSpaceParts> & { rows?: unknown } | null | undefined, after: Partial<AppSpaceParts> & { rows?: unknown } | null | undefined,
): boolean {
  const partsOf = (space: typeof before): AppSpaceParts => ({ parts: Array.isArray(space?.parts) ? space.parts : [] });
  const [was, now] = [partsOf(before), partsOf(after)];
  const prefixes = new Set(['', ...[...was.parts, ...now.parts].flatMap(p => (typeof p?.prefix === 'string' ? [p.prefix] : []))]);
  for (const kind of ['keys', 'files'] as const) {
    for (const path of prefixes) {
      if (AUDIENCE_RANK[audienceOfPart(now, { kind, path })] > AUDIENCE_RANK[audienceOfPart(was, { kind, path })]) return true;
    }
  }
  return normalizeRowSpaces(after?.rows).some(row => {
    const old = rowSpaceOf(before, row.name);
    return AUDIENCE_RANK[row.audience] > AUDIENCE_RANK[old?.audience ?? 'builders']
      || APPEND_RANK[row.append] > APPEND_RANK[old?.append ?? 'builders'];
  });
}

/** The names of every declared row space, for a refusal that names what exists. */
export function rowSpaceNames(space: { rows?: unknown } | null | undefined): string[] {
  return normalizeRowSpaces(space?.rows).map(r => r.name);
}

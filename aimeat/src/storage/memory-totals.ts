/**
 * @file src/storage/memory-totals.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a principal's kept memory totals count (storage.getMemoryTotals; codebase
 *   analysis 2026-11-03, item C3), in one place for both providers and for services/memory/ceilings.ts.
 *
 *   The totals are kept by the database itself, by triggers on the memory table: PostgreSQL migration
 *   0125_memory_totals.sql and SQLite schema-memory-totals.ts. A trigger sees every statement that
 *   changes a row, the bin, the archive, the TTL sweep and the owner cascade included, in the same
 *   transaction, so the totals cannot drift from the rows the way a count kept by each caller would.
 *
 *   `keys` is what countMemory([owner], { excludePrefixes: MEMORY_COUNT_EXCLUDED_PREFIXES }) answers:
 *   rows not in the bin, not archived, outside the excluded prefixes. `bytes` is what sumMemoryBytes
 *   answers: the size of every row not archived, a row in the bin included, without the kept versions of
 *   published skills (SKILL_VERSION_KEYS). Archived memory takes no space of the memory quota;
 *   archivedMemoryBytes counts it for a limit of its own, and skillVersionBytes counts the versions.
 *
 *   The PostgreSQL migration names these prefixes as literals, because a migration file never changes
 *   once it is on main; test/unit/memory-totals.test.ts holds the two lists equal. A new prefix is a new
 *   migration that replaces the key share function and counts again (0172 is the current one). The byte
 *   share is in 0202, held to SKILL_VERSION_KEYS by test/unit/skill-versions-outside-quota.test.ts.
 * @structure MEMORY_COUNT_EXCLUDED_PREFIXES · SKILL_VERSION_KEYS · isSkillVersionKey · skillVersionKeySql
 * @usage import { MEMORY_COUNT_EXCLUDED_PREFIXES } from '../storage/memory-totals.js';
 * @version-history
 *   2026-12-30 — isSkillVersionKey walks its patterns once over the key (utils/glob-match.ts).
 *   2026-12-26 — The bytes leave out the kept versions of published skills (Jouni, 2026-12-26; security
 *     review portion 81).
 *   2026-12-26 — SQLite counts no bytes for an archived row either (Jouni, 2026-12-26).
 *   2026-12-22 — `notif.` is left out of the key count (security review portion 32, F-a68aeef88b,
 *     F-fff3296da0, F-cb455e921e).
 *   2026-11-04 — Initial (codebase analysis 2026-11-03, item C3).
 */
import { lit, walkGlob, type GlobPart } from '../utils/glob-match.js';

/**
 * Key prefixes the node writes under an owner for parties with no account here, each record with its
 * own expiry (commerce/ucp-guest-checkout.ts, routes/ucp-checkout.ts). They are left out of the
 * owner's key count: an unsigned platform request must not fill the owner's own limit
 * (secaudit2026oct22).
 *
 * `notif.` is the same case: the node writes a notice under its recipient for events other accounts
 * cause, so a message from a stranger must not use up the recipient's keys. How many notices one
 * recipient keeps is bounded in services/notifications/retention.ts.
 */
export const MEMORY_COUNT_EXCLUDED_PREFIXES: readonly string[] = ['commerce.ucp.idem.', 'commerce.ucp.session.', 'notif.'];

/**
 * The keys whose bytes the total leaves out: the versions the node keeps of a published skill
 * (services/skill/refs.ts versionKey and wsVersionKey). Ten kept versions made one skill eleven times its
 * own size in the memory quota (Jouni, 2026-12-26). They have a bound of their own: SKILL_STORE_BYTES
 * (services/skills.ts) for a publish, and the memory quota for any other write to such a key
 * (services/quota/quota.ts heldBytesFor).
 *
 * `*` stands for any run of characters. `except` keeps a file of a skill whose name contains
 * `.versions.` in the total: a skill's name, an organism's id and a workspace's id contain no dot.
 */
export const SKILL_VERSION_KEYS: ReadonlyArray<{ readonly match: string; readonly except: string }> = [
  { match: 'skills.*.versions.*', except: 'skills.*.*.versions.*' },
  { match: 'organism.*.w.*.skills.*.versions.*', except: 'organism.*.*.*.*.*.*.versions.*' },
];

/** `*` here is any run of characters, a line end included, as GLOB and LIKE read it (starPart stops at one). */
const anyRun: GlobPart = { kind: 'run', ok: () => true };
const asParts = (pattern: string): GlobPart[] => [...pattern].map(ch => (ch === '*' ? anyRun : lit(ch)));
const VERSION_KEYS = SKILL_VERSION_KEYS.map(k => ({ match: asParts(k.match), except: asParts(k.except) }));

/** Whether a key is a kept skill version, whose bytes the memory total leaves out. Asked on every memory write. */
export const isSkillVersionKey = (key: string): boolean => VERSION_KEYS.some(k => walkGlob(k.match, key) && !walkGlob(k.except, key));

/**
 * The same question as a SQL condition on `column`: GLOB on SQLite, LIKE on PostgreSQL. The patterns are
 * the constants above, with no quote and no LIKE wildcard of their own, so they stand as literals.
 */
export function skillVersionKeySql(column: string, operator: 'GLOB' | 'LIKE'): string {
  const text = (pattern: string): string => `'${operator === 'LIKE' ? pattern.replace(/\*/g, '%') : pattern}'`;
  return `(${SKILL_VERSION_KEYS.map(k => `(${column} ${operator} ${text(k.match)} AND ${column} NOT ${operator} ${text(k.except)})`).join(' OR ')})`;
}

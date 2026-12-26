/**
 * @file src/services/quota/full-words.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The words of a write refused because it would grow what is stored past a quota: how full
 *   it is, that nothing was stored, and what the person can do. One sentence for a person's memory and
 *   files and for an app's own space, so every surface says the same (Jouni, 2026-12-22).
 *
 *   A quota is about room that stays taken, and a morsel paces what comes back every day, so no text here
 *   names morsels: a write past a quota is refused, and nothing buys it.
 * @structure sizeWords(bytes) · quotaFullWords(what, usedBytes, quotaMb, addingBytes, setting) ·
 *   archiveFullWords(usedBytes, quotaMb, addingBytes, stays) · quotaFiguresOf(message) · quotaDetailsOf(code, message)
 * @usage quotaFullWords('Memory quota exceeded', 10_400_000, 10, 300_000, 'quota.memory_mb')
 * @version-history
 *   v1.1.0 — 2026-12-26 — archiveFullWords, for the operator's limit on archived memory (Jouni, 2026-12-26).
 *   v1.0.1 — 2026-12-23 — The figures are read back in linear time (CodeQL #1912).
 *   v1.0.0 — 2026-12-22 — Initial.
 */

const KB = 1024;
const MB = 1024 * KB;

/** A size as a person reads it: whole kilobytes under a megabyte, else megabytes with two decimals. */
export function sizeWords(bytes: number): string {
  return bytes < MB ? `${Math.max(1, Math.ceil(bytes / KB))} kB` : `${(bytes / MB).toFixed(2)} MB`;
}

export function quotaFullWords(what: string, usedBytes: number, quotaMb: number, addingBytes: number, setting: string): string {
  return `${what}: ${sizeWords(usedBytes)} of ${quotaMb} MB is used, and this write would add ${sizeWords(addingBytes)}. `
    + 'Nothing was stored, and everything that is there already stays. Remove something that is no longer needed, '
    + `or ask the operator of this server for more room (the setting ${setting}).`;
}

/** The operator setting that limits one holder's archived memory (services/memory/ceilings.ts). */
const ARCHIVED_SETTING = 'quota.memory_archived_mb';

/**
 * The words of an archive, or a restore of an archived record, that would grow the archive past its
 * limit. `stays` says what became of the content: "Nothing was archived."
 */
export function archiveFullWords(usedBytes: number, quotaMb: number, addingBytes: number, stays: string): string {
  return `Archived memory quota exceeded: ${sizeWords(usedBytes)} of ${quotaMb} MB is used, and this would add ${sizeWords(addingBytes)} to the archive. `
    + `${stays} Delete archived content you no longer need, or ask the operator of this server for more room (the setting ${ARCHIVED_SETTING}).`;
}

/** What a full quota's refusal says, as values: a page writes its own sentence in the reader's language. */
export interface QuotaFigures {
  /** The operator setting that holds the limit, which also says what is full. */
  setting: string;
  used_bytes: number;
  quota_bytes: number;
  adding_bytes: number;
}

/**
 * The sentence word for word, so a search stops at the first word that differs. A wildcard for the middle
 * read on to the end of the message from every place the sentence seemed to start, and the message can
 * carry a caller's own text. A changed word in {@link quotaFullWords} is changed here too; the unit test
 * reads one back from the other.
 */
const FULL = /: ([\d.]+) (kB|MB) of ([\d.]+) MB is used, and this write would add ([\d.]+) (kB|MB)\. Nothing was stored, and everything that is there already stays\. Remove something that is no longer needed, or ask the operator of this server for more room \(the setting (quota\.[a-z_]+)\)/;

/** The same for {@link archiveFullWords}, up to the words that differ between an archive and a restore. */
const ARCHIVE_FULL = /Archived memory quota exceeded: ([\d.]+) (kB|MB) of ([\d.]+) MB is used, and this would add ([\d.]+) (kB|MB) to the archive\. /;

/**
 * The figures of a sentence {@link quotaFullWords} or {@link archiveFullWords} wrote, or null for any other. The refusal passes some
 * sixty callers as a status, a code and a sentence, so the envelope reads the figures back here, beside
 * the words that carry them, and `error.details.quota` is on every answer without a change in each caller.
 */
export function quotaFiguresOf(message: string): QuotaFigures | null {
  const m = FULL.exec(message) ?? ARCHIVE_FULL.exec(message);
  if (!m) return null;
  const bytes = (n: string, unit: string): number => Math.round(Number(n) * (unit === 'MB' ? MB : KB));
  return { setting: m[6] ?? ARCHIVED_SETTING, used_bytes: bytes(m[1]!, m[2]!), quota_bytes: bytes(m[3]!, 'MB'), adding_bytes: bytes(m[4]!, m[5]!) };
}

/** The `details` of a refusal for a full quota, or undefined for any other. */
export function quotaDetailsOf(code: string, message: string): { quota: QuotaFigures } | undefined {
  const quota = code === 'QUOTA_EXCEEDED' ? quotaFiguresOf(message) : null;
  return quota ? { quota } : undefined;
}

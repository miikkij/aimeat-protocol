/**
 * @file src/storage/backup/restore-left.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the restores of this server left different from the database they replaced, and what
 *   to do with it when an earlier state of the same server is put back.
 *
 *   WHY. A restore keeps what ended ended by reading the database it replaces, and there a value a person
 *   changed after an earlier restore looks the same as a value that restore put there. Somebody goes back
 *   to the copy a restore made: a role taken away after the restore has to stay away, and an attached
 *   server that came back switched off only because the backup was older has to be on again.
 *
 *   THE NOTE names, per right (ended-rights.ts), three things. `cells`: a value of the backup that stands
 *   in place of another one, as a digest. `taken`: a row the restore took away. `brought`: an account only
 *   the backup had. Everything else in the database is as somebody left it. Rows, columns and values stand
 *   in it as digests, never as themselves, and it is a private file (services/node-backup/internal/history.ts).
 *
 *   THE NARROWER RIGHT. When nothing says which of two sides is newer, a list of permissions is what both
 *   allow, a switch is on when both have it on, and a stop on either side counts.
 * @structure RestoreLeft · digestOf · differs · pick · noteCells · beforeTheRestores · narrowerOf
 * @usage const was = beforeTheRestores(right, backupRow, presentRow, left.cells.Agent?.[digestOf(id)]);
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial: going back to the copy a restore made (security review portion 61b).
 */
import { createHash } from 'node:crypto';
import { logger } from '../../utils/logger.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import type { Narrower, Right } from './ended-rights.js';
import type { Row, Value } from './rights-db.js';

/** Column name to the digest of the value a restore put there. */
export type Cells = Record<string, string>;

/** Each table by its PostgreSQL name, each row by the digest of its key. */
export interface RestoreLeft {
  /** Digests of the account names that came back with a backup and were not here, or were another account. */
  brought: string[];
  /** Rows that were here and are not in the backup. */
  taken: Record<string, string[]>;
  /** Values that the backup's took the place of. */
  cells: Record<string, Record<string, Cells>>;
}

/** The backup's table has no such column. The next start may add it, with a value of its own. */
const NO_COLUMN = '-';

export function digestOf(value: Value | undefined): string {
  if (value === null || value === undefined) return '';
  return createHash('sha256').update(value instanceof Buffer ? value : String(value)).digest('base64url').slice(0, 16);
}

export const differs = (a: Value | undefined, b: Value | undefined): boolean => (a instanceof Buffer && b instanceof Buffer ? !a.equals(b) : a !== b);
export const pick = (row: Row, names: string[]): Row => Object.fromEntries(names.filter(n => n in row).map(n => [n, row[n]]));

const given = (v: Value | undefined): boolean => v !== null && v !== undefined;

/**
 * The cells of one restored row that hold the backup's value and not a person's. `backup` is the row as the
 * backup has it, `row` as it is after the restore, `present` as it was before; `earlier` what the restores
 * before this one noted of it. Null when there are none.
 */
export function noteCells(columns: string[], backup: Row, row: Row, present: Row | undefined, earlier: Cells | undefined): Cells | null {
  const cells: Cells = {};
  for (const column of columns) {
    if (!(column in row)) {
      if (given(present?.[column])) cells[column] = NO_COLUMN;
      continue;
    }
    const mine = digestOf(row[column]);
    const replaced = !differs(row[column], backup[column]) && (!present || differs(present[column] ?? null, row[column]));
    if (replaced || earlier?.[column] === mine) cells[column] = mine;
  }
  return Object.keys(cells).length ? cells : null;
}

/** Nobody changed the value since a restore put it there. */
function asLeft(value: Value | undefined, mark: string | undefined): boolean {
  if (mark === undefined) return false;
  // A column the start added after the restore: empty, or the plain value a new column gets.
  if (mark === NO_COLUMN) return !given(value) || ['', '0', 'false', '[]', '{}'].includes(String(value));
  return digestOf(value) === mark;
}

/**
 * The present row as if the restores had not touched it: a cell that is still as one left it takes the
 * value of `backup`, an earlier state of the same server. A sealed secret and what describes it go
 * together, and never to an address the secret was not made for.
 */
export function beforeTheRestores(right: Right, backup: Row, present: Row, cells: Cells | undefined): Row {
  if (!cells) return present;
  const left = (column: string) => column in backup && asLeft(present[column], cells[column]);
  const { sealed } = right;
  const together = sealed?.secrets.some(column => cells[column] !== undefined) ? [...sealed.secrets, ...sealed.with ?? []] : [];
  const row = { ...present, ...pick(backup, Object.keys(cells).filter(column => !together.includes(column) && left(column))) };
  if (!sealed || together.length === 0) return row;
  const changed = sealed.secrets.some(column => !left(column) && differs(backup[column], present[column]));
  const address = sealed.address === undefined || !differs(backup[sealed.address], row[sealed.address]);
  return changed || !address ? row : { ...row, ...pick(backup, together) };
}

/** A list as either database keeps it: JSON text, or PostgreSQL's own `{a,"b c"}`. Null when it is no list of words. */
function wordsOf(value: Value | undefined): string[] | null {
  if (!given(value)) return [];
  const text = String(value);
  if (text.startsWith('{')) return [...text.slice(1, -1).matchAll(/"((?:[^"\\]|\\.)*)"|([^,]+)/g)].map(m => (m[1] === undefined ? m[2] : m[1].replace(/\\(.)/g, '$1')));
  if (!text.startsWith('[')) return null;
  try {
    const list = JSON.parse(text) as unknown[];
    return list.every(w => typeof w === 'string') ? list : null;
  } catch (err) {
    logger.warn('restore: a list of permissions cannot be read, so the backup\'s stays', { error: String(err) });
    return null;
  }
}

/** What both lists allow, a wide permission counting for the narrow ones under it. In the form of `a`. */
function bothAllow(a: Value, b: Value): Value {
  const [mine, theirs] = [wordsOf(a), wordsOf(b)];
  if (!mine || !theirs) return a;
  const words = [...new Set([...mine.filter(w => scopeIsCovered(theirs, w)), ...theirs.filter(w => scopeIsCovered(mine, w))])];
  if (words.length === mine.length && words.every(w => mine.includes(w))) return a;
  if (words.length === 0 && !given(b)) return b;
  return String(a).startsWith('{') ? `{${words.map(w => `"${w.replace(/(["\\])/g, '\\$1')}"`).join(',')}}` : JSON.stringify(words);
}

const isOff = (v: Value): boolean => v === 0 || v === 'false' || v === 'f';

/** The narrower of the backup's value and the present one, column by column, where the two differ. */
export function narrowerOf(rules: Record<string, Narrower>, backup: Row, present: Row): Row {
  const set: Row = {};
  for (const [column, rule] of Object.entries(rules)) {
    if (!(column in backup) || !(column in present) || !differs(backup[column], present[column])) continue;
    const [there, here] = [backup[column], present[column]];
    const value = rule === 'list' ? bothAllow(there, here) : rule === 'switch' ? (isOff(here) ? here : there) : given(there) ? there : here;
    if (differs(there, value)) set[column] = value;
  }
  return set;
}

/**
 * @file src/services/folder-share/internal/list-facts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a search says of a folder without its list: how many files and tables it has, the time
 *   of the newest one, its first names, and which groups of three letters are in its paths. A word whose
 *   groups are not all there is in no path, so the list of the folder is not read for it. Some ten
 *   kilobytes for a folder of any size, where the list of a hundred thousand files is some twenty megabytes
 *   and more.
 * @structure ListFacts · factsOf(files) · sizeOfFacts(facts)
 * @usage if (words.some(facts.mayHold)) files = await folderFilesOf(deps, row);
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review, portion 90).
 */
import { loopTurns } from '../../../utils/loop-turns.js';
import type { FileEntry } from '../contract.js';
import { isTable } from '../rules.js';

export interface ListFacts {
  files: number;
  tables: number;
  /** The time of the newest file, as its computer says it; 0 for none. */
  newest: number;
  /** The first paths of the list. */
  first: string[];
  /** Whether a path of the folder may have the word, given in lower case. False is certain. */
  mayHold: (word: string) => boolean;
}

const LETTERS = 8192;
const FIRST = 5;
const GROUP = 3;
/** Characters read before the event loop has its turn. */
const TURN = 128 * 1024;

const groupAt = (s: string, i: number): number =>
  Math.imul(Math.imul(Math.imul(s.charCodeAt(i), 0x9e3779b1) ^ s.charCodeAt(i + 1), 0x85ebca6b) ^ s.charCodeAt(i + 2), 0xc2b2ae35) >>> 16;

export async function factsOf(files: readonly FileEntry[]): Promise<ListFacts> {
  let tables = 0;
  let newest = 0;
  // One bit for each of 65 536 groups of three letters.
  const letters = new Uint8Array(LETTERS);
  const turn = loopTurns(TURN);
  for (const f of files) {
    if (isTable(f.p)) tables++;
    if (f.m > newest) newest = f.m;
    const p = f.p.toLowerCase();
    for (let i = 0; i + GROUP <= p.length; i++) {
      const g = groupAt(p, i);
      letters[g >> 3]! |= 1 << (g & 7);
    }
    if (turn.due(p.length)) await turn.take();
  }
  return { files: files.length, tables, newest, first: files.slice(0, FIRST).map(f => f.p), mayHold: askOf(letters, files.length > 0) };
}

// Made here and not in factsOf, so that what is kept does not hold the list itself.
const askOf = (letters: Uint8Array, any: boolean) => (word: string): boolean => {
  for (let i = 0; i + GROUP <= word.length; i++) {
    const g = groupAt(word, i);
    if (!(letters[g >> 3]! & (1 << (g & 7)))) return false;
  }
  return any;
};

export const sizeOfFacts = (f: ListFacts): number => LETTERS + f.first.reduce((n, p) => n + p.length * 2, 200);

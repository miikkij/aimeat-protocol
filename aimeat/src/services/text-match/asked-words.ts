/**
 * @file src/services/text-match/asked-words.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Many asked words at once: which of them is this word of a text? The answer is the one
 *   ./purpose-match.ts gives word by word (`likeness` above 0), without comparing every asked word with
 *   every word of the text: the asked words are kept by what a word they are met by has to hold, and only
 *   those candidates are compared.
 *
 *   WHAT A MET WORD HOLDS, case by case of `likeness`: the asked word itself; its stem; for an asked word
 *   of three or four letters, that word as its beginning; for a longer one its first five letters somewhere,
 *   or its first four letters as the whole word. A new case in `likeness` needs its line in `like()`;
 *   test/unit/saved-search-new-files.test.ts compares the two on random words.
 * @structure AskedWords — add(word) · like(found) · words · work
 * @usage const asked = new AskedWords(); const id = asked.add('harbour'); asked.like('harbours'); // [id]
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial, for the new files of shared folders (security review, portion 90).
 */
import { likeness, stem } from './purpose-match.js';

/** An asked word this long is met by its beginning in the middle of a word too. */
const START = 5;

const push = (map: Map<string, number[]>, key: string, id: number): void => {
  const at = map.get(key);
  if (at) at.push(id); else map.set(key, [id]);
};

export class AskedWords {
  /** The asked words; a word's id is its place here. */
  readonly words: string[] = [];
  /** Comparisons made so far, in characters, for a caller that divides its work into parts. */
  work = 0;
  private readonly stems: string[] = [];
  private readonly byWord = new Map<string, number>();
  private readonly byStem = new Map<string, number[]>();
  private readonly byStart = new Map<string, number[]>();
  private readonly byFour = new Map<string, number[]>();

  /** The id of an asked word, the same for the same word. */
  add(word: string): number {
    const known = this.byWord.get(word);
    if (known !== undefined) return known;
    const id = this.words.push(word) - 1;
    this.stems.push(stem(word));
    this.byWord.set(word, id);
    push(this.byStem, this.stems[id]!, id);
    if (word.length >= START) {
      push(this.byStart, word.slice(0, START), id);
      push(this.byFour, word.slice(0, 4), id);
    }
    return id;
  }

  /** The ids of the asked words that this word of a text meets, in no order. */
  like(found: string): number[] {
    this.work += found.length;
    const met = new Set<number>();
    const asOne = (word: string): void => { const id = this.byWord.get(word); if (id !== undefined) this.compare(id, found, met); };
    asOne(found);
    if (found.length > 3) asOne(found.slice(0, 3));
    if (found.length > 4) asOne(found.slice(0, 4));
    const lists = new Set<number[]>();
    const list = (l: number[] | undefined): void => { if (l) lists.add(l); };
    list(this.byStem.get(stem(found)));
    if (found.length === 4) list(this.byFour.get(found));
    for (let i = 0; i + START <= found.length; i++) list(this.byStart.get(found.slice(i, i + START)));
    for (const ids of lists) for (const id of ids) this.compare(id, found, met);
    return [...met];
  }

  private compare(id: number, found: string, met: Set<number>): void {
    if (met.has(id)) return;
    this.work += 8 + (found.length >> 3);
    if (likeness(this.words[id]!, this.stems[id]!, found) > 0) met.add(id);
  }
}

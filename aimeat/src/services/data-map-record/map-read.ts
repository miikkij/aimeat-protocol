/**
 * @file src/services/data-map-record/map-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reads the parts of a stored data map without trusting their types. A map is a record its
 *   owner writes, and a map written to a shape of its own is kept as written, so a field can hold
 *   anything: a list where a text belongs, a text where a list belongs, an entry that is null. A read
 *   that covers every app of the node must give an answer for the other apps too. What is not of the
 *   expected type reads as nothing here: a text that is no text is empty, a list that is no list has no
 *   entries.
 *
 *   WHAT A ROW SAYS ABOUT PERSONAL DATA is read here and nowhere else. The compliance reads each had a
 *   test of their own, and `personalData: true` was a yes in two of them and nothing in the others, so
 *   the same row needed a record of processing in one table and was absent from the next.
 * @structure textOf() · shownValue() · cutText() · entriesOf() · heldRows() · heldUnreadable() · leavesOf() · aiAnswersOf() · familyOf() · personalMarkOf()
 * @usage for (const r of heldRows(map)) if (personalMarkOf(r) === 'yes') names.push(familyOf(r));
 * @version-history
 *   v1.1.0 — 2026-12-26 — shownValue(), cutText() and entriesOf(), for the map check and the stamp
 *     (security review portion 72, F-760228e523).
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 52, F-69c6e23fb5 and coherence C2).
 */
import type { DataMap, DataMapRow } from './data-map-types.js';

/** A value as text, or '' when it is no text. */
export const textOf = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * Any value as words for a message. String() throws on an object whose `toString` is no function, which
 * a stored JSON value can hold, so what is no text is written as JSON.
 */
export const shownValue = (v: unknown): string => (typeof v === 'string' ? v : (JSON.stringify(v) ?? String(v)));

/** The start of a text, `max` characters with the mark that says it goes on, and never half of a character pair. */
export function cutText(s: string, max: number): string {
  if (s.length <= max) return s;
  const start = s.slice(0, max - 3);
  return `${/[\uD800-\uDBFF]$/.test(start) ? start.slice(0, -1) : start}...`;
}

/** A field's entries: the list itself, one value where a list belongs as the one entry, nothing as none. */
export const entriesOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The map's rows that are rows at all. */
export function heldRows(map: Pick<DataMap, 'held'> | null | undefined): DataMapRow[] {
  const held: unknown = map?.held;
  return Array.isArray(held) ? held.filter(isRecord) as unknown as DataMapRow[] : [];
}

/** True when the map's rows, or some of them, are of a type no reader can use: the map says something about data, and nobody can tell what. */
export function heldUnreadable(map: Pick<DataMap, 'held'> | null | undefined): boolean {
  const held: unknown = map?.held;
  return held !== undefined && held !== null && (!Array.isArray(held) || !held.every(isRecord));
}

/** What leaves the app, one sentence each: `{ what, to }`, or the plain sentence an AI may have written. */
export function leavesOf(map: Pick<DataMap, 'leaves'> | null | undefined): Array<{ to: string; text: string }> {
  const leaves: unknown = map?.leaves;
  if (!Array.isArray(leaves)) return [];
  return leaves.flatMap((l: unknown) => {
    if (typeof l === 'string') return l.trim() ? [{ to: l, text: l }] : [];
    if (!isRecord(l)) return [];
    const [what, to] = [textOf(l.what), textOf(l.to)];
    return what || to ? [{ to, text: `${what || '(unnamed)'} → ${to || '(unnamed)'}` }] : [];
  });
}

/** The maker's answers to the EU AI Act questions, by question id; none when the map holds no set of them. */
export function aiAnswersOf(map: Pick<DataMap, 'aiAct'> | null | undefined): NonNullable<DataMap['aiAct']>['answers'] {
  const statement: unknown = map?.aiAct;
  const answers = isRecord(statement) ? statement.answers : undefined;
  return (isRecord(answers) ? answers : {}) as NonNullable<DataMap['aiAct']>['answers'];
}

/** The row's key family: `what`, or `key` in a map that named it so. */
export function familyOf(row: DataMapRow): string {
  return textOf(row.what) || textOf((row as DataMapRow & { key?: unknown }).key) || '(unnamed)';
}

/**
 * What one row says about personal data, with the spellings maps use: a boolean, `maybe`, `unknown`. A
 * row with no mark, or with a word the node does not know, is read for what it does say: a family that
 * is `schema:Person` is about people, and any other family is unsaid, never a "no".
 */
export function personalMarkOf(row: DataMapRow): 'yes' | 'no' | 'unstated' {
  const mark: unknown = row.personalData;
  if (mark === 'yes' || mark === true) return 'yes';
  if (mark === 'no' || mark === false) return 'no';
  if (mark === 'unstated') return 'unstated';
  return row.isA === 'schema:Person' ? 'yes' : 'unstated';
}

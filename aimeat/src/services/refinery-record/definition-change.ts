/**
 * @file src/services/refinery-record/definition-change.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a write changes in a mail refinery's definition, as far as the owner is asked about
 *   it (definition-ask.ts): where the batch reads and files, and which mail it takes and what it keeps
 *   of each message. Pure functions, so every rule here is a unit test.
 *
 *   TWO KINDS OF FIELD. The destination (DESTINATION_FIELDS) is asked about as a whole when any part of
 *   it changes. The selection (SELECTION_FIELDS: the search, the start date and the kinds of mail)
 *   is asked about only when it can take in more than before, field by field: a word added to the
 *   search, a later start date and a kind taken out narrow it, and are saved at once.
 * @structure DESTINATION_FIELDS · SELECTION_FIELDS · changedDestination · widenedSelection · kindsSummary · shown
 * @usage const widened = widenedSelection(oldDefinition, nextDefinition);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial; DESTINATION_FIELDS moved here from definition-ask.ts (security review
 *     portion 42, F-c4688abc44).
 */
import { DEFAULT_CLASS_IDS } from '../../data/refinery-classes.js';
import { isGraph } from './message.js';

/** The fields that decide which mailbox is read and where its rows, and its text, are filed. */
export const DESTINATION_FIELDS = ['connectionId', 'provider', 'organismId', 'workspaceId', 'spaces', 'keepText'] as const;
/** The fields that decide which of its mail is read, and what is kept of each message. */
export const SELECTION_FIELDS = ['query', 'since', 'classes'] as const;
export type SelectionField = typeof SELECTION_FIELDS[number];

type Json = Record<string, unknown>;
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The destination fields that differ between the two definitions. */
export function changedDestination(old: Json | null, next: Json): string[] {
  return DESTINATION_FIELDS.filter((f) => !same(old?.[f], next[f]));
}

/** A search word that can only leave mail out: a plain word, or a plain word in one part of the message. */
const PLAIN_WORD = /^-?(?:(?:from|to|cc|subject|label|has|filename|category):)?[\p{L}\p{N}@._-]+$/iu;
const OPERATOR = /^(?:or|and|around)$/i;
const words = (q: string): string[] | null => {
  const list = q.split(/\s+/).filter(Boolean);
  return list.every((w) => PLAIN_WORD.test(w) && !OPERATOR.test(w)) ? list.map((w) => w.toLowerCase()) : null;
};

/**
 * Whether the new search can take in mail the old one left out. Every word of a Gmail search must be
 * met, so a search that keeps each old word and adds plain ones takes in no more. An Outlook search
 * replaces the start date (pipeline.ts runBatch), so any change of it is asked about.
 */
function queryWidens(old: Json, next: Json): boolean {
  const before = String(old.query ?? '');
  const after = String(next.query ?? '');
  if (before.trim() === after.trim()) return false;
  if (isGraph(String(next.provider ?? '')) || isGraph(String(old.provider ?? ''))) return true;
  const had = words(before);
  const has = words(after);
  return !had || !has || !had.every((w) => has.includes(w));
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
function sinceWidens(old: Json, next: Json): boolean {
  if (same(old.since, next.since)) return false;
  const [before, after] = [String(old.since ?? ''), String(next.since ?? '')];
  return !(ISO_DAY.test(before) && ISO_DAY.test(after) && after >= before);
}

const kindsOf = (def: Json): unknown[] => (Array.isArray(def.classes) ? def.classes : [...DEFAULT_CLASS_IDS]);
/** The kinds of `next` that `old` does not have in the same words: new ones and changed ones. */
function newKinds(old: Json, next: Json): unknown[] {
  const had = new Set(kindsOf(old).map((k) => JSON.stringify(k)));
  return kindsOf(next).filter((k) => !had.has(JSON.stringify(k)));
}

/** The selection fields through which the new definition can read, or keep, more than the old one. */
export function widenedSelection(old: Json | null, next: Json): SelectionField[] {
  // With no definition before, everything the new one names is new.
  if (!old) return SELECTION_FIELDS.filter((f) => f in next);
  return SELECTION_FIELDS.filter((f) => (f === 'query' ? queryWidens(old, next)
    : f === 'since' ? sinceWidens(old, next) : newKinds(old, next).length > 0));
}

/** A value the writer chose, as it is shown in a question: one line, no control characters, cut to `max`. */
export function shown(value: unknown, max = 120): string {
  const line = String(value ?? '').replace(/[\p{C}\s]+/gu, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/**
 * The kinds of the new definition as a person reads them, the new ones first so a cut never hides
 * them behind the old: each id, and for a kind that is new and the writer's own, the fields the
 * model reads from the mail for it, with what each is told to hold.
 */
export function kindsSummary(old: Json | null, next: Json): string {
  const fresh = newKinds(old ?? { classes: [] }, next);
  const added = new Set(fresh.map((k) => JSON.stringify(k)));
  const kinds = [...fresh, ...kindsOf(next).filter((k) => !added.has(JSON.stringify(k)))].map((k) => {
    if (typeof k === 'string') return shown(k, 40);
    const own = (k && typeof k === 'object' ? k : {}) as Json;
    const id = shown(own.id, 40) || '?';
    if (!added.has(JSON.stringify(k)) || !Array.isArray(own.fields)) return id;
    const fields = (own.fields as unknown[]).map((f) => {
      const field = (f && typeof f === 'object' ? f : {}) as Json;
      const what = shown(field.describe, 100);
      return `${shown(field.name, 40) || '?'}${what ? ` = ${what}` : ''}`;
    });
    return `${id} (${fields.join('; ')})`;
  });
  return shown(kinds.join(', '), 900);
}

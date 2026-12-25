/**
 * @file src/storage/providers/sqlite/repos/named-in-others-erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite SQL that takes an erased account's name out of the values of other people's
 *   records: the marks on board posts and messages, the links of contact cards, the names in a
 *   classification label, and the approvals of an organism. What a value becomes is decided in
 *   ../../../erased-names.ts; the columns that are deleted or renamed by one list are in
 *   account-records-erasure.ts. Runs inside the caller's transaction, with no await between a read and
 *   its write. The PostgreSQL twin is postgres-kysely/methods/named-in-others-erasure.ts.
 * @structure eraseNamesInOthersRecords(db, name, ghiis, pseudonym, upTo?)
 * @usage eraseNamesInOthersRecords(this.db, name, ghiis, pseudonym);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 59, F-e8f33f27eb, F-29bd08f5de, F-1b581e15b8, C3).
 */
import type Database from 'better-sqlite3';
import { partyIdentities } from '../../../erased-party.js';
import {
  approvalWithoutParty, erasedNames, labelWithoutParty, namePatterns, withoutPartyMarks,
  type ApprovalNames, type ErasedNames, type LabelNames,
} from '../../../erased-names.js';
import type { Reactions } from '../../../board-changes.js';

const parsed = <T>(text: string | null): T | null => (text === null ? null : JSON.parse(text) as T);
const stored = (value: unknown): string | null => (value === null || value === undefined ? null : JSON.stringify(value));

/** `column LIKE ?` once per pattern, joined with OR. The columns are fixed names, never a caller's. */
const likeAny = (columns: string[], patterns: string[]): { test: string; values: string[] } => ({
  test: columns.flatMap(c => patterns.map(() => `${c} LIKE ? ESCAPE '\\'`)).join(' OR ') || '0',
  values: columns.flatMap(() => patterns),
});
const inList = (column: string, values: string[]): string => `${column} IN (${values.map(() => '?').join(', ')})`;

/** The party's marks leave every post of somebody else; the other marks stay. */
function eraseMarks(db: Database.Database, patterns: string[], who: ErasedNames): number {
  const named = likeAny(['reactions'], patterns);
  const rows = db.prepare(`SELECT boardId, id, reactions FROM board_posts WHERE ${named.test}`).all(...named.values) as Array<{ boardId: string; id: string; reactions: string }>;
  let touched = 0;
  for (const r of rows) {
    const left = withoutPartyMarks(parsed<Reactions>(r.reactions) ?? {}, who);
    if (!left) continue;
    touched += db.prepare('UPDATE board_posts SET reactions = ? WHERE boardId = ? AND id = ?').run(JSON.stringify(left), r.boardId, r.id).changes;
  }
  return touched;
}

/** The names in the labels of content that stays. The label, its times and its texts stay. */
function eraseLabelNames(db: Database.Database, exact: string[], suffix: string[], patterns: string[], who: ErasedNames): number {
  const agents = likeAny(['setBy'], suffix), named = likeAny(['suggestion', 'history'], patterns);
  const rows = db.prepare(`SELECT id, setBy, suggestion, history, updatedAt FROM content_labels WHERE ${inList('setBy', exact)} OR ${agents.test} OR ${named.test}`)
    .all(...exact, ...agents.values, ...named.values) as Array<{ id: string; setBy: string; suggestion: string | null; history: string; updatedAt: string }>;
  let touched = 0;
  for (const r of rows) {
    const left = labelWithoutParty({
      setBy: r.setBy, suggestion: parsed<LabelNames['suggestion']>(r.suggestion), history: parsed<LabelNames['history']>(r.history) ?? [], updatedAt: r.updatedAt,
    }, who);
    if (!left) continue;
    touched += db.prepare('UPDATE content_labels SET setBy = ?, suggestion = ?, history = ? WHERE id = ?')
      .run(left.setBy, stored(left.suggestion), JSON.stringify(left.history), r.id).changes;
  }
  return touched;
}

type ApprovalRow = Omit<ApprovalNames, 'arguments'> & { id: string; arguments: string | null; createdAt: string; updatedAt: string; decidedAt: string | null };

/** The party's undecided questions go; a decision, and a question of somebody else, stay without the name. */
function eraseApprovalNames(db: Database.Database, exact: string[], suffix: string[], patterns: string[], who: ErasedNames): number {
  const agents = likeAny(['actor', 'decidedBy'], suffix), named = likeAny(['prompt', 'resolutionNote', 'arguments'], patterns);
  const rows = db.prepare(`SELECT id, actor, status, decidedBy, prompt, resolutionNote, arguments, createdAt, updatedAt, decidedAt FROM pending_approvals
    WHERE ${inList('actor', exact)} OR ${inList('decidedBy', exact)} OR ${agents.test} OR ${named.test}`)
    .all(...exact, ...exact, ...agents.values, ...named.values) as ApprovalRow[];
  let touched = 0;
  for (const r of rows) {
    const left = approvalWithoutParty({ ...r, arguments: parsed<Record<string, unknown>>(r.arguments) }, who);
    if (!left) continue;
    touched += left === 'delete'
      ? db.prepare('DELETE FROM pending_approvals WHERE id = ?').run(r.id).changes
      : db.prepare('UPDATE pending_approvals SET actor = ?, decidedBy = ?, prompt = ?, resolutionNote = ?, arguments = ? WHERE id = ?')
        .run(left.actor, left.decidedBy, left.prompt, left.resolutionNote, stored(left.arguments), r.id).changes;
  }
  return touched;
}

/** The party's marks on messages. `byAgent` names an agent of the one who marked, so it goes with the row. */
function eraseMessageMarks(db: Database.Database, exact: string[], upTo: string | null): number {
  return db.prepare(`DELETE FROM direct_message_reactions WHERE ${inList('reactorGhii', exact)} AND createdAt <= COALESCE(?, createdAt)`).run(...exact, upTo).changes;
}

/**
 * The cards of other people's contact books lose the link to the account, so the next mail goes to the
 * address the card holds. The card, the address, its hash and the opt-out stay: when the person proves
 * the address again, the card is linked again (services/contacts.ts promoteContactsForVerifiedEmail).
 */
function eraseContactLinks(db: Database.Database, exact: string[], upTo: string | null): number {
  return db.prepare(`UPDATE outbound_contacts SET ghii = NULL WHERE ${inList('ghii', exact)} AND updatedAt <= COALESCE(?, updatedAt)`).run(...exact, upTo).changes;
}

/**
 * Take the account's name out of the values of other people's records. Returns the rows touched.
 * `upTo` is for the pass after the erasure's commit, like eraseNamedPlaces: what was written up to then,
 * when a new holder's account was made, or everything when it is null.
 */
export function eraseNamesInOthersRecords(
  db: Database.Database, name: string, ghiis: string[], pseudonym: string, upTo: string | null = null,
): number {
  const { exact, suffixPatterns } = partyIdentities(name, ghiis);
  const patterns = namePatterns(name, ghiis);
  const who = erasedNames(name, ghiis, pseudonym, upTo);
  // A mark holds no time, so with a new holder of the name nothing says whose it is.
  return (upTo === null ? eraseMarks(db, patterns, who) : 0)
    + eraseLabelNames(db, exact, suffixPatterns, patterns, who)
    + eraseApprovalNames(db, exact, suffixPatterns, patterns, who)
    + eraseMessageMarks(db, exact, upTo)
    + eraseContactLinks(db, exact, upTo);
}

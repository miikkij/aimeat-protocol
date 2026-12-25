/**
 * @file src/storage/providers/sqlite/repos/names-left-in-others.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite SQL for the names that account erasures before 2026-12-25 left in other people's
 *   records: one page of one part, and the operator's decision on one name. What a row becomes is decided
 *   in ../../../names-left.ts. Runs inside the caller's transaction, with no await between a read and its
 *   write. The PostgreSQL twin is postgres-kysely/methods/names-left-in-others.ts.
 * @structure settleNamesLeftIn(db, input) · settleNamesOlderThanHolderIn(db, input)
 * @usage return this.db.transaction(() => settleNamesLeftIn(this.db, input))();
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 59, rows of older erasures).
 */
import type Database from 'better-sqlite3';
import type { Reactions } from '../../../board-changes.js';
import type { ApprovalNames, LabelNames } from '../../../erased-names.js';
import {
  LeftNames, holdersFrom, labellers, markers, namesIn, type HolderRow, type LeftNamesInput, type LeftNamesPage,
} from '../../../names-left.js';
import { logger } from '../../../../utils/logger.js';
import { eraseNamesInOthersRecords } from './named-in-others-erasure.js';

type Db = Database.Database;
type Page = LeftNamesInput & { atNode: string; inJson: string };

const stored = (value: unknown): string | null => (value === null || value === undefined ? null : JSON.stringify(value));
/** A stored JSON value, or `other` when the text holds none: such a row stays as it is. */
function parsed<T>(text: string | null, other: T): T {
  if (text === null) return other;
  try {
    return (JSON.parse(text) as T | null) ?? other;
  } catch (err) {
    logger.warn('names of erased accounts: a JSON column did not parse, its row stays as it is', { error: String(err) });
    return other;
  }
}

/** The accounts and the profiles that hold these names now. */
function holdersOf(db: Db, names: string[], nodeId: string): Map<string, number> {
  const owner = db.prepare('SELECT createdAt FROM owners WHERE name = ?');
  const profile = db.prepare('SELECT createdAt FROM ghiis WHERE ownerName = ? OR ghii = ?');
  const rows: HolderRow[] = [];
  for (const name of names) {
    for (const r of owner.all(name) as Array<{ createdAt: string }>) rows.push({ name, kind: 'owner', createdAt: r.createdAt });
    for (const r of profile.all(name, `${name}@${nodeId}`) as Array<{ createdAt: string }>) rows.push({ name, kind: 'profile', createdAt: r.createdAt });
  }
  return holdersFrom(rows);
}

/** Look up the holders of a page's names, let `settle` change each row, and say where the next page begins. */
function page<Row>(
  db: Db, input: Page, rows: Row[], key: (r: Row) => string[], identities: (r: Row) => Array<string | null | undefined>,
  settle: (r: Row, names: LeftNames) => number,
): LeftNamesPage {
  const names = new LeftNames(input.nodeId, holdersOf(db, namesIn(rows.flatMap(identities), input.nodeId), input.nodeId), input.pseudonymOf);
  let changed = 0;
  for (const r of rows) changed += settle(r, names);
  return { next: rows.length < input.limit ? null : key(rows[rows.length - 1]), changed, older: names.older };
}

function contacts(db: Db, p: Page): LeftNamesPage {
  const rows = db.prepare(`SELECT id, ghii, updatedAt FROM outbound_contacts WHERE ghii LIKE ? ESCAPE '\\' AND id > ? ORDER BY id LIMIT ?`)
    .all(p.atNode, p.after?.[0] ?? '', p.limit) as Array<{ id: string; ghii: string; updatedAt: string }>;
  const clear = db.prepare('UPDATE outbound_contacts SET ghii = NULL WHERE id = ?');
  return page(db, p, rows, r => [r.id], r => [r.ghii], (r, names) => (names.contact(r) ? clear.run(r.id).changes : 0));
}

type Single = { id: string; who: string; at: string | null };

function helpAnswers(db: Db, p: Page): LeftNamesPage {
  const rows = db.prepare(`SELECT id, answeredBy AS who, COALESCE(closedAt, updatedAt) AS at FROM help_questions
    WHERE answeredBy LIKE ? ESCAPE '\\' AND id > ? ORDER BY id LIMIT ?`).all(p.atNode, p.after?.[0] ?? '', p.limit) as Single[];
  const clear = db.prepare('UPDATE help_questions SET answeredBy = NULL, version = version + 1 WHERE id = ?');
  return page(db, p, rows, r => [r.id], r => [r.who], (r, names) => (names.single(r.who, r.at) ? clear.run(r.id).changes : 0));
}

function helpReferrals(db: Db, p: Page): LeftNamesPage {
  const rows = db.prepare(`SELECT id, referredTo AS who, outcomeAt AS at FROM help_routes
    WHERE referredTo LIKE ? ESCAPE '\\' AND id > ? ORDER BY id LIMIT ?`).all(p.atNode, p.after?.[0] ?? '', p.limit) as Single[];
  const clear = db.prepare('UPDATE help_routes SET referredTo = NULL WHERE id = ?');
  return page(db, p, rows, r => [r.id], r => [r.who], (r, names) => (names.single(r.who, r.at) ? clear.run(r.id).changes : 0));
}

function messageMarks(db: Db, p: Page): LeftNamesPage {
  const rows = db.prepare(`SELECT messageId, reaction, reactorGhii, createdAt FROM direct_message_reactions
    WHERE reactorGhii LIKE ? ESCAPE '\\' AND (messageId, reaction, reactorGhii) > (?, ?, ?) ORDER BY messageId, reaction, reactorGhii LIMIT ?`)
    .all(p.atNode, ...(p.after ?? ['', '', '']), p.limit) as Array<{ messageId: string; reaction: string; reactorGhii: string; createdAt: string }>;
  const remove = db.prepare('DELETE FROM direct_message_reactions WHERE messageId = ? AND reaction = ? AND reactorGhii = ?');
  return page(db, p, rows, r => [r.messageId, r.reaction, r.reactorGhii], r => [r.reactorGhii],
    (r, names) => (names.single(r.reactorGhii, r.createdAt) ? remove.run(r.messageId, r.reaction, r.reactorGhii).changes : 0));
}

function boardMarks(db: Db, p: Page): LeftNamesPage {
  const rows = (db.prepare(`SELECT boardId, id, reactions FROM board_posts
    WHERE reactions LIKE ? ESCAPE '\\' AND (boardId, id) > (?, ?) ORDER BY boardId, id LIMIT ?`)
    .all(p.inJson, ...(p.after ?? ['', '']), p.limit) as Array<{ boardId: string; id: string; reactions: string }>)
    .map(r => ({ ...r, reactions: parsed<Reactions>(r.reactions, {}) }));
  const write = db.prepare('UPDATE board_posts SET reactions = ? WHERE boardId = ? AND id = ?');
  return page(db, p, rows, r => [r.boardId, r.id], r => markers(r.reactions), (r, names) => {
    const left = names.marks(r.reactions);
    return left ? write.run(JSON.stringify(left), r.boardId, r.id).changes : 0;
  });
}

function labels(db: Db, p: Page): LeftNamesPage {
  const rows = (db.prepare(`SELECT id, setBy, suggestion, history, updatedAt FROM content_labels
    WHERE (setBy LIKE ? ESCAPE '\\' OR suggestion LIKE ? ESCAPE '\\' OR history LIKE ? ESCAPE '\\') AND id > ? ORDER BY id LIMIT ?`)
    .all(p.atNode, p.inJson, p.inJson, p.after?.[0] ?? '', p.limit) as Array<{ id: string; setBy: string; suggestion: string | null; history: string; updatedAt: string }>)
    // An unreadable history becomes no list, so the label stays as it is (names-left.ts).
    .map(r => ({ ...r, suggestion: parsed<LabelNames['suggestion']>(r.suggestion, null), history: parsed<LabelNames['history']>(r.history, null as never) }));
  const write = db.prepare('UPDATE content_labels SET setBy = ?, suggestion = ?, history = ? WHERE id = ?');
  return page(db, p, rows, r => [r.id], labellers, (r, names) => {
    const left = names.label(r);
    return left ? write.run(left.setBy, stored(left.suggestion), JSON.stringify(left.history), r.id).changes : 0;
  });
}

type ApprovalRow = Omit<ApprovalNames, 'arguments'> & { id: string; arguments: string | null; createdAt: string; updatedAt: string; decidedAt: string | null };

function approvals(db: Db, p: Page): LeftNamesPage {
  const rows = db.prepare(`SELECT id, actor, status, decidedBy, prompt, resolutionNote, arguments, createdAt, updatedAt, decidedAt FROM pending_approvals
    WHERE (actor LIKE ? ESCAPE '\\' OR decidedBy LIKE ? ESCAPE '\\') AND id > ? ORDER BY id LIMIT ?`)
    .all(p.atNode, p.atNode, p.after?.[0] ?? '', p.limit) as ApprovalRow[];
  const remove = db.prepare('DELETE FROM pending_approvals WHERE id = ?');
  const write = db.prepare('UPDATE pending_approvals SET actor = ?, decidedBy = ?, prompt = ?, resolutionNote = ?, arguments = ? WHERE id = ?');
  return page(db, p, rows, r => [r.id], r => [r.actor, r.decidedBy], (r, names) => {
    const left = names.approval({ ...r, arguments: parsed<Record<string, unknown> | null>(r.arguments, null) });
    if (!left) return 0;
    return left === 'delete' ? remove.run(r.id).changes
      : write.run(left.actor, left.decidedBy, left.prompt, left.resolutionNote, stored(left.arguments), r.id).changes;
  });
}

const PARTS = {
  contacts, help_answers: helpAnswers, help_referrals: helpReferrals, message_marks: messageMarks, board_marks: boardMarks, labels, approvals,
} as const;

/** One page of one part (HeldAccountNameRepository.settleNamesLeftInOthers). */
export function settleNamesLeftIn(db: Db, input: LeftNamesInput): LeftNamesPage {
  const node = input.nodeId.replace(/[\\%_]/g, m => `\\${m}`);
  return PARTS[input.part](db, { ...input, atNode: `%@${node}`, inJson: `%@${node}"%` });
}

/** The operator's decision on one name (HeldAccountNameRepository.settleNamesOlderThanHolder). */
export function settleNamesOlderThanHolderIn(db: Db, input: { name: string; nodeId: string; pseudonym: string }): number {
  const { name, nodeId, pseudonym } = input;
  const ghii = `${name}@${nodeId}`;
  // Undefined when nobody holds the name now: then every row is an earlier holder's.
  const since = holdersOf(db, [name], nodeId).get(name);
  if (since === -Infinity) return 0;
  const before = since === undefined ? null : new Date(since).toISOString();
  return db.prepare('UPDATE help_questions SET answeredBy = NULL, version = version + 1 WHERE answeredBy = ? AND (? IS NULL OR COALESCE(closedAt, updatedAt) < ?)').run(ghii, before, before).changes
    + db.prepare('UPDATE help_routes SET referredTo = NULL WHERE referredTo = ? AND (? IS NULL OR outcomeAt < ?)').run(ghii, before, before).changes
    + eraseNamesInOthersRecords(db, name, [ghii], pseudonym, before);
}

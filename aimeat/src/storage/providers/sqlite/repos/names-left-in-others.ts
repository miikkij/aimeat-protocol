/**
 * @file src/storage/providers/sqlite/repos/names-left-in-others.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite SQL for the names that account erasures before 2026-12-25 left in other people's
 *   records: one page of one part, and the operator's decision on one name. What a row becomes is decided
 *   in ../../../names-left.ts. Runs inside the caller's transaction, with no await between a read and its
 *   write. The PostgreSQL twin is postgres-kysely/methods/names-left-in-others.ts.
 * @structure settleNamesLeftIn(db, input) · settleNamesOlderThanHolderIn(db, input) · renameDoersOf(db, …)
 * @usage return this.db.transaction(() => settleNamesLeftIn(this.db, input))();
 * @version-history
 *   v1.1.1 — 2026-12-26 — holdersOf is exported for rows-left.ts.
 *   v1.1.0 — 2026-12-26 — Who archived, deleted or invited; renameDoersOf also runs in the pass after an
 *     erasure's commit. A JSON column that does not parse keeps its text (security review portion 59).
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 59, rows of older erasures).
 */
import type Database from 'better-sqlite3';
import type { Reactions } from '../../../board-changes.js';
import type { ApprovalNames, LabelNames } from '../../../erased-names.js';
import { partyIdentities } from '../../../erased-party.js';
import {
  DOER_COLUMNS, LeftNames, accountNamed, holdersFrom, inviterIdentity, labellers, markers, namesIn, type HolderRow, type LeftNamesInput, type LeftNamesPage,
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

/** The text to store for a value read with `parsed`: the text as it was when nothing changed the value, so one that does not parse is never lost. */
const kept = (text: string | null, was: unknown, now: unknown): string | null => (now === was ? text : stored(now));

/** The accounts and the profiles that hold these names now. */
export function holdersOf(db: Db, names: string[], nodeId: string): Map<string, number> {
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
    // An unreadable history becomes no list: it names nobody and its text is written back as it was.
    .map(r => ({ ...r, suggested: r.suggestion, events: r.history, suggestion: parsed<LabelNames['suggestion']>(r.suggestion, null), history: parsed<LabelNames['history']>(r.history, null as never) }));
  const write = db.prepare('UPDATE content_labels SET setBy = ?, suggestion = ?, history = ? WHERE id = ?');
  return page(db, p, rows, r => [r.id], labellers, (r, names) => {
    const left = names.label(r);
    return left ? write.run(left.setBy, kept(r.suggested, r.suggestion, left.suggestion), kept(r.events, r.history, left.history), r.id).changes : 0;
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
    const args = parsed<Record<string, unknown> | null>(r.arguments, null);
    const left = names.approval({ ...r, arguments: args });
    if (!left) return 0;
    return left === 'delete' ? remove.run(r.id).changes
      : write.run(left.actor, left.decidedBy, left.prompt, left.resolutionNote, kept(r.arguments, args, left.arguments), r.id).changes;
  });
}

function organismArchivers(db: Db, p: Page): LeftNamesPage {
  const rows = db.prepare(`SELECT id, archivedBy AS who, archivedAt AS at FROM organisms
    WHERE archivedBy LIKE ? ESCAPE '\\' AND id > ? ORDER BY id LIMIT ?`).all(p.atNode, p.after?.[0] ?? '', p.limit) as Single[];
  const write = db.prepare('UPDATE organisms SET archivedBy = ? WHERE id = ?');
  return page(db, p, rows, r => [r.id], r => [r.who], (r, names) => {
    const pseudonym = names.renamed(r.who, r.at);
    return pseudonym ? write.run(pseudonym, r.id).changes : 0;
  });
}

/** Only for a member who has an account of this node: the bare name of the inviter says no node. */
function memberInviters(db: Db, p: Page): LeftNamesPage {
  const rows = db.prepare(`SELECT m.id, m.invitedBy AS who, m.joinedAt AS at FROM organism_memberships AS m
    WHERE m.invitedBy IS NOT NULL AND m.id > ? AND EXISTS (SELECT 1 FROM ghiis AS g WHERE g.nodeId = ? AND (g.ownerName = m.ghii OR g.ghii = m.ghii))
    ORDER BY m.id LIMIT ?`).all(p.after?.[0] ?? '', p.nodeId, p.limit) as Single[];
  const write = db.prepare('UPDATE organism_memberships SET invitedBy = ? WHERE id = ?');
  return page(db, p, rows, r => [r.id], r => [inviterIdentity(r.who, p.nodeId)], (r, names) => {
    const pseudonym = names.renamed(inviterIdentity(r.who, p.nodeId), r.at);
    return pseudonym ? write.run(pseudonym, r.id).changes : 0;
  });
}

/**
 * The records one identity archived or deleted. There can be very many of one person, so a page is the next
 * identity in the column's order, which a partial index answers, and at most `limit` of its rows.
 */
function memoryDoers(db: Db, p: Page, column: 'archivedBy' | 'deletedBy', at: 'archivedAt' | 'deletedAt'): LeftNamesPage {
  const after = p.after?.[0] ?? '';
  const { who } = db.prepare(`SELECT min(${column}) AS who FROM memory WHERE ${column} > ?`).get(after) as { who: string | null };
  if (!who) return { next: null, changed: 0, older: {} };
  const name = accountNamed(who, p.nodeId);
  if (!name) return { next: [who], changed: 0, older: {} };
  const verdict = new LeftNames(p.nodeId, holdersOf(db, [name], p.nodeId), p.pseudonymOf).many(who);
  if (verdict && 'before' in verdict) {
    const { n } = db.prepare(`SELECT count(*) AS n FROM memory WHERE ${column} = ? AND ${at} < ?`).get(who, verdict.before.toISOString()) as { n: number };
    return { next: [who], changed: 0, older: n ? { [name]: n } : {} };
  }
  if (!verdict) return { next: [who], changed: 0, older: {} };
  const { changes } = db.prepare(`UPDATE memory SET ${column} = ? WHERE rowid IN (SELECT rowid FROM memory WHERE ${column} = ? LIMIT ?)`)
    .run(verdict.pseudonym, who, p.limit);
  return { next: changes < p.limit ? [who] : [after], changed: changes, older: {} };
}

/**
 * Write the pseudonym on every row of DOER_COLUMNS that names the account or an agent of it: the rows from
 * before `before`, when the account that holds the name now was made, or every row when it is null.
 */
export function renameDoersOf(db: Db, name: string, ghiis: string[], pseudonym: string, before: string | null): number {
  const { exact, suffixPatterns } = partyIdentities(name, ghiis);
  let changed = 0;
  for (const c of DOER_COLUMNS) {
    const doer = [...exact.map(() => `${c.column} = ?`), ...suffixPatterns.map(() => `${c.column} LIKE ? ESCAPE '\\'`)].join(' OR ');
    changed += db.prepare(`UPDATE ${c.sqlite} SET ${c.column} = ? WHERE (${doer}) AND (? IS NULL OR ${c.at} < ?)`)
      .run(pseudonym, ...exact, ...suffixPatterns, before, before).changes;
  }
  return changed;
}

const PARTS = {
  contacts, help_answers: helpAnswers, help_referrals: helpReferrals, message_marks: messageMarks, board_marks: boardMarks, labels, approvals,
  organism_archivers: organismArchivers, member_inviters: memberInviters,
  memory_archivers: (db: Db, p: Page) => memoryDoers(db, p, 'archivedBy', 'archivedAt'),
  memory_deleters: (db: Db, p: Page) => memoryDoers(db, p, 'deletedBy', 'deletedAt'),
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
    + renameDoersOf(db, name, [ghii], pseudonym, before) + eraseNamesInOthersRecords(db, name, [ghii], pseudonym, before);
}

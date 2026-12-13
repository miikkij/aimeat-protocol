/**
 * @file test/unit/knowledge-review-subject.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The SQLite upgrade step that gives knowledge_reviews its subjectGaii column
 *   (providers/sqlite/schema-knowledge-reviews.ts, the twin of Postgres 0164): a review stored before is
 *   bound once to the first live copy of its package's key, a review whose package is gone stays unbound,
 *   and a later start binds nothing, so a record written at the key afterwards never gets the review
 *   (security review 2026-12-13, F-cb6e888508).
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (security review 2026-12-13, F-cb6e888508).
 */
import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { bindKnowledgeReviewsToSubject } from '../../src/storage/providers/sqlite/schema-knowledge-reviews.js';

/** A database as it stood before the column: the two tables the step reads, with only their used columns. */
function oldDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE memory (ownerGaii TEXT NOT NULL, key TEXT NOT NULL, createdAt TEXT NOT NULL, deletedAt TEXT);
    CREATE TABLE knowledge_reviews (id TEXT PRIMARY KEY, packageId TEXT NOT NULL, operatorGaii TEXT NOT NULL,
      reason TEXT NOT NULL, customText TEXT, action TEXT NOT NULL, timestamp TEXT NOT NULL);
  `);
  const mem = db.prepare('INSERT INTO memory (ownerGaii, key, createdAt, deletedAt) VALUES (?, ?, ?, ?)');
  mem.run('claude#alice@n', 'packages/p1/manifest', '2026-12-01T00:00:00.000Z', null);
  mem.run('kit#carol@n', 'packages/p1/manifest', '2026-12-02T00:00:00.000Z', null);
  mem.run('bob@n', 'packages/p2/manifest', '2026-12-01T00:00:00.000Z', '2026-12-05T00:00:00.000Z');
  const rev = db.prepare("INSERT INTO knowledge_reviews VALUES (?, ?, 'op@n', 'routine_review', NULL, 'note', '2026-12-03T00:00:00.000Z')");
  rev.run('r1', 'packages/p1/manifest');
  rev.run('r2', 'packages/p2/manifest');
  return db;
}
const subjects = (db: Database.Database) =>
  Object.fromEntries((db.prepare('SELECT id, subjectGaii FROM knowledge_reviews').all() as Array<{ id: string; subjectGaii: string | null }>).map(r => [r.id, r.subjectGaii]));

describe('knowledge_reviews.subjectGaii on an existing SQLite database', () => {
  it('binds each stored review to the first live copy of its key, and leaves one whose package is gone unbound', () => {
    const db = oldDatabase();
    bindKnowledgeReviewsToSubject(db);
    expect(subjects(db)).toEqual({ r1: 'claude#alice@n', r2: null });
    db.close();
  });

  it('binds only once: a record written at a deleted package\'s key later does not get its review', () => {
    const db = oldDatabase();
    bindKnowledgeReviewsToSubject(db);
    db.prepare('INSERT INTO memory (ownerGaii, key, createdAt, deletedAt) VALUES (?, ?, ?, ?)').run('kit#carol@n', 'packages/p2/manifest', '2026-12-06T00:00:00.000Z', null);
    bindKnowledgeReviewsToSubject(db);
    expect(subjects(db)).toEqual({ r1: 'claude#alice@n', r2: null });
    db.close();
  });
});

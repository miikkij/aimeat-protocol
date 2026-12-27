/**
 * @file src/storage/providers/sqlite/schema-knowledge-reviews.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Give an existing knowledge_reviews table its subjectGaii column and bind the reviews
 *   already stored to their package, once. Mirrors Postgres migration 0164_knowledge_review_subject.sql.
 *
 *   WHY. A review was stored by the package's manifest key alone, so once the package was deleted the
 *   review passed to whichever account held a record at that key next (security review 2026-12-13,
 *   F-cb6e888508). A review now names the namespace of the copy it was made on. For a review stored
 *   before, the evidence is the package as it stands at the upgrade: the first live copy of its key
 *   (the first-copy rule of services/knowledge-record/package-copy.ts), which is the account the reads admitted
 *   until now. A review whose package is gone stays unbound, and only the operator reads it.
 *
 *   ONCE. The binding runs only in the start that adds the column. Run again, it would bind an unbound
 *   review to a record somebody wrote at the key after the package was deleted, which is the defect.
 *   A fresh database gets the column from schema-tables-2.ts and has no review to bind.
 * @structure bindKnowledgeReviewsToSubject(db)
 * @usage bindKnowledgeReviewsToSubject(db);   // schema.ts, after memory.deletedAt exists
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (security review 2026-12-13, F-cb6e888508).
 */
import type Database from 'better-sqlite3';

/** Add knowledge_reviews.subjectGaii when it is missing, and bind the stored reviews in the same step. */
export function bindKnowledgeReviewsToSubject(db: Database.Database): void {
  const cols = db.prepare("PRAGMA table_info('knowledge_reviews')").all() as Array<{ name: string }>;
  if (!cols.length) return;                                   // table not created yet
  if (cols.some(c => c.name === 'subjectGaii')) return;       // already added, and bound once
  db.transaction(() => {
    db.exec('ALTER TABLE knowledge_reviews ADD COLUMN subjectGaii TEXT');
    db.exec(`
      UPDATE knowledge_reviews SET subjectGaii = (
        SELECT m.ownerGaii FROM memory m
        WHERE m.key = knowledge_reviews.packageId AND m.deletedAt IS NULL
        ORDER BY m.createdAt ASC, m.ownerGaii ASC LIMIT 1
      )
    `);
  })();
}

-- 0164_knowledge_review_subject.sql
-- An operator's review of a knowledge package names the namespace of the manifest copy it was made on
-- (routes/knowledge/admin.ts, services/knowledge/review-reach.ts, 2026-12-13). A review was stored by the
-- manifest key alone, so once the package was deleted it passed to whichever account held a record at
-- that key next. A review stored before this file is bound to the package as it stands now: the first
-- live copy of its key, the account the reads admitted until now. A review whose package is gone stays
-- NULL, and only the operator reads it. This file runs once, so a record written at the key later is
-- never bound. Mirrors providers/sqlite/schema-knowledge-reviews.ts. This file only adds.

ALTER TABLE "KnowledgeReview" ADD COLUMN IF NOT EXISTS "subjectGaii" TEXT;

UPDATE "KnowledgeReview" r SET "subjectGaii" = (
  SELECT m."ownerGaii" FROM "Memory" m
  WHERE m."key" = r."packageId" AND m."deletedAt" IS NULL
  ORDER BY m."createdAt" ASC, m."ownerGaii" ASC
  LIMIT 1
)
WHERE r."subjectGaii" IS NULL;

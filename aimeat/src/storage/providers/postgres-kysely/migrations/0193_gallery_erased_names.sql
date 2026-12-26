-- 0193_gallery_erased_names.sql
-- An erasure now replaces the bare name on a gallery listing, on a review and on a discussion
-- (storage/erased-account-records.ts; security review portion 60, F-3169997f0c). These statements do the
-- same for accounts erased before this version, on evidence only: the review or the discussion already
-- has the pseudonym as its author's identity, and the listing's package has it as its author. A column of
-- the listing changes only while it still names the author the listing was published under. A person who
-- holds the released name now keeps their own: a group in which a version still has the name as its author
-- is not touched, and an approval given while an account of that name stood is that account's.
-- Mirrors nameErasedInGallery in providers/sqlite. This file adds nothing to the schema and removes no row.

UPDATE "TemplateReview" SET "authorName" = "authorGhii"
 WHERE left("authorGhii", 7) = 'erased:' AND left("authorName", 7) <> 'erased:';

UPDATE "TemplateDiscussion" SET "authorName" = "authorGhii"
 WHERE left("authorGhii", 7) = 'erased:' AND left("authorName", 7) <> 'erased:';

UPDATE "TemplateListing" l
   SET "packageAuthor" = p.author,
       "publishedBy" = CASE WHEN l."publishedBy" = l."packageAuthor" OR strpos(l."publishedBy", l."packageAuthor" || '@') = 1 THEN p.author ELSE l."publishedBy" END,
       "publishedByGhii" = CASE WHEN l."publishedByGhii" = l."packageAuthor" OR strpos(l."publishedByGhii", l."packageAuthor" || '@') = 1 THEN p.author ELSE l."publishedByGhii" END,
       "proposedBy" = CASE WHEN l."proposedBy" = l."packageAuthor" OR strpos(l."proposedBy", l."packageAuthor" || '@') = 1 THEN p.author ELSE l."proposedBy" END,
       "reviewedBy" = CASE WHEN (l."reviewedBy" = l."packageAuthor" OR strpos(l."reviewedBy", l."packageAuthor" || '@') = 1)
              AND NOT EXISTS (SELECT 1 FROM "Owner" o WHERE o."name" = l."packageAuthor" AND o."createdAt" <= l."reviewedAt")
              THEN p.author ELSE l."reviewedBy" END
  FROM (SELECT "packageGroupId", min("author") AS author FROM "Package" WHERE left("author", 7) = 'erased:' GROUP BY "packageGroupId") p
 WHERE p."packageGroupId" = l."packageGroupId"
   AND left(l."packageAuthor", 7) <> 'erased:'
   AND NOT EXISTS (SELECT 1 FROM "Package" own WHERE own."packageGroupId" = l."packageGroupId" AND own."author" = l."packageAuthor");

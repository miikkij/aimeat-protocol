-- 0160_session_skipped_token.sql
-- The hash of the newer refresh token a same-browser recovery skipped (services/owner/session.ts,
-- sameBrowserMayRecover, 2026-12-12). Kept for the rest of the session: that token presented later is
-- reuse, whatever rotations came after. Null on every existing session, which has had no recovery.
-- Mirrors safeAddColumn('sessions', 'skippedTokenHash') in providers/sqlite/schema.ts. This file only adds.

ALTER TABLE "Session" ADD COLUMN IF NOT EXISTS "skippedTokenHash" TEXT;
CREATE INDEX IF NOT EXISTS "Session_skippedTokenHash_idx" ON "Session"("skippedTokenHash");

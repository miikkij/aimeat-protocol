-- 0209_flag_reporter_could_read.sql
-- Whether the reporter could read the target when the report was made. A moderator opens private content
-- only on such a report. NULL on a report from before this version, and on one whose reporter was not asked about.
-- This file only adds.

ALTER TABLE "Flag" ADD COLUMN IF NOT EXISTS "reporterCouldRead" BOOLEAN;

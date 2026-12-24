-- 0183_work_task_requester.sql
-- A task made from a work request names the requester in its description. An erasure now replaces that name
-- with the pseudonym of the work row (work-texts.ts; Jouni, 2026-12-24), and finds the task by the tracking
-- code of the work, which this index serves.
--
-- The UPDATE does the same for requesters erased before this version, on evidence only: the work row
-- already has the pseudonym, and the description begins with the exact words the server wrote for that
-- work (WORK_TASK_OPENING in storage/work-task-text.ts). The name is what follows them up to the full stop
-- before white space or the end. Everything after it, which a person may have added, stays.
--
-- Mirrors idx_agent_tasks_work and renameErasedRequestersInTasks in providers/sqlite. This file only adds
-- to the schema.

CREATE INDEX IF NOT EXISTS "AgentTask_work_idx" ON "AgentTask"("workTrackingCode") WHERE "workTrackingCode" IS NOT NULL;

UPDATE "AgentTask" t
   SET "description" = o.opening || regexp_replace(substr(t."description", length(o.opening) + 1), '^\S+\.(?=\s|$)', o.requester || '.')
  FROM (SELECT "trackingCode", "requesterGaii" AS requester, 'Auto-created from work request ' || "trackingCode" || '. Requester: ' AS opening
          FROM "Work" WHERE left("requesterGaii", 7) = 'erased:') o
 WHERE t."workTrackingCode" = o."trackingCode"
   AND left(t."description", length(o.opening)) = o.opening
   AND strpos(t."description", o.requester) = 0;

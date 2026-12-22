-- 0171_push_device_state.sql
-- Three facts about a person's push device (security review portion 32). "failureCount": how many sends
-- in a row the device's push service refused or did not answer, and "failingSince": when the first of
-- them failed. A device that reaches AIMEAT_PUSH_MAX_FAILURES and has failed for seven days is removed
-- (services/notifications/push-send.ts). "registeredBy": the agent or outside app that registered the device, NULL for
-- a device a person's own session or a hosted app registered; the device stops receiving when that
-- agent is gone or may no longer manage push. Mirrors safeAddColumn('push_subscriptions', ...) in
-- providers/sqlite/schema.ts. This file only adds.

ALTER TABLE "PushSubscription" ADD COLUMN IF NOT EXISTS "failureCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "PushSubscription" ADD COLUMN IF NOT EXISTS "failingSince" TIMESTAMPTZ;
ALTER TABLE "PushSubscription" ADD COLUMN IF NOT EXISTS "registeredBy" TEXT;
CREATE INDEX IF NOT EXISTS "PushSubscription_endpoint_idx" ON "PushSubscription" ("endpoint");

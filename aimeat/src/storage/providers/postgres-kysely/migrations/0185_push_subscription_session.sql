-- 0185_push_subscription_session.sql
-- "sessionId" on a push device: the sign-in a person's own browser registered it with, so that signing
-- out of that sign-in ends the device (security review, item 32.1; services/notifications/
-- sign-out-devices.ts). NULL for a device a hosted app, an agent or an outside app registered, and for
-- every row from before this column. A sign-in that only expires leaves its devices.
-- Mirrors safeAddColumn('push_subscriptions', ...) in providers/sqlite/schema.ts. This file only adds.

ALTER TABLE "PushSubscription" ADD COLUMN IF NOT EXISTS "sessionId" TEXT;

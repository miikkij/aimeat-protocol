-- 0184_outbound_subscribe_again.sql
-- The recipient of customer mail can take their unsubscribe back with the link of the mail itself
-- (security review, item 37.1). The sender's record keeps both acts: "unsubscribedAt" is when the
-- recipient last unsubscribed and "resubscribedAt" when they last took it back. "optOutAt" and
-- "optOutBy" stay what they were, the opt-out in force now. An opt-out from before these columns has
-- a NULL "unsubscribedAt" until it is lifted, and the lift copies its time from "optOutAt".
-- "senderOptOutAt" is the sender's own opt-out while the recipient's is the one in force: it comes back
-- into force when the recipient takes theirs back.
-- Mirrors providers/sqlite/schema.ts. This file only adds.

ALTER TABLE "OutboundContact" ADD COLUMN IF NOT EXISTS "unsubscribedAt" TEXT;
ALTER TABLE "OutboundContact" ADD COLUMN IF NOT EXISTS "resubscribedAt" TEXT;
ALTER TABLE "OutboundContact" ADD COLUMN IF NOT EXISTS "senderOptOutAt" TEXT;

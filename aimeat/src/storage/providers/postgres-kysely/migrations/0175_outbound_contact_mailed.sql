-- 0175_outbound_contact_mailed.sql
-- "mailedAt": when a mail to the contact last started, written before the mail leaves (security review
-- portion 37). A contact removed while its mail was on the way was deleted with the token of the
-- unsubscribe link in that mail, because the log row that keeps it is written after the delivery.
-- NULL on a contact no mail has started to since this column; the log row answers for the older ones.
-- Mirrors providers/sqlite/schema.ts. This file only adds.

ALTER TABLE "OutboundContact" ADD COLUMN IF NOT EXISTS "mailedAt" TEXT;

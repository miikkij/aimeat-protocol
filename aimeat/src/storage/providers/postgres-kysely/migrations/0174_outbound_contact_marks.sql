-- 0174_outbound_contact_marks.sql
-- Three facts about customer mail (security review portion 37). "optOutBy": who made the opt-out,
-- 'recipient' (the unsubscribe link) or 'sender' (the owner's own switch); NULL on an opt-out made
-- before this column, which is read as the recipient's. "removedAt": the owner removed the contact and
-- the row keeps only what the address asked for: its hash, the opt-out, the bounce stop and the token
-- of the unsubscribe links already sent; every column of the card is emptied and no read of the
-- address book returns the row. "companyId": which company a message was sent as, because the daily
-- limit counts per company and the organism a company names can change.
-- Mirrors providers/sqlite/schema.ts. This file only adds.

ALTER TABLE "OutboundContact" ADD COLUMN IF NOT EXISTS "optOutBy" TEXT;
ALTER TABLE "OutboundContact" ADD COLUMN IF NOT EXISTS "removedAt" TEXT;
ALTER TABLE "OutboundMessage" ADD COLUMN IF NOT EXISTS "companyId" TEXT;
CREATE INDEX IF NOT EXISTS "OutboundContact_removed_idx" ON "OutboundContact" ("ownerGhii", "emailHash") WHERE "removedAt" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "OutboundMessage_owner_companyid_idx" ON "OutboundMessage" ("ownerGhii", "companyId", "createdAt") WHERE "companyId" IS NOT NULL;

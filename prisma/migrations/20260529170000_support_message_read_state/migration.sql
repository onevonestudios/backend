-- AlterTable
ALTER TABLE "support_messages" ADD COLUMN "readAt" TIMESTAMP(3);
ALTER TABLE "support_messages" ADD COLUMN "unreadEmailSentAt" TIMESTAMP(3);

-- Backfill: existing messages predate the read/unread feature. Treat them as
-- already read and already-notified so the new cron never emails about history.
UPDATE "support_messages"
SET "readAt" = "createdAt", "unreadEmailSentAt" = "createdAt"
WHERE "readAt" IS NULL;

-- CreateIndex
CREATE INDEX "support_messages_readAt_idx" ON "support_messages"("readAt");

-- CreateIndex
CREATE INDEX "support_messages_unreadEmailSentAt_idx" ON "support_messages"("unreadEmailSentAt");

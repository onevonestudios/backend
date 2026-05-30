-- AlterTable: add per-message read receipts and unread-email idempotency.
-- IF NOT EXISTS is used because this table has had prior out-of-band schema
-- adjustments (see CHANGELOG `match_chat_anytime`); the guards make this
-- migration safe to apply on either the original or the patched table state.
ALTER TABLE "match_room_chat_messages" ADD COLUMN IF NOT EXISTS "readAt" TIMESTAMP(3);
ALTER TABLE "match_room_chat_messages" ADD COLUMN IF NOT EXISTS "unreadEmailSentAt" TIMESTAMP(3);

-- Backfill: pre-existing messages predate the read/unread feature. Treat them
-- as already read and already-notified so the new 2-minute escalation cron
-- never emails about history.
UPDATE "match_room_chat_messages"
SET "readAt" = "createdAt", "unreadEmailSentAt" = "createdAt"
WHERE "readAt" IS NULL;

-- Indexes that match the cron + per-fixture unread-count queries.
CREATE INDEX IF NOT EXISTS "match_room_chat_messages_readAt_idx"
  ON "match_room_chat_messages"("readAt");
CREATE INDEX IF NOT EXISTS "match_room_chat_messages_unreadEmailSentAt_idx"
  ON "match_room_chat_messages"("unreadEmailSentAt");

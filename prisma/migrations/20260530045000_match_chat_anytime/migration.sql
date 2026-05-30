-- Allow fixture chat at any time by keying messages to matchId.
-- Pre-room messages have matchRoomId = NULL and are still part of the same thread.

-- Add matchId first (nullable for backfill)
ALTER TABLE "match_room_chat_messages" ADD COLUMN IF NOT EXISTS "matchId" TEXT;

-- Backfill from existing room linkage
UPDATE "match_room_chat_messages" m
SET "matchId" = r."matchId"
FROM "match_rooms" r
WHERE m."matchRoomId" = r."id";

-- Defensive cleanup (should be no-op in healthy data)
DELETE FROM "match_room_chat_messages" WHERE "matchId" IS NULL;

-- Enforce new model
ALTER TABLE "match_room_chat_messages" ALTER COLUMN "matchId" SET NOT NULL;
ALTER TABLE "match_room_chat_messages" ALTER COLUMN "matchRoomId" DROP NOT NULL;

-- Update room FK to preserve chat rows if room lifecycle changes
ALTER TABLE "match_room_chat_messages"
  DROP CONSTRAINT IF EXISTS "match_room_chat_messages_matchRoomId_fkey";

ALTER TABLE "match_room_chat_messages"
  ADD CONSTRAINT "match_room_chat_messages_matchRoomId_fkey"
  FOREIGN KEY ("matchRoomId") REFERENCES "match_rooms"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Add match FK
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'match_room_chat_messages_matchId_fkey'
  ) THEN
    ALTER TABLE "match_room_chat_messages"
      ADD CONSTRAINT "match_room_chat_messages_matchId_fkey"
      FOREIGN KEY ("matchId") REFERENCES "matches"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- Query support
CREATE INDEX IF NOT EXISTS "match_room_chat_messages_matchId_createdAt_idx"
  ON "match_room_chat_messages"("matchId", "createdAt");

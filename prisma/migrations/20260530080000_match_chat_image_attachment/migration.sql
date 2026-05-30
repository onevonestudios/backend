-- match_room_chat_messages: enable image attachments.
-- Adds nullable `imageUrl` and relaxes `text` to nullable so a message may be
-- image-only (caption optional). Service layer enforces "at least one of
-- text/imageUrl present".
--
-- Idempotent: safe to re-run on fresh local DBs and a no-op on environments
-- where the columns are already in the desired shape.

-- 1. Add the imageUrl column if it doesn't already exist.
ALTER TABLE "match_room_chat_messages"
  ADD COLUMN IF NOT EXISTS "imageUrl" TEXT;

-- 2. Drop NOT NULL on `text` only if it is currently NOT NULL. Existing rows
--    already have non-null text from before the change, so no backfill is
--    needed; future image-only rows will write `null` here.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'match_room_chat_messages'
      AND column_name = 'text'
      AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE "match_room_chat_messages"
      ALTER COLUMN "text" DROP NOT NULL;
  END IF;
END $$;

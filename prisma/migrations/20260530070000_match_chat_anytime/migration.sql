-- match_room_chat_messages: ensure `matchId` column + its FK exist, and that
-- the matchRoomId FK uses ON DELETE SET NULL.
--
-- Context: a prior branch introduced `matchId` (plus a nullable `matchRoomId`,
-- a matches FK, and a (matchId, createdAt) index) and was already deployed to
-- prod, but was then reverted in the repo before the migration was committed.
-- Result: prod already has all of the above; local does not.
--
-- Every step is idempotent (IF NOT EXISTS / existence guards) so it is a
-- no-op on prod where the column/constraints already exist, and a catch-up
-- on local/fresh databases.

-- 1. Add `matchId` column (nullable — left untyped here so prod's existing
--    NOT NULL is preserved). Schema-required NOT NULL is enforced by the
--    Prisma client at write time; runtime always supplies a value.
ALTER TABLE "match_room_chat_messages"
  ADD COLUMN IF NOT EXISTS "matchId" TEXT;

-- 2. Add the matchId -> matches(id) foreign key, only if it doesn't exist.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'match_room_chat_messages_matchId_fkey'
  ) THEN
    ALTER TABLE "match_room_chat_messages"
      ADD CONSTRAINT "match_room_chat_messages_matchId_fkey"
      FOREIGN KEY ("matchId") REFERENCES "matches"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- 3. Switch the matchRoomId FK from ON DELETE CASCADE to ON DELETE SET NULL,
--    only if it is currently CASCADE. (`confdeltype = 'c'` = CASCADE, 'n' =
--    SET NULL.) This keeps chat history when a match room is deleted.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'match_room_chat_messages_matchRoomId_fkey'
      AND confdeltype = 'c'
  ) THEN
    ALTER TABLE "match_room_chat_messages"
      DROP CONSTRAINT "match_room_chat_messages_matchRoomId_fkey";
    ALTER TABLE "match_room_chat_messages"
      ADD CONSTRAINT "match_room_chat_messages_matchRoomId_fkey"
      FOREIGN KEY ("matchRoomId") REFERENCES "match_rooms"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- 4. Make matchRoomId nullable, only if it is currently NOT NULL. The chat
--    service writes `matchRoomId: undefined` for pre-room messages (the whole
--    point of "match chat anytime" — coordinate kickoff before a room exists);
--    leaving the column NOT NULL causes those inserts to fail with
--    "Null constraint violation on the fields: (`matchRoomId`)".
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'match_room_chat_messages'
      AND column_name = 'matchRoomId'
      AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE "match_room_chat_messages"
      ALTER COLUMN "matchRoomId" DROP NOT NULL;
  END IF;
END $$;

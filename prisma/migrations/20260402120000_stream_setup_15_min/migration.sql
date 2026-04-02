-- Align existing pre-kickoff rooms with 15m stream setup (was 8m): extend deadline by 7m where still valid
UPDATE "match_rooms"
SET "streamSetupDeadlineAt" = "streamSetupDeadlineAt" + interval '7 minutes'
WHERE "streamSetupDeadlineAt" IS NOT NULL
  AND "matchStartedAt" IS NULL
  AND "streamSetupDeadlineAt" > CURRENT_TIMESTAMP;

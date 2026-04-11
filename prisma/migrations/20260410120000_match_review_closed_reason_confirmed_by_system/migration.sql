-- AlterTable
ALTER TABLE "match_results" ADD COLUMN "confirmedBySystem" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "match_reviews" ADD COLUMN "closedReason" VARCHAR(64);

-- Backfill: system pipeline results (completed match room, confirmed, no human confirmer)
UPDATE "match_results" mr
SET "confirmedBySystem" = true
FROM "matches" m
INNER JOIN "match_rooms" r ON r."matchId" = m.id
WHERE mr."matchId" = m.id
  AND mr.status = 'CONFIRMED'
  AND mr."confirmedBy" IS NULL
  AND r.status = 'COMPLETED';

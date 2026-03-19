-- AlterTable
ALTER TABLE "match_results" ADD COLUMN IF NOT EXISTS "ocrDetectedPlayer1" TEXT;
ALTER TABLE "match_results" ADD COLUMN IF NOT EXISTS "ocrDetectedPlayer2" TEXT;

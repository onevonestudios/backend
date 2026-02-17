-- Re-apply: add registration period columns to leagues (after rollback)
-- Run with: pnpm prisma db execute --file prisma/scripts/reapply_league_registration_period.sql
ALTER TABLE "leagues" ADD COLUMN IF NOT EXISTS "registrationStartDate" TIMESTAMP(3);
ALTER TABLE "leagues" ADD COLUMN IF NOT EXISTS "registrationEndDate" TIMESTAMP(3);

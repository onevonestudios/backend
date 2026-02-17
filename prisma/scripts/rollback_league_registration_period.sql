-- Rollback: remove registration period columns from leagues
-- Run with: pnpm prisma db execute --file prisma/scripts/rollback_league_registration_period.sql
-- Or: psql $DATABASE_URL -f prisma/scripts/rollback_league_registration_period.sql
ALTER TABLE "leagues" DROP COLUMN IF EXISTS "registrationStartDate";
ALTER TABLE "leagues" DROP COLUMN IF EXISTS "registrationEndDate";

-- AlterTable
ALTER TABLE "champions_leagues" ADD COLUMN IF NOT EXISTS "startDate" TIMESTAMP(3);
ALTER TABLE "champions_leagues" ADD COLUMN IF NOT EXISTS "endDate" TIMESTAMP(3);

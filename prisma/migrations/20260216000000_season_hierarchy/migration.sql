-- CreateEnum
CREATE TYPE "SeasonPeriodStatus" AS ENUM ('DRAFT', 'ACTIVE', 'ENDED');

-- Drop foreign keys that reference seasons (before rename)
ALTER TABLE "matches" DROP CONSTRAINT IF EXISTS "matches_seasonId_fkey";
ALTER TABLE "player_statistics" DROP CONSTRAINT IF EXISTS "player_statistics_seasonId_fkey";
ALTER TABLE "promotion_history" DROP CONSTRAINT IF EXISTS "promotion_history_seasonId_fkey";

-- Rename existing seasons table to league_seasons
ALTER TABLE "seasons" RENAME TO "league_seasons";

-- Rename PK constraint so new "seasons" table can use "seasons_pkey"
ALTER TABLE "league_seasons" RENAME CONSTRAINT "seasons_pkey" TO "league_seasons_pkey";

-- Rename indexes on league_seasons so new "seasons" table can use seasons_* index names
ALTER INDEX "seasons_leagueId_idx" RENAME TO "league_seasons_leagueId_idx";
ALTER INDEX "seasons_status_idx" RENAME TO "league_seasons_status_idx";

-- Re-add foreign keys to league_seasons
ALTER TABLE "matches" ADD CONSTRAINT "matches_seasonId_fkey" FOREIGN KEY ("seasonId") REFERENCES "league_seasons"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "player_statistics" ADD CONSTRAINT "player_statistics_seasonId_fkey" FOREIGN KEY ("seasonId") REFERENCES "league_seasons"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "promotion_history" ADD CONSTRAINT "promotion_history_seasonId_fkey" FOREIGN KEY ("seasonId") REFERENCES "league_seasons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateTable: new top-level seasons
CREATE TABLE "seasons" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "quarter" INTEGER NOT NULL,
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "status" "SeasonPeriodStatus" NOT NULL DEFAULT 'DRAFT',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "seasons_pkey" PRIMARY KEY ("id")
);

-- CreateTable: season_tiers
CREATE TABLE "season_tiers" (
    "id" TEXT NOT NULL,
    "seasonId" TEXT NOT NULL,
    "tier" "SkillTier" NOT NULL,
    "entryFeeCents" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "season_tiers_pkey" PRIMARY KEY ("id")
);

-- AlterTable: leagues add seasonTierId and seasonId
ALTER TABLE "leagues" ADD COLUMN "seasonTierId" TEXT,
ADD COLUMN "seasonId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "seasons_year_quarter_key" ON "seasons"("year", "quarter");
CREATE INDEX "seasons_status_idx" ON "seasons"("status");

CREATE UNIQUE INDEX "season_tiers_seasonId_tier_key" ON "season_tiers"("seasonId", "tier");
CREATE INDEX "season_tiers_seasonId_idx" ON "season_tiers"("seasonId");

CREATE INDEX "leagues_seasonTierId_idx" ON "leagues"("seasonTierId");
CREATE INDEX "leagues_seasonId_idx" ON "leagues"("seasonId");

-- AddForeignKey
ALTER TABLE "season_tiers" ADD CONSTRAINT "season_tiers_seasonId_fkey" FOREIGN KEY ("seasonId") REFERENCES "seasons"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "leagues" ADD CONSTRAINT "leagues_seasonTierId_fkey" FOREIGN KEY ("seasonTierId") REFERENCES "season_tiers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "leagues" ADD CONSTRAINT "leagues_seasonId_fkey" FOREIGN KEY ("seasonId") REFERENCES "seasons"("id") ON DELETE SET NULL ON UPDATE CASCADE;

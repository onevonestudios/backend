-- FC Mobile prizes move from a paid weekly entry to fixed daily and monthly prizes.
-- Legacy weekly tables stay for history.

CREATE TYPE "MobilePrizePeriodKind" AS ENUM ('DAY', 'MONTH');
CREATE TYPE "MobilePrizeStatus" AS ENUM ('OPEN', 'CLOSED');

ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'FC_MOBILE_PERIOD_CLOSED';
ALTER TYPE "CoinCompetitionType" ADD VALUE IF NOT EXISTS 'MOBILE_DAY';
ALTER TYPE "CoinCompetitionType" ADD VALUE IF NOT EXISTS 'MOBILE_MONTH';

ALTER TABLE "mobile_play_config"
  DROP COLUMN "prizePoolBps",
  DROP COLUMN "prizeSplitBps",
  DROP COLUMN "weeklyEntryCoins",
  ADD COLUMN "dailyPrizeCoins" INTEGER[] NOT NULL DEFAULT ARRAY[5000, 3000, 2000, 1000, 1000, 500, 500, 500, 500, 500],
  ADD COLUMN "monthlyPrizeCoins" INTEGER[] NOT NULL DEFAULT ARRAY[100000, 50000, 25000],
  ADD COLUMN "monthlyMinPassDays" INTEGER NOT NULL DEFAULT 20;

ALTER TABLE "mobile_play_config"
  ALTER COLUMN "dailyPrizeCoins" DROP DEFAULT,
  ALTER COLUMN "monthlyPrizeCoins" DROP DEFAULT,
  ALTER COLUMN "monthlyMinPassDays" DROP DEFAULT;

CREATE TABLE "mobile_prize_periods" (
    "id" TEXT NOT NULL,
    "kind" "MobilePrizePeriodKind" NOT NULL,
    "periodStart" DATE NOT NULL,
    "status" "MobilePrizeStatus" NOT NULL DEFAULT 'OPEN',
    "prizePoolCoins" INTEGER NOT NULL DEFAULT 0,
    "payouts" JSONB,
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mobile_prize_periods_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "mobile_standings" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" "MobilePrizePeriodKind" NOT NULL,
    "periodStart" DATE NOT NULL,
    "points" INTEGER NOT NULL DEFAULT 0,
    "played" INTEGER NOT NULL DEFAULT 0,
    "wins" INTEGER NOT NULL DEFAULT 0,
    "draws" INTEGER NOT NULL DEFAULT 0,
    "losses" INTEGER NOT NULL DEFAULT 0,
    "goalsFor" INTEGER NOT NULL DEFAULT 0,
    "goalsAgainst" INTEGER NOT NULL DEFAULT 0,
    "lastPointsAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mobile_standings_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "mobile_prize_periods_status_idx" ON "mobile_prize_periods"("status");
CREATE UNIQUE INDEX "mobile_prize_periods_kind_periodStart_key" ON "mobile_prize_periods"("kind", "periodStart");
CREATE INDEX "mobile_standings_kind_periodStart_points_idx" ON "mobile_standings"("kind", "periodStart", "points");
CREATE UNIQUE INDEX "mobile_standings_userId_kind_periodStart_key" ON "mobile_standings"("userId", "kind", "periodStart");
CREATE INDEX "mobile_daily_matches_pairedAt_idx" ON "mobile_daily_matches"("pairedAt");

ALTER TABLE "mobile_standings" ADD CONSTRAINT "mobile_standings_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- FC Mobile daily play: Android/iOS platform links, day pass, random queue, weekly points, weekly prize escrow.

-- CreateEnum
CREATE TYPE "MobileQueueStatus" AS ENUM ('SEARCHING', 'MATCHED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "MobileWeekStatus" AS ENUM ('OPEN', 'CLOSED');

-- AlterEnum
ALTER TYPE "CoinCompetitionType" ADD VALUE 'MOBILE_WEEK';

-- AlterEnum
ALTER TYPE "Platform" ADD VALUE 'ANDROID';
ALTER TYPE "Platform" ADD VALUE 'IOS';

-- CreateTable
CREATE TABLE "mobile_play_config" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "dayPassCoins" INTEGER NOT NULL,
    "weeklyEntryCoins" INTEGER NOT NULL,
    "prizePoolBps" INTEGER NOT NULL,
    "prizeSplitBps" INTEGER[],
    "closeGraceHours" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mobile_play_config_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mobile_day_passes" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "coins" INTEGER NOT NULL,
    "postingId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mobile_day_passes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mobile_queue_entries" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "status" "MobileQueueStatus" NOT NULL DEFAULT 'SEARCHING',
    "matchId" TEXT,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mobile_queue_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mobile_daily_matches" (
    "id" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "player1Id" TEXT NOT NULL,
    "player2Id" TEXT NOT NULL,
    "pairedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "weekStart" DATE,
    "awardedP1Score" INTEGER,
    "awardedP2Score" INTEGER,
    "awardedNoContest" BOOLEAN NOT NULL DEFAULT false,
    "pointsAwardedAt" TIMESTAMP(3),

    CONSTRAINT "mobile_daily_matches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mobile_weeks" (
    "id" TEXT NOT NULL,
    "weekStart" DATE NOT NULL,
    "status" "MobileWeekStatus" NOT NULL DEFAULT 'OPEN',
    "prizePoolCoins" INTEGER NOT NULL DEFAULT 0,
    "surplusCoins" INTEGER NOT NULL DEFAULT 0,
    "payouts" JSONB,
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mobile_weeks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mobile_weekly_entries" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "weekId" TEXT NOT NULL,
    "coins" INTEGER NOT NULL,
    "postingId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mobile_weekly_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mobile_weekly_standings" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "weekStart" DATE NOT NULL,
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

    CONSTRAINT "mobile_weekly_standings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "mobile_day_passes_day_idx" ON "mobile_day_passes"("day");

-- CreateIndex
CREATE UNIQUE INDEX "mobile_day_passes_userId_day_key" ON "mobile_day_passes"("userId", "day");

-- CreateIndex
CREATE UNIQUE INDEX "mobile_queue_entries_userId_key" ON "mobile_queue_entries"("userId");

-- CreateIndex
CREATE INDEX "mobile_queue_entries_status_day_lastSeenAt_idx" ON "mobile_queue_entries"("status", "day", "lastSeenAt");

-- CreateIndex
CREATE UNIQUE INDEX "mobile_daily_matches_matchId_key" ON "mobile_daily_matches"("matchId");

-- CreateIndex
CREATE INDEX "mobile_daily_matches_player1Id_idx" ON "mobile_daily_matches"("player1Id");

-- CreateIndex
CREATE INDEX "mobile_daily_matches_player2Id_idx" ON "mobile_daily_matches"("player2Id");

-- CreateIndex
CREATE INDEX "mobile_daily_matches_weekStart_idx" ON "mobile_daily_matches"("weekStart");

-- CreateIndex
CREATE UNIQUE INDEX "mobile_weeks_weekStart_key" ON "mobile_weeks"("weekStart");

-- CreateIndex
CREATE INDEX "mobile_weeks_status_idx" ON "mobile_weeks"("status");

-- CreateIndex
CREATE INDEX "mobile_weekly_entries_weekId_idx" ON "mobile_weekly_entries"("weekId");

-- CreateIndex
CREATE UNIQUE INDEX "mobile_weekly_entries_userId_weekId_key" ON "mobile_weekly_entries"("userId", "weekId");

-- CreateIndex
CREATE INDEX "mobile_weekly_standings_weekStart_points_idx" ON "mobile_weekly_standings"("weekStart", "points");

-- CreateIndex
CREATE UNIQUE INDEX "mobile_weekly_standings_userId_weekStart_key" ON "mobile_weekly_standings"("userId", "weekStart");

-- AddForeignKey
ALTER TABLE "mobile_day_passes" ADD CONSTRAINT "mobile_day_passes_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobile_queue_entries" ADD CONSTRAINT "mobile_queue_entries_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobile_daily_matches" ADD CONSTRAINT "mobile_daily_matches_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "matches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobile_weekly_entries" ADD CONSTRAINT "mobile_weekly_entries_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobile_weekly_entries" ADD CONSTRAINT "mobile_weekly_entries_weekId_fkey" FOREIGN KEY ("weekId") REFERENCES "mobile_weeks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobile_weekly_standings" ADD CONSTRAINT "mobile_weekly_standings_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

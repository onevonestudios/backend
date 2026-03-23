-- CreateEnum
CREATE TYPE "AchievementCode" AS ENUM (
  'WIN_STREAK_5',
  'GOALS_50',
  'PROMOTION_ACHIEVED',
  'CLEAN_SHEETS_10'
);

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'FOLLOWED_PLAYER_MATCH';

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'FOLLOWED_PLAYER_RESULT';

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'ACHIEVEMENT_UNLOCKED';

-- CreateTable
CREATE TABLE "user_follow_players" (
    "id" TEXT NOT NULL,
    "followerUserId" TEXT NOT NULL,
    "followedUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_follow_players_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_follow_leagues" (
    "id" TEXT NOT NULL,
    "followerUserId" TEXT NOT NULL,
    "leagueId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_follow_leagues_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_achievements" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "code" "AchievementCode" NOT NULL,
    "unlockedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_achievements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "user_follow_players_followerUserId_followedUserId_key" ON "user_follow_players"("followerUserId", "followedUserId");

-- CreateIndex
CREATE INDEX "user_follow_players_followerUserId_idx" ON "user_follow_players"("followerUserId");

-- CreateIndex
CREATE INDEX "user_follow_players_followedUserId_idx" ON "user_follow_players"("followedUserId");

-- CreateIndex
CREATE UNIQUE INDEX "user_follow_leagues_followerUserId_leagueId_key" ON "user_follow_leagues"("followerUserId", "leagueId");

-- CreateIndex
CREATE INDEX "user_follow_leagues_followerUserId_idx" ON "user_follow_leagues"("followerUserId");

-- CreateIndex
CREATE INDEX "user_follow_leagues_leagueId_idx" ON "user_follow_leagues"("leagueId");

-- CreateIndex
CREATE UNIQUE INDEX "user_achievements_userId_code_key" ON "user_achievements"("userId", "code");

-- CreateIndex
CREATE INDEX "user_achievements_userId_idx" ON "user_achievements"("userId");

-- CreateIndex
CREATE INDEX "user_achievements_code_idx" ON "user_achievements"("code");

-- CreateIndex
CREATE INDEX "user_achievements_unlockedAt_idx" ON "user_achievements"("unlockedAt");

-- AddForeignKey
ALTER TABLE "user_follow_players" ADD CONSTRAINT "user_follow_players_followerUserId_fkey" FOREIGN KEY ("followerUserId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_follow_players" ADD CONSTRAINT "user_follow_players_followedUserId_fkey" FOREIGN KEY ("followedUserId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_follow_leagues" ADD CONSTRAINT "user_follow_leagues_followerUserId_fkey" FOREIGN KEY ("followerUserId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_follow_leagues" ADD CONSTRAINT "user_follow_leagues_leagueId_fkey" FOREIGN KEY ("leagueId") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_achievements" ADD CONSTRAINT "user_achievements_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

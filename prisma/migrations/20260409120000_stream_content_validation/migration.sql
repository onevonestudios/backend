-- CreateEnum
CREATE TYPE "ContentAnalysisStatus" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "VodAnalysisJobStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "MatchRoomSide" AS ENUM ('HOME', 'AWAY');

-- AlterTable
ALTER TABLE "match_rooms" ADD COLUMN     "player1Side" "MatchRoomSide",
ADD COLUMN     "player2Side" "MatchRoomSide",
ADD COLUMN     "player1KitColor" TEXT,
ADD COLUMN     "player2KitColor" TEXT;

-- AlterTable
ALTER TABLE "match_streams" ADD COLUMN     "streamVerified" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "streamVerifiedAt" TIMESTAMP(3),
ADD COLUMN     "contentAnalysisStatus" "ContentAnalysisStatus" NOT NULL DEFAULT 'PENDING',
ADD COLUMN     "contentAnalysisError" TEXT,
ADD COLUMN     "contentAnalysisAt" TIMESTAMP(3),
ADD COLUMN     "contentAnalysisSummary" JSONB;

-- CreateIndex
CREATE INDEX "match_streams_contentAnalysisStatus_idx" ON "match_streams"("contentAnalysisStatus");

-- CreateTable
CREATE TABLE "vod_analysis_jobs" (
    "id" TEXT NOT NULL,
    "matchRoomId" TEXT NOT NULL,
    "status" "VodAnalysisJobStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "lockedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vod_analysis_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "team_detection_results" (
    "id" TEXT NOT NULL,
    "matchRoomId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "detectedClubKey" TEXT NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "frameOffsetMs" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "team_detection_results_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "confirmed_team_selections" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "leagueSeasonId" TEXT NOT NULL,
    "clubKey" TEXT NOT NULL,
    "confirmedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "confirmed_team_selections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "vod_analysis_jobs_matchRoomId_key" ON "vod_analysis_jobs"("matchRoomId");

-- CreateIndex
CREATE INDEX "vod_analysis_jobs_status_idx" ON "vod_analysis_jobs"("status");

-- CreateIndex
CREATE INDEX "team_detection_results_matchRoomId_idx" ON "team_detection_results"("matchRoomId");

-- CreateIndex
CREATE INDEX "team_detection_results_userId_idx" ON "team_detection_results"("userId");

-- CreateIndex
CREATE INDEX "confirmed_team_selections_leagueSeasonId_idx" ON "confirmed_team_selections"("leagueSeasonId");

-- CreateIndex
CREATE UNIQUE INDEX "confirmed_team_selections_userId_leagueSeasonId_key" ON "confirmed_team_selections"("userId", "leagueSeasonId");

-- AddForeignKey
ALTER TABLE "vod_analysis_jobs" ADD CONSTRAINT "vod_analysis_jobs_matchRoomId_fkey" FOREIGN KEY ("matchRoomId") REFERENCES "match_rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "team_detection_results" ADD CONSTRAINT "team_detection_results_matchRoomId_fkey" FOREIGN KEY ("matchRoomId") REFERENCES "match_rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "team_detection_results" ADD CONSTRAINT "team_detection_results_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "confirmed_team_selections" ADD CONSTRAINT "confirmed_team_selections_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "confirmed_team_selections" ADD CONSTRAINT "confirmed_team_selections_leagueSeasonId_fkey" FOREIGN KEY ("leagueSeasonId") REFERENCES "league_seasons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

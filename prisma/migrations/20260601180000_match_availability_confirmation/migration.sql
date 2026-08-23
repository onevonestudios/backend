-- CreateEnum
CREATE TYPE "MatchAvailabilityStatus" AS ENUM ('AVAILABLE', 'RUNNING_LATE', 'TENTATIVE', 'UNAVAILABLE');

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'MATCH_AVAILABILITY_OPPONENT_UPDATE';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'MATCH_AVAILABILITY_NUDGE';

-- CreateTable
CREATE TABLE "match_availability_confirmations" (
    "id" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" "MatchAvailabilityStatus" NOT NULL,
    "note" VARCHAR(280),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "match_availability_confirmations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "match_availability_confirmations_matchId_userId_key" ON "match_availability_confirmations"("matchId", "userId");

-- CreateIndex
CREATE INDEX "match_availability_confirmations_matchId_idx" ON "match_availability_confirmations"("matchId");

-- CreateIndex
CREATE INDEX "match_availability_confirmations_userId_idx" ON "match_availability_confirmations"("userId");

-- AddForeignKey
ALTER TABLE "match_availability_confirmations" ADD CONSTRAINT "match_availability_confirmations_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "matches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "match_availability_confirmations" ADD CONSTRAINT "match_availability_confirmations_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

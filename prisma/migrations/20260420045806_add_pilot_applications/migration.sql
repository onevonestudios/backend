/*
  Warnings:

  - You are about to drop the column `streamFeaturedYoutubeChannelId` on the `match_rooms` table. All the data in the column will be lost.

*/
-- CreateEnum
CREATE TYPE "PilotSkillLevel" AS ENUM ('BEGINNER', 'INTERMEDIATE', 'ADVANCED', 'PRO');

-- DropIndex
DROP INDEX "promotional_card_marketplace_listings_listingEndsAt_idx";

-- AlterTable
ALTER TABLE "match_rooms" DROP COLUMN "streamFeaturedYoutubeChannelId",
ALTER COLUMN "verificationCode" DROP DEFAULT;

-- CreateTable
CREATE TABLE "pilot_applications" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "fullName" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "platform" "Platform" NOT NULL,
    "skillLevel" "PilotSkillLevel" NOT NULL,
    "gamertag" TEXT NOT NULL,
    "country" TEXT NOT NULL,
    "excitementNote" TEXT,
    "agreedToTerms" BOOLEAN NOT NULL,

    CONSTRAINT "pilot_applications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "pilot_applications_email_key" ON "pilot_applications"("email");

-- CreateIndex
CREATE INDEX "pilot_applications_createdAt_idx" ON "pilot_applications"("createdAt");

-- RenameIndex
ALTER INDEX "promotional_card_instances_userId_sourceLeagueSeasonId_catalogI" RENAME TO "promotional_card_instances_userId_sourceLeagueSeasonId_cata_key";

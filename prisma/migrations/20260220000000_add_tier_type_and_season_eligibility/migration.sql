-- CreateEnum
CREATE TYPE "TierType" AS ENUM ('PREMIER', 'CONFERENCE', 'REGIONAL', 'ACADEMY');

-- AlterTable
ALTER TABLE "leagues" ADD COLUMN "tierType" "TierType";

-- CreateTable
CREATE TABLE "season_eligibilities" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "forSeasonId" TEXT NOT NULL,
    "skillTier" "SkillTier" NOT NULL,
    "allowedTierTypes" "TierType"[] NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "season_eligibilities_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "leagues_tierType_idx" ON "leagues"("tierType");

CREATE UNIQUE INDEX "season_eligibilities_userId_forSeasonId_key" ON "season_eligibilities"("userId", "forSeasonId");
CREATE INDEX "season_eligibilities_userId_idx" ON "season_eligibilities"("userId");
CREATE INDEX "season_eligibilities_forSeasonId_idx" ON "season_eligibilities"("forSeasonId");

-- AddForeignKey
ALTER TABLE "season_eligibilities" ADD CONSTRAINT "season_eligibilities_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "season_eligibilities" ADD CONSTRAINT "season_eligibilities_forSeasonId_fkey" FOREIGN KEY ("forSeasonId") REFERENCES "seasons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateEnum
CREATE TYPE "SkillVerificationSource" AS ENUM ('USER_SUBMISSION', 'SYSTEM_DEFAULT', 'ADMIN_OVERRIDE');

-- AlterTable
ALTER TABLE "users"
ADD COLUMN "skillTier" "SkillTier" NOT NULL DEFAULT 'BEGINNER',
ADD COLUMN "rankPointsTotal" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "rankPointsCompetitive" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "rankPointsAdjustment" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "skill_verifications"
ADD COLUMN "source" "SkillVerificationSource" NOT NULL DEFAULT 'USER_SUBMISSION';

-- CreateTable
CREATE TABLE "rank_thresholds" (
    "id" TEXT NOT NULL,
    "tier" "SkillTier" NOT NULL,
    "minPoints" INTEGER NOT NULL,
    "maxPoints" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "rank_thresholds_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "rank_thresholds_tier_key" ON "rank_thresholds"("tier");

-- CreateIndex
CREATE INDEX "rank_thresholds_minPoints_idx" ON "rank_thresholds"("minPoints");

-- CreateIndex
CREATE INDEX "users_skillTier_idx" ON "users"("skillTier");

-- CreateIndex
CREATE INDEX "users_rankPointsTotal_idx" ON "users"("rankPointsTotal");

-- CreateIndex
CREATE INDEX "skill_verifications_source_idx" ON "skill_verifications"("source");

-- Seed bootstrap thresholds (admins can edit later)
INSERT INTO "rank_thresholds" ("id", "tier", "minPoints", "maxPoints", "createdAt", "updatedAt")
VALUES
  ('rank-threshold-beginner', 'BEGINNER', 0, 200, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('rank-threshold-intermediate', 'INTERMEDIATE', 201, 500, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('rank-threshold-advanced', 'ADVANCED', 501, 1500, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('rank-threshold-elite', 'ELITE', 1501, NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);

-- Backfill verification source for legacy records
UPDATE "skill_verifications"
SET "source" = CASE
  WHEN "screenshotUrl" = 'default-beginner' THEN 'SYSTEM_DEFAULT'::"SkillVerificationSource"
  WHEN "screenshotUrl" = 'admin-override' THEN 'ADMIN_OVERRIDE'::"SkillVerificationSource"
  ELSE 'USER_SUBMISSION'::"SkillVerificationSource"
END;

-- Backfill user skill tier from latest approved verification where available
UPDATE "users" u
SET "skillTier" = ranked."skillTier"
FROM (
  SELECT DISTINCT ON (sv."userId")
    sv."userId",
    sv."skillTier"
  FROM "skill_verifications" sv
  WHERE sv."status" = 'APPROVED'
    AND sv."skillTier" IS NOT NULL
  ORDER BY sv."userId", sv."reviewedAt" DESC NULLS LAST, sv."createdAt" DESC
) ranked
WHERE u."id" = ranked."userId";

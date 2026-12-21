ALTER TABLE "match_rooms" ADD COLUMN "mobileMatchdayV2" BOOLEAN NOT NULL DEFAULT false;
CREATE TYPE "MobileEvidenceMode" AS ENUM ('LIVE_STREAM', 'PRIVATE_RECORDING');
ALTER TABLE "match_rooms" ADD COLUMN "mobileEvidenceMode" "MobileEvidenceMode",
  ADD CONSTRAINT "competitive_live_only" CHECK ("mobileEvidenceMode" IS NULL OR "mobileEvidenceMode" = 'LIVE_STREAM');
UPDATE "match_rooms" SET "mobileEvidenceMode" = 'LIVE_STREAM' WHERE "mobileStreamEvidence" IS NOT NULL;

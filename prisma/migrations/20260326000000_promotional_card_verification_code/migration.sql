-- AlterTable
ALTER TABLE "promotional_card_instances" ADD COLUMN "verificationCode" TEXT;

-- Backfill one 10-char code per row (derived from id; unique with extremely high probability)
UPDATE "promotional_card_instances"
SET "verificationCode" = upper(substring(md5(id::text) from 1 for 10));

ALTER TABLE "promotional_card_instances" ALTER COLUMN "verificationCode" SET NOT NULL;

CREATE UNIQUE INDEX "promotional_card_instances_verificationCode_key" ON "promotional_card_instances"("verificationCode");

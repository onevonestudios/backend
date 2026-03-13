ALTER TABLE "divisions"
ADD COLUMN "isActive" BOOLEAN NOT NULL DEFAULT true;

CREATE INDEX "divisions_isActive_idx" ON "divisions"("isActive");

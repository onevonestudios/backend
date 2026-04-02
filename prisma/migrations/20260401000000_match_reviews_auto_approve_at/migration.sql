-- AlterTable
ALTER TABLE "match_reviews" ADD COLUMN "autoApproveAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "match_reviews_autoApproveAt_idx" ON "match_reviews"("autoApproveAt");

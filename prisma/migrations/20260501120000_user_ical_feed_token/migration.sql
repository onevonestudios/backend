-- AlterTable
ALTER TABLE "users" ADD COLUMN "icalFeedToken" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "users_icalFeedToken_key" ON "users"("icalFeedToken");

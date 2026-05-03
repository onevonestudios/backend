-- AlterTable
ALTER TABLE "User" ADD COLUMN "icalFeedToken" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "User_icalFeedToken_key" ON "User"("icalFeedToken");

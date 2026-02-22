-- CreateEnum
CREATE TYPE "MatchReminderType" AS ENUM ('TWENTY_FOUR_HOUR', 'ONE_HOUR');

-- CreateTable
CREATE TABLE "match_reminder_sent" (
    "id" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "type" "MatchReminderType" NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "match_reminder_sent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "match_reminder_sent_matchId_type_key" ON "match_reminder_sent"("matchId", "type");

-- CreateIndex
CREATE INDEX "match_reminder_sent_matchId_idx" ON "match_reminder_sent"("matchId");

-- AddForeignKey
ALTER TABLE "match_reminder_sent" ADD CONSTRAINT "match_reminder_sent_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "matches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

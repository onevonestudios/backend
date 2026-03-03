-- CreateTable
CREATE TABLE "champions_league_reminder_sent" (
    "id" TEXT NOT NULL,
    "championsLeagueMatchId" TEXT NOT NULL,
    "type" "MatchReminderType" NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "champions_league_reminder_sent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "champions_league_reminder_sent_championsLeagueMatchId_type_key" ON "champions_league_reminder_sent"("championsLeagueMatchId", "type");

-- CreateIndex
CREATE INDEX "champions_league_reminder_sent_championsLeagueMatchId_idx" ON "champions_league_reminder_sent"("championsLeagueMatchId");

-- AddForeignKey
ALTER TABLE "champions_league_reminder_sent" ADD CONSTRAINT "champions_league_reminder_sent_championsLeagueMatchId_fkey" FOREIGN KEY ("championsLeagueMatchId") REFERENCES "champions_league_matches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateIndex (for reminder queries)
CREATE INDEX "champions_league_matches_scheduledDate_idx" ON "champions_league_matches"("scheduledDate");
CREATE INDEX "champions_league_matches_status_idx" ON "champions_league_matches"("status");

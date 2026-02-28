-- AlterTable: make matchId nullable so reschedule requests can link to Champions League matches instead
ALTER TABLE "match_reschedule_requests" ALTER COLUMN "matchId" DROP NOT NULL;

-- AlterTable: add championsLeagueMatchId for Champions League reschedule requests
ALTER TABLE "match_reschedule_requests" ADD COLUMN "championsLeagueMatchId" TEXT;

-- CreateIndex
CREATE INDEX "match_reschedule_requests_championsLeagueMatchId_idx" ON "match_reschedule_requests"("championsLeagueMatchId");

-- AddForeignKey
ALTER TABLE "match_reschedule_requests" ADD CONSTRAINT "match_reschedule_requests_championsLeagueMatchId_fkey" FOREIGN KEY ("championsLeagueMatchId") REFERENCES "champions_league_matches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

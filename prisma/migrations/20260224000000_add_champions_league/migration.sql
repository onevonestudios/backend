-- CreateEnum
CREATE TYPE "ChampionsLeagueStatus" AS ENUM ('DRAFT', 'OPEN', 'IN_PROGRESS', 'COMPLETED');

-- CreateEnum
CREATE TYPE "ChampionsLeagueRound" AS ENUM ('ROUND_OF_16', 'QUARTER_FINAL', 'SEMI_FINAL', 'FINAL');

-- CreateEnum
CREATE TYPE "ChampionsLeagueMatchStatus" AS ENUM ('SCHEDULED', 'IN_PLAY', 'COMPLETED');

-- CreateEnum
CREATE TYPE "BracketSlot" AS ENUM ('PLAYER1', 'PLAYER2');

-- CreateTable
CREATE TABLE "champions_leagues" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sourceSeasonId" TEXT NOT NULL,
    "gameVersion" TEXT NOT NULL,
    "grandPrizeCents" INTEGER NOT NULL DEFAULT 0,
    "status" "ChampionsLeagueStatus" NOT NULL DEFAULT 'DRAFT',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "champions_leagues_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "champions_league_participants" (
    "id" TEXT NOT NULL,
    "championsLeagueId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sourceLeagueId" TEXT NOT NULL,
    "divisionName" TEXT NOT NULL,
    "positionInDivision" INTEGER NOT NULL,
    "seed" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "champions_league_participants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "champions_league_matches" (
    "id" TEXT NOT NULL,
    "championsLeagueId" TEXT NOT NULL,
    "round" "ChampionsLeagueRound" NOT NULL,
    "matchOrder" INTEGER NOT NULL,
    "player1Id" TEXT,
    "player2Id" TEXT,
    "winnerId" TEXT,
    "player1Score" INTEGER,
    "player2Score" INTEGER,
    "scheduledDate" TIMESTAMP(3),
    "status" "ChampionsLeagueMatchStatus" NOT NULL DEFAULT 'SCHEDULED',
    "nextMatchId" TEXT,
    "nextSlot" "BracketSlot",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "champions_league_matches_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "champions_leagues_sourceSeasonId_idx" ON "champions_leagues"("sourceSeasonId");

-- CreateIndex
CREATE INDEX "champions_leagues_status_idx" ON "champions_leagues"("status");

-- CreateIndex
CREATE INDEX "champions_leagues_gameVersion_idx" ON "champions_leagues"("gameVersion");

-- CreateIndex
CREATE UNIQUE INDEX "champions_league_participants_championsLeagueId_userId_key" ON "champions_league_participants"("championsLeagueId", "userId");

-- CreateIndex
CREATE INDEX "champions_league_participants_championsLeagueId_idx" ON "champions_league_participants"("championsLeagueId");

-- CreateIndex
CREATE INDEX "champions_league_participants_userId_idx" ON "champions_league_participants"("userId");

-- CreateIndex
CREATE INDEX "champions_league_matches_championsLeagueId_idx" ON "champions_league_matches"("championsLeagueId");

-- CreateIndex
CREATE INDEX "champions_league_matches_round_idx" ON "champions_league_matches"("round");

-- CreateIndex
CREATE INDEX "champions_league_matches_nextMatchId_idx" ON "champions_league_matches"("nextMatchId");

-- AddForeignKey
ALTER TABLE "champions_leagues" ADD CONSTRAINT "champions_leagues_sourceSeasonId_fkey" FOREIGN KEY ("sourceSeasonId") REFERENCES "seasons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "champions_league_participants" ADD CONSTRAINT "champions_league_participants_championsLeagueId_fkey" FOREIGN KEY ("championsLeagueId") REFERENCES "champions_leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "champions_league_participants" ADD CONSTRAINT "champions_league_participants_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "champions_league_matches" ADD CONSTRAINT "champions_league_matches_championsLeagueId_fkey" FOREIGN KEY ("championsLeagueId") REFERENCES "champions_leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "champions_league_matches" ADD CONSTRAINT "champions_league_matches_player1Id_fkey" FOREIGN KEY ("player1Id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "champions_league_matches" ADD CONSTRAINT "champions_league_matches_player2Id_fkey" FOREIGN KEY ("player2Id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "champions_league_matches" ADD CONSTRAINT "champions_league_matches_winnerId_fkey" FOREIGN KEY ("winnerId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "champions_league_matches" ADD CONSTRAINT "champions_league_matches_nextMatchId_fkey" FOREIGN KEY ("nextMatchId") REFERENCES "champions_league_matches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

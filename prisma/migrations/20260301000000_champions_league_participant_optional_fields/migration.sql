-- AlterTable: make ChampionsLeagueParticipant source/division fields optional for manual participants
ALTER TABLE "champions_league_participants" ALTER COLUMN "sourceLeagueId" DROP NOT NULL;
ALTER TABLE "champions_league_participants" ALTER COLUMN "divisionName" DROP NOT NULL;
ALTER TABLE "champions_league_participants" ALTER COLUMN "positionInDivision" DROP NOT NULL;

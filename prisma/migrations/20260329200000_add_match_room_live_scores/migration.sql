-- AlterTable
ALTER TABLE "match_rooms" ADD COLUMN "livePlayer1Score" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "match_rooms" ADD COLUMN "livePlayer2Score" INTEGER NOT NULL DEFAULT 0;

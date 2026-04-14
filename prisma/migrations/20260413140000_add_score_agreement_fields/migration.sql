-- CreateEnum
CREATE TYPE "ScoreAgreementStatus" AS ENUM ('PENDING', 'AGREED', 'DISPUTED');

-- AlterTable
ALTER TABLE "match_rooms"
ADD COLUMN "player1ConfirmedP1Score" INTEGER,
ADD COLUMN "player1ConfirmedP2Score" INTEGER,
ADD COLUMN "player1ScoreConfirmedAt" TIMESTAMP(3),
ADD COLUMN "player2ConfirmedP1Score" INTEGER,
ADD COLUMN "player2ConfirmedP2Score" INTEGER,
ADD COLUMN "player2ScoreConfirmedAt" TIMESTAMP(3),
ADD COLUMN "scoreAgreementStatus" "ScoreAgreementStatus" NOT NULL DEFAULT 'PENDING',
ADD COLUMN "scoreConfirmationDeadline" TIMESTAMP(3);

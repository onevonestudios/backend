-- CreateEnum
CREATE TYPE "RoomForfeitType" AS ENUM ('NONE', 'OPPONENT_NO_SHOW', 'MUTUAL_NO_SHOW');

-- AlterEnum
ALTER TYPE "ResultStatus" ADD VALUE 'FORFEIT';

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'MATCH_FORFEIT_WIN';
ALTER TYPE "NotificationType" ADD VALUE 'MATCH_FORFEIT_MUTUAL';

-- AlterEnum
ALTER TYPE "AuditAction" ADD VALUE 'MATCH_FORFEIT_RESOLVED';

-- AlterTable
ALTER TABLE "match_rooms" ADD COLUMN "forfeitType" "RoomForfeitType" NOT NULL DEFAULT 'NONE',
ADD COLUMN "forfeitResolvedAt" TIMESTAMP(3),
ADD COLUMN "forfeitWinnerId" TEXT;

-- AddForeignKey
ALTER TABLE "match_rooms" ADD CONSTRAINT "match_rooms_forfeitWinnerId_fkey" FOREIGN KEY ("forfeitWinnerId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

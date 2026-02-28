-- CreateEnum
CREATE TYPE "RescheduleRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- AlterEnum MatchReminderType: add FIFTEEN_MINUTES, FIVE_MINUTES, ONE_MINUTE
ALTER TYPE "MatchReminderType" ADD VALUE 'FIFTEEN_MINUTES';
ALTER TYPE "MatchReminderType" ADD VALUE 'FIVE_MINUTES';
ALTER TYPE "MatchReminderType" ADD VALUE 'ONE_MINUTE';

-- AlterEnum NotificationType: add MATCH_REMINDER_15M, MATCH_REMINDER_5M, MATCH_REMINDER_1M, reschedule types
ALTER TYPE "NotificationType" ADD VALUE 'MATCH_REMINDER_15M';
ALTER TYPE "NotificationType" ADD VALUE 'MATCH_REMINDER_5M';
ALTER TYPE "NotificationType" ADD VALUE 'MATCH_REMINDER_1M';
ALTER TYPE "NotificationType" ADD VALUE 'MATCH_RESCHEDULE_REQUESTED';
ALTER TYPE "NotificationType" ADD VALUE 'MATCH_RESCHEDULE_APPROVED';
ALTER TYPE "NotificationType" ADD VALUE 'MATCH_RESCHEDULE_REJECTED';

-- CreateTable
CREATE TABLE "match_reschedule_requests" (
    "id" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "requestedById" TEXT NOT NULL,
    "proposedScheduledDate" TIMESTAMP(3) NOT NULL,
    "status" "RescheduleRequestStatus" NOT NULL DEFAULT 'PENDING',
    "respondedById" TEXT,
    "respondedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "match_reschedule_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "match_reschedule_requests_matchId_idx" ON "match_reschedule_requests"("matchId");
CREATE INDEX "match_reschedule_requests_requestedById_idx" ON "match_reschedule_requests"("requestedById");
CREATE INDEX "match_reschedule_requests_status_idx" ON "match_reschedule_requests"("status");

-- AddForeignKey
ALTER TABLE "match_reschedule_requests" ADD CONSTRAINT "match_reschedule_requests_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "matches"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "match_reschedule_requests" ADD CONSTRAINT "match_reschedule_requests_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "match_reschedule_requests" ADD CONSTRAINT "match_reschedule_requests_respondedById_fkey" FOREIGN KEY ("respondedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

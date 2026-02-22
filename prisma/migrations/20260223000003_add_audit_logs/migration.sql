-- CreateEnum
CREATE TYPE "AuditAction" AS ENUM (
  'USER_DISABLED',
  'USER_ENABLED',
  'USER_SKILL_TIER_SET',
  'LEAGUE_STATUS_CHANGED',
  'LEAGUE_BULK_STATUS',
  'LEAGUE_BULK_UPDATE',
  'DISPUTE_RESOLVED',
  'DISPUTE_DISMISSED',
  'SKILL_VERIFICATION_APPROVED',
  'SKILL_VERIFICATION_REJECTED',
  'SEASON_CREATED',
  'SEASON_UPDATED',
  'SEASON_DELETED',
  'ANNOUNCEMENT_CREATED',
  'ANNOUNCEMENT_DELETED'
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "action" "AuditAction" NOT NULL,
    "entityType" TEXT,
    "entityId" TEXT,
    "details" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "audit_logs_actorId_idx" ON "audit_logs"("actorId");

-- CreateIndex
CREATE INDEX "audit_logs_action_idx" ON "audit_logs"("action");

-- CreateIndex
CREATE INDEX "audit_logs_createdAt_idx" ON "audit_logs"("createdAt");

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

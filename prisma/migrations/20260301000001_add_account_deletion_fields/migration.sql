-- AlterTable
ALTER TABLE "users" ADD COLUMN "deleteRequestedAt" TIMESTAMP(3);
ALTER TABLE "users" ADD COLUMN "deletedAt" TIMESTAMP(3);

-- AlterEnum
ALTER TYPE "AuditAction" ADD VALUE 'ACCOUNT_DELETION_REQUESTED';
ALTER TYPE "AuditAction" ADD VALUE 'ACCOUNT_DELETION_CANCELLED';
ALTER TYPE "AuditAction" ADD VALUE 'ACCOUNT_DELETION_COMPLETED';

-- CreateIndex
CREATE INDEX "users_deleteRequestedAt_idx" ON "users"("deleteRequestedAt");

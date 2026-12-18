-- FC Mobile: audit trail for weekly prize payouts, week close, and config changes.

-- AlterEnum
ALTER TYPE "AuditAction" ADD VALUE 'FC_MOBILE_PRIZE_PAID';
ALTER TYPE "AuditAction" ADD VALUE 'FC_MOBILE_WEEK_CLOSED';
ALTER TYPE "AuditAction" ADD VALUE 'FC_MOBILE_CONFIG_UPDATED';

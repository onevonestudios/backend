-- AlterTable
ALTER TABLE "risk_threshold_configs" ADD COLUMN "autoConfirmDelayMs" BIGINT NOT NULL DEFAULT 86400000;

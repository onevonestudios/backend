-- CreateEnum
CREATE TYPE "DisconnectResolution" AS ENUM (
  'PENDING_REPLAY',
  'PENDING_VOD_ANALYSIS',
  'RESOLVED_BY_VOD',
  'RESOLVED_BY_PROOF',
  'RESOLVED_MANUAL_REVIEW'
);

-- AlterEnum (idempotent so re-running is safe on already-migrated envs)
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'MATCH_DISCONNECT_REPORTED';

-- AlterTable
ALTER TABLE "match_rooms"
  ADD COLUMN IF NOT EXISTS "disconnectReportedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "disconnectReportedById" TEXT,
  ADD COLUMN IF NOT EXISTS "disconnectMinutesElapsed" INTEGER,
  ADD COLUMN IF NOT EXISTS "disconnectResolution" "DisconnectResolution",
  ADD COLUMN IF NOT EXISTS "disconnectResolutionSource" TEXT,
  ADD COLUMN IF NOT EXISTS "disconnectReason" VARCHAR(280);

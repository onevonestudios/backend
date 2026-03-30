-- CreateEnum
CREATE TYPE "MatchRoomStatus" AS ENUM ('WAITING', 'ACTIVE', 'EXPIRED', 'COMPLETED');

-- CreateEnum
CREATE TYPE "ProofType" AS ENUM ('SCREENSHOT', 'VIDEO', 'STREAM');

-- CreateEnum
CREATE TYPE "ProofValidationStatus" AS ENUM ('PENDING', 'VALID', 'INVALID');

-- CreateEnum
CREATE TYPE "StreamPlatform" AS ENUM ('TWITCH', 'YOUTUBE', 'OTHER');

-- CreateEnum
CREATE TYPE "RiskAction" AS ENUM ('AUTO_APPROVE', 'SOFT_FLAG', 'HARD_FLAG', 'BLOCK');

-- CreateEnum
CREATE TYPE "ReviewDecision" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'ESCALATED', 'INFO_REQUESTED');

-- AlterEnum
ALTER TYPE "MatchStatus" ADD VALUE 'ROOM_ACTIVE';
ALTER TYPE "MatchStatus" ADD VALUE 'PENDING_PROOF';

-- CreateTable
CREATE TABLE "match_rooms" (
    "id" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "roomCode" TEXT NOT NULL,
    "status" "MatchRoomStatus" NOT NULL DEFAULT 'WAITING',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "playerAJoinedAt" TIMESTAMP(3),
    "playerBJoinedAt" TIMESTAMP(3),
    "matchStartedAt" TIMESTAMP(3),
    "matchEndedAt" TIMESTAMP(3),
    "proofDeadline" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "match_rooms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "match_proofs" (
    "id" TEXT NOT NULL,
    "matchRoomId" TEXT NOT NULL,
    "playerId" TEXT NOT NULL,
    "proofType" "ProofType" NOT NULL,
    "fileUrl" TEXT,
    "fileHash" TEXT,
    "perceptualHash" TEXT,
    "fileSizeBytes" INTEGER,
    "metadata" JSONB,
    "validationStatus" "ProofValidationStatus" NOT NULL DEFAULT 'PENDING',
    "validationErrors" TEXT[],
    "validatedAt" TIMESTAMP(3),
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "match_proofs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "match_streams" (
    "id" TEXT NOT NULL,
    "matchRoomId" TEXT NOT NULL,
    "playerId" TEXT NOT NULL,
    "platform" "StreamPlatform" NOT NULL,
    "streamUrl" TEXT NOT NULL,
    "streamId" TEXT,
    "streamStartedAt" TIMESTAMP(3),
    "streamEndedAt" TIMESTAMP(3),
    "isLiveVerified" BOOLEAN NOT NULL DEFAULT false,
    "vodAvailable" BOOLEAN NOT NULL DEFAULT false,
    "validationStatus" "ProofValidationStatus" NOT NULL DEFAULT 'PENDING',
    "validationError" TEXT,
    "validatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "match_streams_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "match_risk_assessments" (
    "id" TEXT NOT NULL,
    "matchRoomId" TEXT NOT NULL,
    "totalScore" INTEGER NOT NULL DEFAULT 0,
    "normalizedScore" INTEGER NOT NULL DEFAULT 0,
    "factors" JSONB NOT NULL,
    "action" "RiskAction" NOT NULL DEFAULT 'AUTO_APPROVE',
    "assessedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "match_risk_assessments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "match_reviews" (
    "id" TEXT NOT NULL,
    "matchRoomId" TEXT NOT NULL,
    "decision" "ReviewDecision" NOT NULL DEFAULT 'PENDING',
    "reviewerId" TEXT,
    "reason" TEXT,
    "notes" TEXT,
    "additionalProofDeadline" TIMESTAMP(3),
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "match_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "proof_challenges" (
    "id" TEXT NOT NULL,
    "matchRoomId" TEXT NOT NULL,
    "playerId" TEXT NOT NULL,
    "triggeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deadline" TIMESTAMP(3) NOT NULL,
    "respondedAt" TIMESTAMP(3),
    "proofUrl" TEXT,
    "isValid" BOOLEAN,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "proof_challenges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "player_reputations" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "reputationScore" INTEGER NOT NULL DEFAULT 500,
    "verifiedMatchesCount" INTEGER NOT NULL DEFAULT 0,
    "flaggedMatchesCount" INTEGER NOT NULL DEFAULT 0,
    "fraudConfirmedCount" INTEGER NOT NULL DEFAULT 0,
    "lastUpdatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "player_reputations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reputation_history" (
    "id" TEXT NOT NULL,
    "reputationId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "scoreDelta" INTEGER NOT NULL,
    "scoreBefore" INTEGER NOT NULL,
    "scoreAfter" INTEGER NOT NULL,
    "matchId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reputation_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "risk_threshold_configs" (
    "id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "autoApproveMax" INTEGER NOT NULL DEFAULT 30,
    "softFlagMax" INTEGER NOT NULL DEFAULT 50,
    "hardFlagMax" INTEGER NOT NULL DEFAULT 70,
    "factorWeights" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "risk_threshold_configs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "match_rooms_matchId_key" ON "match_rooms"("matchId");

-- CreateIndex
CREATE UNIQUE INDEX "match_rooms_roomCode_key" ON "match_rooms"("roomCode");

-- CreateIndex
CREATE INDEX "match_rooms_roomCode_idx" ON "match_rooms"("roomCode");

-- CreateIndex
CREATE INDEX "match_rooms_status_idx" ON "match_rooms"("status");

-- CreateIndex
CREATE INDEX "match_rooms_expiresAt_idx" ON "match_rooms"("expiresAt");

-- CreateIndex
CREATE INDEX "match_proofs_matchRoomId_idx" ON "match_proofs"("matchRoomId");

-- CreateIndex
CREATE INDEX "match_proofs_playerId_idx" ON "match_proofs"("playerId");

-- CreateIndex
CREATE INDEX "match_proofs_fileHash_idx" ON "match_proofs"("fileHash");

-- CreateIndex
CREATE INDEX "match_proofs_perceptualHash_idx" ON "match_proofs"("perceptualHash");

-- CreateIndex
CREATE INDEX "match_streams_matchRoomId_idx" ON "match_streams"("matchRoomId");

-- CreateIndex
CREATE INDEX "match_streams_playerId_idx" ON "match_streams"("playerId");

-- CreateIndex
CREATE UNIQUE INDEX "match_risk_assessments_matchRoomId_key" ON "match_risk_assessments"("matchRoomId");

-- CreateIndex
CREATE UNIQUE INDEX "match_reviews_matchRoomId_key" ON "match_reviews"("matchRoomId");

-- CreateIndex
CREATE INDEX "match_reviews_decision_idx" ON "match_reviews"("decision");

-- CreateIndex
CREATE INDEX "match_reviews_createdAt_idx" ON "match_reviews"("createdAt");

-- CreateIndex
CREATE INDEX "proof_challenges_matchRoomId_idx" ON "proof_challenges"("matchRoomId");

-- CreateIndex
CREATE INDEX "proof_challenges_playerId_idx" ON "proof_challenges"("playerId");

-- CreateIndex
CREATE UNIQUE INDEX "player_reputations_userId_key" ON "player_reputations"("userId");

-- CreateIndex
CREATE INDEX "reputation_history_reputationId_idx" ON "reputation_history"("reputationId");

-- CreateIndex
CREATE INDEX "reputation_history_createdAt_idx" ON "reputation_history"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "risk_threshold_configs_version_key" ON "risk_threshold_configs"("version");

-- AddForeignKey
ALTER TABLE "match_rooms" ADD CONSTRAINT "match_rooms_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "matches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "match_proofs" ADD CONSTRAINT "match_proofs_matchRoomId_fkey" FOREIGN KEY ("matchRoomId") REFERENCES "match_rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "match_proofs" ADD CONSTRAINT "match_proofs_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "match_streams" ADD CONSTRAINT "match_streams_matchRoomId_fkey" FOREIGN KEY ("matchRoomId") REFERENCES "match_rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "match_streams" ADD CONSTRAINT "match_streams_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "match_risk_assessments" ADD CONSTRAINT "match_risk_assessments_matchRoomId_fkey" FOREIGN KEY ("matchRoomId") REFERENCES "match_rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "match_reviews" ADD CONSTRAINT "match_reviews_matchRoomId_fkey" FOREIGN KEY ("matchRoomId") REFERENCES "match_rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "match_reviews" ADD CONSTRAINT "match_reviews_reviewerId_fkey" FOREIGN KEY ("reviewerId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proof_challenges" ADD CONSTRAINT "proof_challenges_matchRoomId_fkey" FOREIGN KEY ("matchRoomId") REFERENCES "match_rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proof_challenges" ADD CONSTRAINT "proof_challenges_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "player_reputations" ADD CONSTRAINT "player_reputations_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reputation_history" ADD CONSTRAINT "reputation_history_reputationId_fkey" FOREIGN KEY ("reputationId") REFERENCES "player_reputations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateEnum
CREATE TYPE "SpectatorChatMessageKind" AS ENUM ('TEXT', 'EMOJI');

-- CreateEnum
CREATE TYPE "SpectatorPollChoice" AS ENUM ('PLAYER1', 'PLAYER2');

-- CreateTable
CREATE TABLE "match_spectator_chat_messages" (
    "id" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "spectatorId" TEXT NOT NULL,
    "displayLabel" TEXT,
    "kind" "SpectatorChatMessageKind" NOT NULL,
    "text" VARCHAR(500),
    "emoji" VARCHAR(32),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "match_spectator_chat_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "match_spectator_poll_votes" (
    "id" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "spectatorId" TEXT NOT NULL,
    "choice" "SpectatorPollChoice" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "match_spectator_poll_votes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "match_spectator_chat_messages_matchId_createdAt_idx" ON "match_spectator_chat_messages"("matchId", "createdAt");

-- CreateIndex
CREATE INDEX "match_spectator_poll_votes_matchId_idx" ON "match_spectator_poll_votes"("matchId");

-- CreateIndex
CREATE UNIQUE INDEX "match_spectator_poll_votes_matchId_spectatorId_key" ON "match_spectator_poll_votes"("matchId", "spectatorId");

-- AddForeignKey
ALTER TABLE "match_spectator_chat_messages" ADD CONSTRAINT "match_spectator_chat_messages_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "matches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "match_spectator_poll_votes" ADD CONSTRAINT "match_spectator_poll_votes_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "matches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

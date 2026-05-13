-- CreateTable
CREATE TABLE "match_room_feedback" (
    "id" TEXT NOT NULL,
    "matchRoomId" TEXT NOT NULL,
    "playerId" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "overallRating" INTEGER NOT NULL,
    "wouldRecommend" INTEGER NOT NULL,
    "whatWorked" TEXT,
    "whatToImprove" TEXT,
    "quickTags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "match_room_feedback_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "match_room_feedback_matchRoomId_playerId_key" ON "match_room_feedback"("matchRoomId", "playerId");

-- CreateIndex
CREATE INDEX "match_room_feedback_matchId_idx" ON "match_room_feedback"("matchId");

-- CreateIndex
CREATE INDEX "match_room_feedback_playerId_idx" ON "match_room_feedback"("playerId");

-- AddForeignKey
ALTER TABLE "match_room_feedback" ADD CONSTRAINT "match_room_feedback_matchRoomId_fkey" FOREIGN KEY ("matchRoomId") REFERENCES "match_rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "match_room_feedback" ADD CONSTRAINT "match_room_feedback_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "match_room_feedback" ADD CONSTRAINT "match_room_feedback_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "matches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

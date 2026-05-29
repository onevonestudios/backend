-- CreateTable
CREATE TABLE "match_room_chat_messages" (
    "id" TEXT NOT NULL,
    "matchRoomId" TEXT NOT NULL,
    "senderId" TEXT NOT NULL,
    "senderRole" "UserRole" NOT NULL,
    "text" VARCHAR(2000) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "match_room_chat_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "match_room_chat_messages_matchRoomId_createdAt_idx" ON "match_room_chat_messages"("matchRoomId", "createdAt");

-- CreateIndex
CREATE INDEX "match_room_chat_messages_senderId_idx" ON "match_room_chat_messages"("senderId");

-- AddForeignKey
ALTER TABLE "match_room_chat_messages" ADD CONSTRAINT "match_room_chat_messages_matchRoomId_fkey" FOREIGN KEY ("matchRoomId") REFERENCES "match_rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "match_room_chat_messages" ADD CONSTRAINT "match_room_chat_messages_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

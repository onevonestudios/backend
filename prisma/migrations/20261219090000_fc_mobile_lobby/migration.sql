ALTER TABLE "match_rooms"
    ADD COLUMN "mobileLobbyRevision" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "mobileLobbyConfirmedP1" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "mobileLobbyConfirmedP2" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "mobileStreamEvidence" JSONB;

CREATE TABLE "mobile_lobbies" (
    "matchRoomId" TEXT NOT NULL,
    "hostId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "code" TEXT,
    "codeKey" TEXT,
    "url" TEXT,
    CONSTRAINT "mobile_lobbies_pkey" PRIMARY KEY ("matchRoomId"),
    CONSTRAINT "mobile_lobbies_matchRoomId_fkey" FOREIGN KEY ("matchRoomId")
        REFERENCES "match_rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "mobile_lobbies_claim_or_invite" CHECK (
        ("expiresAt" IS NULL) = ("code" IS NOT NULL OR "url" IS NOT NULL)
        AND ("code" IS NULL) = ("codeKey" IS NULL)
    )
);

CREATE UNIQUE INDEX "mobile_lobbies_codeKey_key" ON "mobile_lobbies"("codeKey");
CREATE UNIQUE INDEX "mobile_lobbies_url_key" ON "mobile_lobbies"("url");
CREATE INDEX "mobile_lobbies_expiresAt_idx" ON "mobile_lobbies"("expiresAt");

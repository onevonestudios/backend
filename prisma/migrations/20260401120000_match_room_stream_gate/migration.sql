-- Match room stream ritual: verification code, per-player activation, live gate snapshot fields

ALTER TABLE "match_rooms" ADD COLUMN "verificationCode" TEXT;
UPDATE "match_rooms" SET "verificationCode" = upper(substr(md5("id"::text), 1, 8));
ALTER TABLE "match_rooms" ALTER COLUMN "verificationCode" SET NOT NULL;
CREATE UNIQUE INDEX "match_rooms_verificationCode_key" ON "match_rooms"("verificationCode");

ALTER TABLE "match_rooms" ADD COLUMN "streamSetupDeadlineAt" TIMESTAMP(3);
ALTER TABLE "match_rooms" ADD COLUMN "player1StreamPlatform" "StreamPlatform";
ALTER TABLE "match_rooms" ADD COLUMN "player1StreamSubject" TEXT;
ALTER TABLE "match_rooms" ADD COLUMN "player1StreamActivatedAt" TIMESTAMP(3);
ALTER TABLE "match_rooms" ADD COLUMN "player2StreamPlatform" "StreamPlatform";
ALTER TABLE "match_rooms" ADD COLUMN "player2StreamSubject" TEXT;
ALTER TABLE "match_rooms" ADD COLUMN "player2StreamActivatedAt" TIMESTAMP(3);
ALTER TABLE "match_rooms" ADD COLUMN "streamGateLiveSince" TIMESTAMP(3);
ALTER TABLE "match_rooms" ADD COLUMN "streamGateConsecutiveLive" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "match_rooms" ADD COLUMN "streamFeaturedTwitchLogin" TEXT;
ALTER TABLE "match_rooms" ADD COLUMN "streamFeaturedYoutubeVideoId" TEXT;
ALTER TABLE "match_rooms" ADD COLUMN "streamLastProbeAt" TIMESTAMP(3);

-- Rooms already at "both joined" pre-kickoff: give them a fresh stream setup window from migration time
UPDATE "match_rooms"
SET "streamSetupDeadlineAt" = CURRENT_TIMESTAMP + interval '8 minutes'
WHERE "playerAJoinedAt" IS NOT NULL
  AND "playerBJoinedAt" IS NOT NULL
  AND "matchStartedAt" IS NULL
  AND "streamSetupDeadlineAt" IS NULL;

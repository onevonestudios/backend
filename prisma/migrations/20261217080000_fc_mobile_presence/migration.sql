-- Live FC Mobile presence: last app heartbeat, not queue/match history.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "fcMobileLastSeenAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "users_fcMobileLastSeenAt_idx" ON "users"("fcMobileLastSeenAt");

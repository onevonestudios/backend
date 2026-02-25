-- CreateIndex (idempotent: skip if index already exists)
CREATE INDEX IF NOT EXISTS "payments_stripePaymentIntentId_idx" ON "payments"("stripePaymentIntentId");

-- RenameForeignKey (idempotent: only rename if old constraint name exists)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'seasons_leagueId_fkey') THEN
    ALTER TABLE "league_seasons" RENAME CONSTRAINT "seasons_leagueId_fkey" TO "league_seasons_leagueId_fkey";
  END IF;
END $$;

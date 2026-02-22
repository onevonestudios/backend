-- CreateIndex
CREATE INDEX "payments_stripePaymentIntentId_idx" ON "payments"("stripePaymentIntentId");

-- RenameForeignKey
ALTER TABLE "league_seasons" RENAME CONSTRAINT "seasons_leagueId_fkey" TO "league_seasons_leagueId_fkey";

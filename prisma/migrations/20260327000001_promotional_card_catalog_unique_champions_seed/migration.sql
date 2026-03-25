-- Earned-card uniqueness per (userId, sourceLeagueSeasonId, catalogId).
-- CHAMPIONS · LEAGUE catalog row: seeded in prisma/seeder/promotional-cards.seeder.ts (`seedPromotionalCards`).

DROP INDEX IF EXISTS "promotional_card_instances_userId_sourceLeagueSeasonId_key";

CREATE UNIQUE INDEX "promotional_card_instances_userId_sourceLeagueSeasonId_catalogId_key"
ON "promotional_card_instances" ("userId", "sourceLeagueSeasonId", "catalogId");

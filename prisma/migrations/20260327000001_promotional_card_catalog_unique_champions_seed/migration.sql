-- Earned-card uniqueness per catalog per season + Champions catalog (runs after enum values exist)

DROP INDEX IF EXISTS "promotional_card_instances_userId_sourceLeagueSeasonId_key";

CREATE UNIQUE INDEX "promotional_card_instances_userId_sourceLeagueSeasonId_catalogId_key"
ON "promotional_card_instances" ("userId", "sourceLeagueSeasonId", "catalogId");

INSERT INTO "promotional_card_catalog" ("id", "skillTier", "tierType", "label", "isActive", "createdAt", "updatedAt")
SELECT
  'cl_catalog_champions_league_pass',
  'CHAMPIONS'::"SkillTier",
  'LEAGUE'::"TierType",
  'Champions League qualifier pass',
  true,
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
WHERE NOT EXISTS (
  SELECT 1 FROM "promotional_card_catalog" WHERE "skillTier" = 'CHAMPIONS' AND "tierType" = 'LEAGUE'
);

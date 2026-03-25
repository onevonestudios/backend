-- Replaced broken RenameIndex: source name `promotional_card_instances_userId_sourceLeagueSeasonId_catalogI`
-- does not exist on DB (truncated / shadow-only artifact). Original unique was
-- `promotional_card_instances_userId_sourceLeagueSeasonId_key`.
--
-- Drop old unique + create (userId, sourceLeagueSeasonId, catalogId) + Champions seed
-- is handled in `20260327000001_promotional_card_catalog_unique_champions_seed`.
SELECT 1;

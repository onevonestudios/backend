-- Stable promotional_card_catalog primary keys: `cl_catalog_<skill>_<tier>` and
-- `cl_catalog_champions_league_pass` for ELITE · LEAGUE. Child FKs use ON UPDATE CASCADE.

UPDATE "promotional_card_catalog" SET id = 'cl_catalog_beginner_academy' WHERE "skillTier" = 'BEGINNER' AND "tierType" = 'ACADEMY';
UPDATE "promotional_card_catalog" SET id = 'cl_catalog_beginner_regional' WHERE "skillTier" = 'BEGINNER' AND "tierType" = 'REGIONAL';
UPDATE "promotional_card_catalog" SET id = 'cl_catalog_beginner_conference' WHERE "skillTier" = 'BEGINNER' AND "tierType" = 'CONFERENCE';
UPDATE "promotional_card_catalog" SET id = 'cl_catalog_beginner_premier' WHERE "skillTier" = 'BEGINNER' AND "tierType" = 'PREMIER';

UPDATE "promotional_card_catalog" SET id = 'cl_catalog_intermediate_academy' WHERE "skillTier" = 'INTERMEDIATE' AND "tierType" = 'ACADEMY';
UPDATE "promotional_card_catalog" SET id = 'cl_catalog_intermediate_regional' WHERE "skillTier" = 'INTERMEDIATE' AND "tierType" = 'REGIONAL';
UPDATE "promotional_card_catalog" SET id = 'cl_catalog_intermediate_conference' WHERE "skillTier" = 'INTERMEDIATE' AND "tierType" = 'CONFERENCE';
UPDATE "promotional_card_catalog" SET id = 'cl_catalog_intermediate_premier' WHERE "skillTier" = 'INTERMEDIATE' AND "tierType" = 'PREMIER';

UPDATE "promotional_card_catalog" SET id = 'cl_catalog_advanced_academy' WHERE "skillTier" = 'ADVANCED' AND "tierType" = 'ACADEMY';
UPDATE "promotional_card_catalog" SET id = 'cl_catalog_advanced_regional' WHERE "skillTier" = 'ADVANCED' AND "tierType" = 'REGIONAL';
UPDATE "promotional_card_catalog" SET id = 'cl_catalog_advanced_conference' WHERE "skillTier" = 'ADVANCED' AND "tierType" = 'CONFERENCE';
UPDATE "promotional_card_catalog" SET id = 'cl_catalog_advanced_premier' WHERE "skillTier" = 'ADVANCED' AND "tierType" = 'PREMIER';

UPDATE "promotional_card_catalog" SET id = 'cl_catalog_elite_academy' WHERE "skillTier" = 'ELITE' AND "tierType" = 'ACADEMY';
UPDATE "promotional_card_catalog" SET id = 'cl_catalog_elite_regional' WHERE "skillTier" = 'ELITE' AND "tierType" = 'REGIONAL';
UPDATE "promotional_card_catalog" SET id = 'cl_catalog_elite_conference' WHERE "skillTier" = 'ELITE' AND "tierType" = 'CONFERENCE';
UPDATE "promotional_card_catalog" SET id = 'cl_catalog_elite_premier' WHERE "skillTier" = 'ELITE' AND "tierType" = 'PREMIER';

UPDATE "promotional_card_catalog" SET id = 'cl_catalog_champions_league_pass' WHERE "skillTier" = 'ELITE' AND "tierType" = 'LEAGUE';

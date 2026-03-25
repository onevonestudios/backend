-- Champions League qualifier pass is catalog key (ELITE, LEAGUE), not a fifth skill tier.
-- Normalize any legacy CHAMPIONS values, then replace the Postgres enum (PG cannot drop enum values in place).

-- If both (CHAMPIONS, LEAGUE) and (ELITE, LEAGUE) catalog rows exist, merge into ELITE and drop the legacy row.
DO $$
DECLARE
  champs_id TEXT;
  elite_id TEXT;
BEGIN
  SELECT id INTO champs_id FROM "promotional_card_catalog" WHERE "skillTier" = 'CHAMPIONS' AND "tierType" = 'LEAGUE' LIMIT 1;
  SELECT id INTO elite_id FROM "promotional_card_catalog" WHERE "skillTier" = 'ELITE' AND "tierType" = 'LEAGUE' LIMIT 1;
  IF champs_id IS NOT NULL AND elite_id IS NOT NULL AND champs_id IS DISTINCT FROM elite_id THEN
    UPDATE "promotional_card_instances" SET "catalogId" = elite_id WHERE "catalogId" = champs_id;
    UPDATE "promotional_card_store_skus" SET "catalogId" = elite_id WHERE "catalogId" = champs_id;
    DELETE FROM "promotional_card_catalog" WHERE id = champs_id;
  END IF;
END $$;

UPDATE "users" SET "skillTier" = 'ELITE' WHERE "skillTier" = 'CHAMPIONS';
UPDATE "skill_verifications" SET "skillTier" = 'ELITE' WHERE "skillTier" = 'CHAMPIONS';
UPDATE "season_eligibilities" SET "skillTier" = 'ELITE' WHERE "skillTier" = 'CHAMPIONS';
UPDATE "promotional_card_catalog" SET "skillTier" = 'ELITE' WHERE "skillTier" = 'CHAMPIONS';
UPDATE "promotional_card_instances" SET "skillTier" = 'ELITE' WHERE "skillTier" = 'CHAMPIONS';
DELETE FROM "rank_thresholds" WHERE "tier" = 'CHAMPIONS';
DELETE FROM "season_tiers" WHERE "tier" = 'CHAMPIONS';

UPDATE "leagues"
SET "tiers" = COALESCE(
  ARRAY(
    SELECT CASE
      WHEN u.elem::text = 'CHAMPIONS' THEN 'ELITE'::"SkillTier"
      ELSE u.elem
    END
    FROM unnest("tiers") AS u(elem)
  ),
  ARRAY[]::"SkillTier"[]
)
WHERE EXISTS (SELECT 1 FROM unnest("tiers") AS x WHERE x::text = 'CHAMPIONS');

CREATE TYPE "SkillTier_new" AS ENUM ('ELITE', 'ADVANCED', 'INTERMEDIATE', 'BEGINNER');

ALTER TABLE "users" ALTER COLUMN "skillTier" DROP DEFAULT;
ALTER TABLE "users" ALTER COLUMN "skillTier" TYPE "SkillTier_new" USING ("skillTier"::text::"SkillTier_new");
ALTER TABLE "users" ALTER COLUMN "skillTier" SET DEFAULT 'BEGINNER'::"SkillTier_new";

ALTER TABLE "skill_verifications" ALTER COLUMN "skillTier" TYPE "SkillTier_new" USING ("skillTier"::text::"SkillTier_new");

ALTER TABLE "rank_thresholds" ALTER COLUMN "tier" TYPE "SkillTier_new" USING ("tier"::text::"SkillTier_new");

ALTER TABLE "season_tiers" ALTER COLUMN "tier" TYPE "SkillTier_new" USING ("tier"::text::"SkillTier_new");

-- PG forbids subqueries in ALTER COLUMN ... USING; migrate array via a side column + UPDATE.
ALTER TABLE "leagues" ADD COLUMN "tiers_new" "SkillTier_new"[];

UPDATE "leagues" l
SET "tiers_new" = CASE
  WHEN l."tiers" IS NULL THEN NULL
  ELSE COALESCE(
    (SELECT array_agg(u.elem::text::"SkillTier_new") FROM unnest(l."tiers") AS u(elem)),
    ARRAY[]::"SkillTier_new"[]
  )
END;

ALTER TABLE "leagues" DROP COLUMN "tiers";
ALTER TABLE "leagues" RENAME COLUMN "tiers_new" TO "tiers";

ALTER TABLE "season_eligibilities" ALTER COLUMN "skillTier" TYPE "SkillTier_new" USING ("skillTier"::text::"SkillTier_new");

ALTER TABLE "promotional_card_catalog" ALTER COLUMN "skillTier" TYPE "SkillTier_new" USING ("skillTier"::text::"SkillTier_new");

ALTER TABLE "promotional_card_instances" ALTER COLUMN "skillTier" TYPE "SkillTier_new" USING ("skillTier"::text::"SkillTier_new");

DROP TYPE "SkillTier";
ALTER TYPE "SkillTier_new" RENAME TO "SkillTier";

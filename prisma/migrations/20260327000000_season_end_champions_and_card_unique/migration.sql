-- PostgreSQL: new enum values must be committed before use elsewhere.
-- This migration only extends enums (separate transaction from catalog/index changes).

DO $$ BEGIN
  ALTER TYPE "SkillTier" ADD VALUE 'CHAMPIONS';
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TYPE "TierType" ADD VALUE 'LEAGUE';
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

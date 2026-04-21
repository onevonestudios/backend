-- Convert existing values from PilotSkillLevel -> SkillTier (in-place)
ALTER TABLE "pilot_applications"
ALTER COLUMN "skillLevel" TYPE "SkillTier"
USING (
  CASE "skillLevel"::text
    WHEN 'BEGINNER' THEN 'BEGINNER'
    WHEN 'INTERMEDIATE' THEN 'INTERMEDIATE'
    WHEN 'ADVANCED' THEN 'ADVANCED'
    WHEN 'PRO' THEN 'ELITE'
    ELSE 'BEGINNER'
  END
)::"SkillTier";

-- Drop old enum (no longer referenced)
DROP TYPE "PilotSkillLevel";

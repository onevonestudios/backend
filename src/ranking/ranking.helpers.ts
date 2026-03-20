import { SkillTier } from '@prisma/client';

export function buildSeededRankState(
  skillTier: SkillTier,
  competitivePoints: number,
  thresholdFloorByTier: Record<SkillTier, number>,
) {
  const floor = thresholdFloorByTier[skillTier] ?? 0;

  return {
    skillTier,
    rankPointsCompetitive: competitivePoints,
    rankPointsAdjustment: floor - competitivePoints,
    rankPointsTotal: floor,
  };
}

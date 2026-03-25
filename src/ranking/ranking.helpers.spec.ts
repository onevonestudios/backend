import { SkillTier } from '@prisma/client';
import { buildSeededRankState } from './ranking.helpers';

describe('ranking helpers', () => {
  const thresholdFloorByTier: Record<SkillTier, number> = {
    BEGINNER: 0,
    INTERMEDIATE: 201,
    ADVANCED: 501,
    ELITE: 1501,
    CHAMPIONS: 1501,
  };

  it('seeds existing users to the configured floor while preserving competitive points', () => {
    expect(buildSeededRankState(SkillTier.ADVANCED, 320, thresholdFloorByTier)).toEqual({
      skillTier: SkillTier.ADVANCED,
      rankPointsCompetitive: 320,
      rankPointsAdjustment: 181,
      rankPointsTotal: 501,
    });
  });

  it('supports negative adjustments when seeded floor is below historical competitive points', () => {
    expect(buildSeededRankState(SkillTier.BEGINNER, 275, thresholdFloorByTier)).toEqual({
      skillTier: SkillTier.BEGINNER,
      rankPointsCompetitive: 275,
      rankPointsAdjustment: -275,
      rankPointsTotal: 0,
    });
  });
});

import { SkillTier } from '@prisma/client';

import { RankingService } from './ranking.service';

const THRESHOLDS = [
  { tier: SkillTier.BEGINNER, minPoints: 0, maxPoints: 200 },
  { tier: SkillTier.INTERMEDIATE, minPoints: 201, maxPoints: 500 },
  { tier: SkillTier.ADVANCED, minPoints: 501, maxPoints: 1500 },
  { tier: SkillTier.ELITE, minPoints: 1501, maxPoints: null },
];

describe('ranking service tier floor alignment', () => {
  const prisma = {
    user: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    rankThreshold: {
      findMany: jest.fn(),
    },
  } as any;

  const service = new RankingService(prisma);

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.rankThreshold.findMany.mockResolvedValue(THRESHOLDS);
  });

  it('sets promoted users to the floor of the promoted tier', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      rankPointsCompetitive: 120,
    });
    prisma.user.update.mockResolvedValue({
      id: 'user-1',
      skillTier: SkillTier.INTERMEDIATE,
      rankPointsTotal: 201,
      rankPointsAdjustment: 81,
    });

    await service.setUserRankPoints('user-1', {
      skillTier: SkillTier.INTERMEDIATE,
    });

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: {
        skillTier: SkillTier.INTERMEDIATE,
        rankPointsTotal: 201,
        rankPointsAdjustment: 81,
      },
    });
  });

  it('sets relegated users to the floor of the relegated tier', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-2',
      rankPointsCompetitive: 900,
    });
    prisma.user.update.mockResolvedValue({
      id: 'user-2',
      skillTier: SkillTier.ADVANCED,
      rankPointsTotal: 501,
      rankPointsAdjustment: -399,
    });

    await service.setUserRankPoints('user-2', {
      skillTier: SkillTier.ADVANCED,
    });

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'user-2' },
      data: {
        skillTier: SkillTier.ADVANCED,
        rankPointsTotal: 501,
        rankPointsAdjustment: -399,
      },
    });
  });
});

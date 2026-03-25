import { PrismaClient, SkillTier } from '@prisma/client';

/** Bootstrap bands (admins can edit via API). Must match `RankingService` ORDERED_TIERS (4 rows). */
export const DEFAULT_RANK_THRESHOLDS: Array<{
  tier: SkillTier;
  minPoints: number;
  maxPoints: number | null;
}> = [
  { tier: SkillTier.BEGINNER, minPoints: 0, maxPoints: 200 },
  { tier: SkillTier.INTERMEDIATE, minPoints: 201, maxPoints: 500 },
  { tier: SkillTier.ADVANCED, minPoints: 501, maxPoints: 1500 },
  { tier: SkillTier.ELITE, minPoints: 1501, maxPoints: null },
];

export async function seedRankThresholds(prisma: PrismaClient): Promise<void> {
  console.log('🌱 Seeding rank thresholds...');
  for (const row of DEFAULT_RANK_THRESHOLDS) {
    await prisma.rankThreshold.upsert({
      where: { tier: row.tier },
      update: { minPoints: row.minPoints, maxPoints: row.maxPoints },
      create: {
        tier: row.tier,
        minPoints: row.minPoints,
        maxPoints: row.maxPoints,
      },
    });
  }
  console.log('✅ Rank thresholds: BEGINNER → ELITE');
}

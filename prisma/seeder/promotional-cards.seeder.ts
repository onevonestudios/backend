import { PrismaClient, SeasonPeriodStatus, SkillTier, TierType } from '@prisma/client';

const SKILL: SkillTier[] = ['BEGINNER', 'INTERMEDIATE', 'ADVANCED', 'ELITE'];
const TIER: TierType[] = ['ACADEMY', 'REGIONAL', 'CONFERENCE', 'PREMIER'];

const LABELS: Record<SkillTier, string> = {
  BEGINNER: 'Beginner',
  INTERMEDIATE: 'Intermediate',
  ADVANCED: 'Advanced',
  ELITE: 'Elite',
};

const CHAMPIONS_LEAGUE_PASS_LABEL = 'Champions League';

const TIER_LABELS: Record<TierType, string> = {
  ACADEMY: 'Academy',
  REGIONAL: 'Regional',
  CONFERENCE: 'Conference',
  PREMIER: 'Premier',
  LEAGUE: 'Champions League',
};

/**
 * Upserts promotional card catalog (16 combinations) and a default store SKU per row.
 * SKU price defaults to SeasonTier.entryFeeCents for ACTIVE season + skill tier, else 1000 cents.
 */
export async function seedPromotionalCards(prisma: PrismaClient) {
  console.log('🌱 Seeding promotional card catalog & store SKUs...');

  const activeSeason = await prisma.season.findFirst({
    where: { status: SeasonPeriodStatus.ACTIVE },
    orderBy: [{ startDate: 'desc' }],
  });

  for (const skillTier of SKILL) {
    for (const tierType of TIER) {
      const label = `${LABELS[skillTier]} · ${TIER_LABELS[tierType]}`;
      const catalog = await prisma.promotionalCardCatalog.upsert({
        where: {
          skillTier_tierType: { skillTier, tierType },
        },
        create: {
          skillTier,
          tierType,
          label,
          isActive: true,
        },
        update: { label, isActive: true },
      });

      let priceCents = 1000;
      if (activeSeason) {
        const st = await prisma.seasonTier.findUnique({
          where: {
            seasonId_tier: { seasonId: activeSeason.id, tier: skillTier },
          },
        });
        if (st && st.entryFeeCents > 0) {
          priceCents = st.entryFeeCents;
        }
      }

      const existingSku = await prisma.promotionalCardStoreSku.findFirst({
        where: { catalogId: catalog.id, isActive: true },
      });
      if (!existingSku) {
        await prisma.promotionalCardStoreSku.create({
          data: {
            catalogId: catalog.id,
            priceCents,
            currency: 'usd',
            isActive: true,
          },
        });
      }
    }
  }

  const clLabel = `${CHAMPIONS_LEAGUE_PASS_LABEL} · ${TIER_LABELS.LEAGUE}`;
  await prisma.promotionalCardCatalog.upsert({
    where: {
      skillTier_tierType: { skillTier: 'ELITE', tierType: 'LEAGUE' },
    },
    create: {
      skillTier: 'ELITE',
      tierType: 'LEAGUE',
      label: clLabel,
      isActive: true,
    },
    update: { label: clLabel, isActive: true },
  });

  console.log('✅ Promotional cards seeded');
}

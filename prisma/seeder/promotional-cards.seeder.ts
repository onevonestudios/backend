import { PrismaClient, SkillTier, TierType } from '@prisma/client';
import { promotionalCatalogId } from '../../src/promotional-cards/promotional-cards.utils';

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

/** Default store / marketplace reference prices (USD → cents). */
const PRICE_BEGINNER_CENTS = 19 * 100;
const PRICE_INTERMEDIATE_CENTS = 49 * 100;
const PRICE_ADVANCED_CENTS = 99 * 100;
const PRICE_ELITE_CENTS = 149 * 100;
const PRICE_CHAMPIONS_LEAGUE_CENTS = 499 * 100;

const STORE_PRICE_CENTS_BY_SKILL: Record<SkillTier, number> = {
  BEGINNER: PRICE_BEGINNER_CENTS,
  INTERMEDIATE: PRICE_INTERMEDIATE_CENTS,
  ADVANCED: PRICE_ADVANCED_CENTS,
  ELITE: PRICE_ELITE_CENTS,
};

function storeSkuPriceCents(skillTier: SkillTier, tierType: TierType): number {
  if (tierType === 'LEAGUE') {
    return PRICE_CHAMPIONS_LEAGUE_CENTS;
  }
  return STORE_PRICE_CENTS_BY_SKILL[skillTier];
}

/**
 * Upserts promotional card catalog (16 combinations + Champions League) and a default store SKU per row.
 * Store SKU prices follow fixed tier list prices (Beginner $19 … Champions $499).
 */
export async function seedPromotionalCards(prisma: PrismaClient) {
  console.log('🌱 Seeding promotional card catalog & store SKUs...');

  for (const skillTier of SKILL) {
    for (const tierType of TIER) {
      const label = `${LABELS[skillTier]} · ${TIER_LABELS[tierType]}`;
      const id = promotionalCatalogId(skillTier, tierType);
      const catalog = await prisma.promotionalCardCatalog.upsert({
        where: {
          skillTier_tierType: { skillTier, tierType },
        },
        create: {
          id,
          skillTier,
          tierType,
          label,
          isActive: true,
        },
        update: { id, label, isActive: true },
      });

      const priceCents = storeSkuPriceCents(skillTier, tierType);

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
  const clId = promotionalCatalogId('ELITE', 'LEAGUE');
  await prisma.promotionalCardCatalog.upsert({
    where: {
      skillTier_tierType: { skillTier: 'ELITE', tierType: 'LEAGUE' },
    },
    create: {
      id: clId,
      skillTier: 'ELITE',
      tierType: 'LEAGUE',
      label: clLabel,
      isActive: true,
    },
    update: { id: clId, label: clLabel, isActive: true },
  });

  const clCatalog = await prisma.promotionalCardCatalog.findUniqueOrThrow({
    where: { skillTier_tierType: { skillTier: 'ELITE', tierType: 'LEAGUE' } },
  });
  const clSku = await prisma.promotionalCardStoreSku.findFirst({
    where: { catalogId: clCatalog.id, isActive: true },
  });
  if (!clSku) {
    await prisma.promotionalCardStoreSku.create({
      data: {
        catalogId: clCatalog.id,
        priceCents: PRICE_CHAMPIONS_LEAGUE_CENTS,
        currency: 'usd',
        isActive: true,
      },
    });
  }

  await seedPromotionalMarketplaceRates(prisma);

  console.log('✅ Promotional cards seeded');
}

/**
 * One row per catalog: reference from lowest active store SKU (else tier default), ±10% margin, 720h max listing window.
 * Only creates missing rows so admin edits are not overwritten on re-seed.
 */
async function seedPromotionalMarketplaceRates(prisma: PrismaClient) {
  console.log('🌱 Seeding promotional marketplace rate card (missing rows only)...');

  const catalogs = await prisma.promotionalCardCatalog.findMany({
    select: { id: true, skillTier: true, tierType: true },
  });

  for (const catalog of catalogs) {
    const existing = await prisma.promotionalCardMarketplaceRate.findUnique({
      where: { catalogId: catalog.id },
    });
    if (existing) {
      continue;
    }

    const sku = await prisma.promotionalCardStoreSku.findFirst({
      where: { catalogId: catalog.id, isActive: true },
      orderBy: { priceCents: 'asc' },
    });
    const referencePriceCents =
      sku?.priceCents ?? storeSkuPriceCents(catalog.skillTier, catalog.tierType);

    await prisma.promotionalCardMarketplaceRate.create({
      data: {
        catalogId: catalog.id,
        referencePriceCents,
        listingMarginBps: 1000,
        maxListingWindowHours: 720,
      },
    });
  }

  console.log('✅ Marketplace rate rows ensured');
}

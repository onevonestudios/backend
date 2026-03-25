import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import {
  NotificationType,
  Prisma,
  PromotionalCardInstanceStatus,
  PromotionalCardProvenance,
  PromotionalCardListingStatus,
  PromotionalCardStoreOrderStatus,
  SeasonPeriodStatus,
  SkillTier,
  TierType,
  WalletTransactionType,
} from '@prisma/client';
import { NotificationsService } from '../notifications/notifications.service';
import { WalletService } from '../payment/wallet.service';
import {
  canUserApplyPromotionalCard,
  newPromotionalCardVerificationCode,
  promotionDestinationForCard,
} from './promotional-cards.utils';

type PrismaClientLike = Prisma.TransactionClient | PrismaService;

function tierTypeFromDivisionName(divisionName: string | undefined): TierType | null {
  if (!divisionName) return null;
  const map: Record<string, TierType> = {
    Premier: 'PREMIER',
    Conference: 'CONFERENCE',
    Regional: 'REGIONAL',
    Academy: 'ACADEMY',
  };
  return map[divisionName] ?? null;
}

@Injectable()
export class PromotionalCardsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly walletService: WalletService,
  ) {}

  get minMarketplaceMarkupBps(): number {
    return Number(process.env.MARKETPLACE_MIN_MARKUP_BPS ?? 500);
  }

  get platformFeeBps(): number {
    return Number(process.env.MARKETPLACE_PLATFORM_FEE_BPS ?? 1000);
  }

  private async allocateVerificationCode(db: PrismaClientLike): Promise<string> {
    for (let i = 0; i < 24; i++) {
      const code = newPromotionalCardVerificationCode();
      const existing = await db.promotionalCardInstance.findUnique({
        where: { verificationCode: code },
        select: { id: true },
      });
      if (!existing) {
        return code;
      }
    }
    throw new Error('Could not allocate unique promotional card verification code');
  }

  /**
   * Delete earned cards from this league season that are still safe to replace (reprocess).
   * Does not remove RESERVED, LISTED, CONSUMED, or marketplace state.
   */
  async deleteRemintableEarnedCardsForLeagueSeason(leagueSeasonId: string): Promise<number> {
    const res = await this.prisma.promotionalCardInstance.deleteMany({
      where: {
        sourceLeagueSeasonId: leagueSeasonId,
        provenance: PromotionalCardProvenance.EARNED,
        status: PromotionalCardInstanceStatus.OWNED,
      },
    });
    return res.count;
  }

  private async seasonValueForSkillTier(forSeasonId: string | null, skillTier: SkillTier) {
    let valueCents = 0;
    let currency = 'USD';
    if (forSeasonId) {
      const st = await this.prisma.seasonTier.findUnique({
        where: {
          seasonId_tier: { seasonId: forSeasonId, tier: skillTier },
        },
      });
      if (st) {
        valueCents = st.entryFeeCents;
        currency = st.currency ?? 'USD';
      }
    }
    return { valueCents, currency };
  }

  /**
   * Wolf Badge for each promoted player (destination tier × division). Elite Premier top 3 excluded.
   * Idempotent: @@unique([userId, sourceLeagueSeasonId, catalogId]).
   */
  async mintPromotionDestinationCardsForSeasonEnd(params: {
    leagueSeasonId: string;
    leagueId: string;
    leagueTierType: TierType;
    leagueSkillTier: SkillTier;
    promotedUserIds: string[];
    forSeasonId: string | null;
  }): Promise<void> {
    const { leagueSeasonId, leagueId, leagueTierType, leagueSkillTier, promotedUserIds, forSeasonId } =
      params;

    const dest = promotionDestinationForCard(leagueTierType, leagueSkillTier);
    if (!dest) {
      return;
    }

    const catalog = await this.prisma.promotionalCardCatalog.findUnique({
      where: {
        skillTier_tierType: { skillTier: dest.skillTier, tierType: dest.tierType },
      },
    });
    if (!catalog) {
      return;
    }

    const { valueCents, currency } = await this.seasonValueForSkillTier(forSeasonId, dest.skillTier);

    for (const userId of promotedUserIds) {
      const existing = await this.prisma.promotionalCardInstance.findUnique({
        where: {
          userId_sourceLeagueSeasonId_catalogId: {
            userId,
            sourceLeagueSeasonId: leagueSeasonId,
            catalogId: catalog.id,
          },
        },
      });
      if (existing) continue;

      const verificationCode = await this.allocateVerificationCode(this.prisma);

      await this.prisma.promotionalCardInstance.create({
        data: {
          userId,
          catalogId: catalog.id,
          skillTier: dest.skillTier,
          tierType: dest.tierType,
          verificationCode,
          valueCents,
          currency,
          status: PromotionalCardInstanceStatus.OWNED,
          provenance: PromotionalCardProvenance.EARNED,
          sourceLeagueSeasonId: leagueSeasonId,
          sourceLeagueId: leagueId,
          seasonIdForValue: forSeasonId,
        },
      });

      await this.notifications.create({
        userId,
        type: NotificationType.PROMOTIONAL_CARD_EARNED,
        title: 'Promotion Wolf Badge earned',
        body: `You earned a Wolf Badge for promotion to ${dest.skillTier} · ${dest.tierType}.`,
        linkUrl: '/dashboard/promotional-cards',
        metadata: { skillTier: dest.skillTier, tierType: dest.tierType },
      });
    }
  }

  /**
   * Top 4 in each Elite skill-tier league get a Champions League qualifier pass.
   * Idempotent per (userId, leagueSeasonId, champions catalog).
   */
  async mintChampionsQualifierCardsForSeasonEnd(params: {
    leagueSeasonId: string;
    leagueId: string;
    leagueSkillTier: SkillTier;
    leagueTierType: TierType;
    top4UserIds: string[];
    forSeasonId: string | null;
  }): Promise<void> {
    const { leagueSeasonId, leagueId, leagueSkillTier, leagueTierType, top4UserIds, forSeasonId } =
      params;

    if (leagueSkillTier !== SkillTier.ELITE) {
      return;
    }
    if (!['ACADEMY', 'REGIONAL', 'CONFERENCE', 'PREMIER'].includes(leagueTierType)) {
      return;
    }

    const catalog = await this.prisma.promotionalCardCatalog.findUnique({
      where: {
        skillTier_tierType: { skillTier: SkillTier.ELITE, tierType: TierType.LEAGUE },
      },
    });
    if (!catalog) {
      return;
    }

    const { valueCents, currency } = await this.seasonValueForSkillTier(forSeasonId, SkillTier.ELITE);

    for (const userId of top4UserIds) {
      const existing = await this.prisma.promotionalCardInstance.findUnique({
        where: {
          userId_sourceLeagueSeasonId_catalogId: {
            userId,
            sourceLeagueSeasonId: leagueSeasonId,
            catalogId: catalog.id,
          },
        },
      });
      if (existing) continue;

      const verificationCode = await this.allocateVerificationCode(this.prisma);

      await this.prisma.promotionalCardInstance.create({
        data: {
          userId,
          catalogId: catalog.id,
          skillTier: SkillTier.ELITE,
          tierType: TierType.LEAGUE,
          verificationCode,
          valueCents,
          currency,
          status: PromotionalCardInstanceStatus.OWNED,
          provenance: PromotionalCardProvenance.EARNED,
          sourceLeagueSeasonId: leagueSeasonId,
          sourceLeagueId: leagueId,
          seasonIdForValue: forSeasonId,
        },
      });

      await this.notifications.create({
        userId,
        type: NotificationType.PROMOTIONAL_CARD_EARNED,
        title: 'Champions League pass earned',
        body: 'You qualified for the season Champions League — your pass is in your vault.',
        linkUrl: '/dashboard/promotional-cards',
        metadata: { skillTier: 'ELITE', tierType: 'LEAGUE', passKind: 'CHAMPIONS_LEAGUE' },
      });
    }
  }

  /**
   * Public verification by code (embedded in QR). No PII.
   */
  async verifyCardByCode(rawCode: string) {
    const code = rawCode.trim().toUpperCase();
    if (!/^[A-Z0-9]{10}$/.test(code)) {
      return { valid: false as const };
    }
    const card = await this.prisma.promotionalCardInstance.findUnique({
      where: { verificationCode: code },
      select: {
        skillTier: true,
        tierType: true,
        status: true,
        provenance: true,
      },
    });
    if (!card) {
      return { valid: false as const };
    }
    return {
      valid: true as const,
      skillTier: card.skillTier,
      tierType: card.tierType,
      status: card.status,
      provenance: card.provenance,
    };
  }

  async getCatalog() {
    return this.prisma.promotionalCardCatalog.findMany({
      where: { isActive: true },
      orderBy: [{ skillTier: 'desc' }, { tierType: 'desc' }],
      include: {
        storeSkus: { where: { isActive: true }, take: 1 },
      },
    });
  }

  async getMyCards(userId: string) {
    return this.prisma.promotionalCardInstance.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      include: {
        catalog: true,
        marketplaceListing: true,
        consumedByRegistration: {
          include: { league: { select: { id: true, name: true } } },
        },
      },
    });
  }

  /** Validate card matches league (skill + division tier) and user may apply it. */
  assertCardUsableForLeague(
    card: {
      skillTier: SkillTier;
      tierType: TierType;
      status: PromotionalCardInstanceStatus;
      userId: string;
    },
    league: {
      seasonTier: { tier: SkillTier } | null;
      tiers: SkillTier[];
      tierType: TierType | null;
      division?: { name: string | null };
    },
    userSkillTier: SkillTier,
  ): void {
    if (
      card.status !== PromotionalCardInstanceStatus.OWNED &&
      card.status !== PromotionalCardInstanceStatus.RESERVED
    ) {
      throw new BadRequestException('This promotional card cannot be used');
    }
    const leagueSkill = league.seasonTier?.tier ?? league.tiers[0];
    const leagueDiv =
      league.tierType ?? tierTypeFromDivisionName(league.division?.name ?? undefined);
    if (!leagueSkill || !leagueDiv) {
      throw new BadRequestException('League is missing tier information for promotional cards');
    }
    if (card.skillTier !== leagueSkill || card.tierType !== leagueDiv) {
      throw new BadRequestException(
        'This promotional card does not match this league’s skill tier and division',
      );
    }
    if (!canUserApplyPromotionalCard(userSkillTier, card.skillTier, card.tierType)) {
      throw new BadRequestException(
        'Your skill tier is too low to use this promotional card. Rank up first.',
      );
    }
  }

  /** Model B — eligibility only: full entry fee; card does not reduce amount owed. */
  computeNetEntryFee(entryFeeCents: number, _cardValueCents: number | null): number {
    return entryFeeCents;
  }

  async reserveCardForRegistration(
    tx: Prisma.TransactionClient,
    userId: string,
    cardId: string,
    registrationId: string,
  ) {
    const card = await tx.promotionalCardInstance.findFirst({
      where: {
        id: cardId,
        userId,
        status: PromotionalCardInstanceStatus.OWNED,
      },
    });
    if (!card) {
      throw new BadRequestException('Promotional card not found or not available');
    }
    await tx.promotionalCardInstance.update({
      where: { id: cardId },
      data: { status: PromotionalCardInstanceStatus.RESERVED },
    });
    await tx.leagueRegistration.update({
      where: { id: registrationId },
      data: { promotionalCardInstanceId: cardId },
    });
  }

  async releaseCardFromRegistration(registrationId: string) {
    const reg = await this.prisma.leagueRegistration.findUnique({
      where: { id: registrationId },
      select: { promotionalCardInstanceId: true },
    });
    if (!reg?.promotionalCardInstanceId) return;
    await this.prisma.$transaction(async (tx) => {
      await tx.promotionalCardInstance.updateMany({
        where: {
          id: reg.promotionalCardInstanceId!,
          status: PromotionalCardInstanceStatus.RESERVED,
        },
        data: { status: PromotionalCardInstanceStatus.OWNED },
      });
      await tx.leagueRegistration.update({
        where: { id: registrationId },
        data: { promotionalCardInstanceId: null },
      });
    });
  }

  async consumeCardAfterSuccessfulPayment(registrationId: string) {
    const reg = await this.prisma.leagueRegistration.findUnique({
      where: { id: registrationId },
      select: { promotionalCardInstanceId: true },
    });
    if (!reg?.promotionalCardInstanceId) return;

    await this.prisma.promotionalCardInstance.update({
      where: { id: reg.promotionalCardInstanceId },
      data: { status: PromotionalCardInstanceStatus.CONSUMED },
    });
  }

  /**
   * Store: create order + Stripe PI metadata.
   */
  async createStoreOrder(userId: string, skuId: string) {
    const sku = await this.prisma.promotionalCardStoreSku.findFirst({
      where: { id: skuId, isActive: true },
      include: { catalog: true },
    });
    if (!sku) {
      throw new NotFoundException('SKU not found');
    }

    const order = await this.prisma.promotionalCardStoreOrder.create({
      data: {
        userId,
        skuId: sku.id,
        amountCents: sku.priceCents,
        currency: sku.currency ?? 'usd',
        status: PromotionalCardStoreOrderStatus.PENDING,
      },
    });

    return { order, sku };
  }

  async fulfillStoreOrderFromPaymentIntent(stripePaymentIntentId: string) {
    const order = await this.prisma.promotionalCardStoreOrder.findUnique({
      where: { stripePaymentIntentId },
      include: { sku: { include: { catalog: true } } },
    });
    if (!order || order.status === PromotionalCardStoreOrderStatus.SUCCEEDED) {
      return;
    }

    const cat = order.sku.catalog;
    const activeSeason = await this.prisma.season.findFirst({
      where: { status: SeasonPeriodStatus.ACTIVE },
      orderBy: [{ startDate: 'desc' }],
    });
    let valueCents = order.amountCents;
    let currency = 'USD';
    if (activeSeason) {
      const st = await this.prisma.seasonTier.findUnique({
        where: {
          seasonId_tier: { seasonId: activeSeason.id, tier: cat.skillTier },
        },
      });
      if (st) {
        valueCents = st.entryFeeCents;
        currency = st.currency ?? 'USD';
      }
    }

    await this.prisma.$transaction(async (tx) => {
      const verificationCode = await this.allocateVerificationCode(tx);
      await tx.promotionalCardStoreOrder.update({
        where: { id: order.id },
        data: { status: PromotionalCardStoreOrderStatus.SUCCEEDED },
      });
      await tx.promotionalCardInstance.create({
        data: {
          userId: order.userId,
          catalogId: cat.id,
          skillTier: cat.skillTier,
          tierType: cat.tierType,
          verificationCode,
          valueCents,
          currency,
          status: PromotionalCardInstanceStatus.OWNED,
          provenance: PromotionalCardProvenance.PURCHASED_STORE,
        },
      });
    });

    await this.notifications.create({
      userId: order.userId,
      type: NotificationType.PROMOTIONAL_CARD_EARNED,
      title: 'Promotional card purchased',
      body: `A ${cat.skillTier} · ${cat.tierType} promotional card was added to your inventory.`,
      linkUrl: '/dashboard/promotional-cards',
    });
  }

  /**
   * Marketplace: list card at price >= value * (1 + minMarkupBps/10000).
   */
  async createListing(userId: string, cardInstanceId: string, priceCents: number) {
    const card = await this.prisma.promotionalCardInstance.findFirst({
      where: {
        id: cardInstanceId,
        userId,
        status: PromotionalCardInstanceStatus.OWNED,
      },
    });
    if (!card) {
      throw new NotFoundException('Card not found or not available to list');
    }

    const minPrice = Math.ceil(
      (card.valueCents * (10000 + this.minMarketplaceMarkupBps)) / 10000,
    );
    if (priceCents < minPrice) {
      throw new BadRequestException(
        `Minimum list price is ${minPrice} cents (${this.minMarketplaceMarkupBps / 100}% above face value)`,
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.promotionalCardInstance.update({
        where: { id: cardInstanceId },
        data: { status: PromotionalCardInstanceStatus.LISTED },
      });
      await tx.promotionalCardMarketplaceListing.create({
        data: {
          cardInstanceId,
          sellerId: userId,
          priceCents,
          status: PromotionalCardListingStatus.ACTIVE,
        },
      });
    });

    return this.prisma.promotionalCardMarketplaceListing.findUnique({
      where: { cardInstanceId },
      include: { cardInstance: { include: { catalog: true } }, seller: { select: { id: true, profile: true } } },
    });
  }

  async cancelListing(userId: string, listingId: string) {
    const listing = await this.prisma.promotionalCardMarketplaceListing.findFirst({
      where: { id: listingId, sellerId: userId, status: PromotionalCardListingStatus.ACTIVE },
      include: { cardInstance: true },
    });
    if (!listing) {
      throw new NotFoundException('Listing not found');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.promotionalCardMarketplaceListing.update({
        where: { id: listingId },
        data: { status: PromotionalCardListingStatus.CANCELLED, cancelledAt: new Date() },
      });
      await tx.promotionalCardInstance.update({
        where: { id: listing.cardInstanceId },
        data: { status: PromotionalCardInstanceStatus.OWNED },
      });
    });
  }

  async listActiveMarketplace() {
    return this.prisma.promotionalCardMarketplaceListing.findMany({
      where: { status: PromotionalCardListingStatus.ACTIVE },
      orderBy: { createdAt: 'desc' },
      include: {
        cardInstance: { include: { catalog: true } },
        seller: { select: { id: true, profile: { select: { displayName: true, avatarUrl: true } } } },
      },
    });
  }

  async fulfillMarketplacePurchase(stripePaymentIntentId: string) {
    const listing = await this.prisma.promotionalCardMarketplaceListing.findUnique({
      where: { stripePaymentIntentId },
      include: { cardInstance: true },
    });
    if (!listing) {
      return;
    }
    if (listing.status === PromotionalCardListingStatus.SOLD) {
      return;
    }
    if (listing.status !== PromotionalCardListingStatus.ACTIVE) {
      return;
    }

    const buyerId = listing.buyerId;
    if (!buyerId) return;

    const fee = listing.platformFeeCents ?? 0;
    const sellerProceeds = Math.max(0, listing.priceCents - fee);

    await this.prisma.$transaction(async (tx) => {
      await tx.promotionalCardMarketplaceListing.update({
        where: { id: listing.id },
        data: {
          status: PromotionalCardListingStatus.SOLD,
          soldAt: new Date(),
        },
      });
      await tx.promotionalCardInstance.update({
        where: { id: listing.cardInstanceId },
        data: {
          userId: buyerId,
          status: PromotionalCardInstanceStatus.OWNED,
          provenance: PromotionalCardProvenance.PURCHASED_MARKETPLACE,
        },
      });
    });

    if (sellerProceeds > 0) {
      await this.walletService.addFunds(
        listing.sellerId,
        sellerProceeds,
        WalletTransactionType.MARKETPLACE_SELL_CREDIT,
        'PromotionalCardMarketplaceListing',
        listing.id,
      );
    }

    await this.notifications.create({
      userId: buyerId,
      type: NotificationType.PROMOTIONAL_CARD_EARNED,
      title: 'Promotional card purchased',
      body: 'A marketplace card was added to your inventory.',
      linkUrl: '/dashboard/promotional-cards',
    });
  }

}

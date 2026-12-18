import { BadRequestException, Injectable, ConflictException, Logger, NotFoundException } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '../database/prisma.service';
import {
  NotificationType,
  OtpType,
  Prisma,
  PromotionalCardInstanceStatus,
  PromotionalCardOwnershipEventType,
  PromotionalCardProvenance,
  PromotionalCardListingStatus,
  PromotionalCardStoreOrderStatus,
  SeasonPeriodStatus,
  SkillTier,
  TierType,
  WalletTransactionType,
} from '@prisma/client';
import type Stripe from 'stripe';
import { NotificationsService } from '../notifications/notifications.service';
import { WalletService } from '../payment/wallet.service';
import { CoinService } from '../coins/coin.service';
import { MarketplaceListingOtpEvent, MarketplaceBuyOtpEvent } from '../common/events';
import { CronSchedule } from '../common/constants/cron-schedule';
import { hashOtp, verifyOtp } from '../common/utils/otp.util';
import {
  canUserApplyPromotionalCard,
  newPromotionalCardVerificationCode,
  promotionDestinationForCard,
  promotionalCatalogId,
  resolveLeagueTierType,
} from './promotional-cards.utils';
import { AnalyticsService } from '../analytics/analytics.service';

type PrismaClientLike = Prisma.TransactionClient | PrismaService;

const CATALOG_SKILL_LABELS: Partial<Record<SkillTier, string>> = {
  BEGINNER: 'Beginner',
  INTERMEDIATE: 'Intermediate',
  ADVANCED: 'Advanced',
  ELITE: 'Elite',
};

const CATALOG_TIER_LABELS: Record<TierType, string> = {
  ACADEMY: 'Academy',
  REGIONAL: 'Regional',
  CONFERENCE: 'Conference',
  PREMIER: 'Premier',
  LEAGUE: 'Champions League',
};

function defaultCatalogLabel(skillTier: SkillTier, tierType: TierType): string {
  return `${CATALOG_SKILL_LABELS[skillTier] ?? skillTier} · ${CATALOG_TIER_LABELS[tierType] ?? tierType}`;
}

@Injectable()
export class PromotionalCardsService {
  private readonly logger = new Logger(PromotionalCardsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly walletService: WalletService,
    private readonly coins: CoinService,
    private readonly eventEmitter: EventEmitter2,
    private readonly analytics: AnalyticsService,
  ) {}

  /** Upsert catalog row so season-end mint never no-ops when seed was skipped. */
  private async ensurePromotionalCardCatalog(
    skillTier: SkillTier,
    tierType: TierType,
    labelOverride?: string,
  ) {
    const label = labelOverride ?? defaultCatalogLabel(skillTier, tierType);
    const id = promotionalCatalogId(skillTier, tierType);
    const row = await this.prisma.promotionalCardCatalog.upsert({
      where: { skillTier_tierType: { skillTier, tierType } },
      create: { id, skillTier, tierType, label, isActive: true },
      update: { id, label, isActive: true },
    });
    return row;
  }

  /** Catalog row for Champions qualifier pass (`ELITE` skill tier + `LEAGUE` division key in DB). */
  private async resolveChampionsQualifierCatalog() {
    const existing = await this.prisma.promotionalCardCatalog.findUnique({
      where: { skillTier_tierType: { skillTier: SkillTier.ELITE, tierType: TierType.LEAGUE } },
    });
    if (existing) return existing;
    return this.ensurePromotionalCardCatalog(
      SkillTier.ELITE,
      TierType.LEAGUE,
      `Champions League · ${CATALOG_TIER_LABELS.LEAGUE}`,
    );
  }

  get platformFeeBps(): number {
    return Number(process.env.MARKETPLACE_PLATFORM_FEE_BPS ?? 1000);
  }

  private async appendOwnershipEvent(
    tx: Prisma.TransactionClient,
    params: {
      instanceId: string;
      type: PromotionalCardOwnershipEventType;
      fromUserId?: string | null;
      toUserId?: string | null;
      stripePaymentIntentId?: string | null;
      storeOrderId?: string | null;
      marketplaceListingId?: string | null;
      leagueRegistrationId?: string | null;
    },
  ): Promise<void> {
    await tx.promotionalCardOwnershipEvent.create({
      data: {
        instanceId: params.instanceId,
        type: params.type,
        fromUserId: params.fromUserId ?? undefined,
        toUserId: params.toUserId ?? undefined,
        stripePaymentIntentId: params.stripePaymentIntentId ?? undefined,
        storeOrderId: params.storeOrderId ?? undefined,
        marketplaceListingId: params.marketplaceListingId ?? undefined,
        leagueRegistrationId: params.leagueRegistrationId ?? undefined,
      },
    });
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
    let valueCoins = 0;
    let currency = 'USD';
    if (forSeasonId) {
      const st = await this.prisma.seasonTier.findUnique({
        where: {
          seasonId_tier: { seasonId: forSeasonId, tier: skillTier },
        },
      });
      if (st) {
        valueCoins = st.entryFeeCoins;
        currency = st.currency ?? 'USD';
      }
    }
    return { valueCoins, currency };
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

    const catalog = await this.ensurePromotionalCardCatalog(dest.skillTier, dest.tierType);
    this.logger.log(
      `Promotion Wolf Badge catalog ${dest.skillTier}·${dest.tierType} (${catalog.id}) for leagueSeason ${leagueSeasonId}`,
    );

    const { valueCoins, currency } = await this.seasonValueForSkillTier(forSeasonId, dest.skillTier);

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

      await this.prisma.$transaction(async (tx) => {
        const verificationCode = await this.allocateVerificationCode(tx);
        const created = await tx.promotionalCardInstance.create({
          data: {
            userId,
            catalogId: catalog.id,
            skillTier: dest.skillTier,
            tierType: dest.tierType,
            verificationCode,
            valueCoins,
            currency,
            status: PromotionalCardInstanceStatus.OWNED,
            provenance: PromotionalCardProvenance.EARNED,
            sourceLeagueSeasonId: leagueSeasonId,
            sourceLeagueId: leagueId,
            seasonIdForValue: forSeasonId,
          },
          select: { id: true },
        });
        await this.appendOwnershipEvent(tx, {
          instanceId: created.id,
          type: PromotionalCardOwnershipEventType.MINT,
          toUserId: userId,
        });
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

    const catalog = await this.resolveChampionsQualifierCatalog();
    this.logger.log(
      `Champions qualifier catalog ${catalog.skillTier}·${catalog.tierType} (${catalog.id}) for leagueSeason ${leagueSeasonId}`,
    );

    const { valueCoins, currency } = await this.seasonValueForSkillTier(forSeasonId, SkillTier.ELITE);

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

      await this.prisma.$transaction(async (tx) => {
        const verificationCode = await this.allocateVerificationCode(tx);
        const created = await tx.promotionalCardInstance.create({
          data: {
            userId,
            catalogId: catalog.id,
            skillTier: catalog.skillTier,
            tierType: catalog.tierType,
            verificationCode,
            valueCoins,
            currency,
            status: PromotionalCardInstanceStatus.OWNED,
            provenance: PromotionalCardProvenance.EARNED,
            sourceLeagueSeasonId: leagueSeasonId,
            sourceLeagueId: leagueId,
            seasonIdForValue: forSeasonId,
          },
          select: { id: true },
        });
        await this.appendOwnershipEvent(tx, {
          instanceId: created.id,
          type: PromotionalCardOwnershipEventType.MINT,
          toUserId: userId,
        });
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

  private async getAdminCatalogEntry(id: string) {
    const entry = await this.prisma.promotionalCardCatalog.findUnique({
      where: { id },
      include: {
        storeSkus: {
          orderBy: [{ isActive: 'desc' }, { createdAt: 'desc' }],
        },
        _count: {
          select: { instances: true },
        },
      },
    });
    if (!entry) {
      throw new NotFoundException('Promotional card catalog entry not found');
    }

    const { storeSkus, _count, ...catalog } = entry;
    return {
      ...catalog,
      storeSku: storeSkus.find((storeSku) => storeSku.isActive) ?? storeSkus[0] ?? null,
      instanceCount: _count.instances,
    };
  }

  async getAdminCatalog() {
    const entries = await this.prisma.promotionalCardCatalog.findMany({
      orderBy: [{ skillTier: 'desc' }, { tierType: 'desc' }],
      include: {
        storeSkus: {
          orderBy: [{ isActive: 'desc' }, { createdAt: 'desc' }],
        },
        _count: {
          select: { instances: true },
        },
      },
    });

    return entries.map(({ storeSkus, _count, ...catalog }) => ({
      ...catalog,
      storeSku: storeSkus.find((storeSku) => storeSku.isActive) ?? storeSkus[0] ?? null,
      instanceCount: _count.instances,
    }));
  }

  async createAdminCatalogEntry(dto: {
    skillTier: SkillTier;
    tierType: TierType;
    label?: string | null;
    isActive?: boolean;
    priceCoins: number;
    currency?: string;
    skuActive?: boolean;
  }) {
    const existing = await this.prisma.promotionalCardCatalog.findUnique({
      where: {
        skillTier_tierType: {
          skillTier: dto.skillTier,
          tierType: dto.tierType,
        },
      },
    });
    if (existing) {
      throw new ConflictException('A promotional card catalog entry already exists for this tier and division');
    }

    const currency = (dto.currency ?? 'usd').trim().toLowerCase();
    const label = dto.label?.trim() || defaultCatalogLabel(dto.skillTier, dto.tierType);
    const id = promotionalCatalogId(dto.skillTier, dto.tierType);

    await this.prisma.$transaction(async (tx) => {
      const catalog = await tx.promotionalCardCatalog.create({
        data: {
          id,
          skillTier: dto.skillTier,
          tierType: dto.tierType,
          label,
          isActive: dto.isActive ?? true,
        },
      });

      await tx.promotionalCardStoreSku.create({
        data: {
          catalogId: catalog.id,
          priceCoins: dto.priceCoins,
          currency,
          isActive: dto.skuActive ?? true,
        },
      });
    });

    const created = await this.prisma.promotionalCardCatalog.findUnique({
      where: {
        skillTier_tierType: {
          skillTier: dto.skillTier,
          tierType: dto.tierType,
        },
      },
      select: { id: true },
    });
    if (!created) {
      throw new NotFoundException('Promotional card catalog entry not found after creation');
    }

    return this.getAdminCatalogEntry(created.id);
  }

  async updateAdminCatalogEntry(
    id: string,
    dto: {
      label?: string | null;
      isActive?: boolean;
      priceCoins?: number;
      currency?: string;
      skuActive?: boolean;
    },
  ) {
    const existing = await this.prisma.promotionalCardCatalog.findUnique({
      where: { id },
      include: {
        storeSkus: {
          orderBy: [{ isActive: 'desc' }, { createdAt: 'desc' }],
        },
      },
    });
    if (!existing) {
      throw new NotFoundException('Promotional card catalog entry not found');
    }

    const shouldUpdateSku =
      dto.priceCoins !== undefined || dto.currency !== undefined || dto.skuActive !== undefined;

    await this.prisma.$transaction(async (tx) => {
      await tx.promotionalCardCatalog.update({
        where: { id },
        data: {
          ...(dto.label !== undefined && { label: dto.label?.trim() || null }),
          ...(dto.isActive !== undefined && { isActive: dto.isActive }),
        },
      });

      if (!shouldUpdateSku) {
        return;
      }

      const primarySku = existing.storeSkus.find((storeSku) => storeSku.isActive) ?? existing.storeSkus[0];
      if (primarySku) {
        await tx.promotionalCardStoreSku.update({
          where: { id: primarySku.id },
          data: {
            ...(dto.priceCoins !== undefined && { priceCoins: dto.priceCoins }),
            ...(dto.currency !== undefined && { currency: dto.currency.trim().toLowerCase() }),
            ...(dto.skuActive !== undefined && { isActive: dto.skuActive }),
          },
        });
        return;
      }

      await tx.promotionalCardStoreSku.create({
        data: {
          catalogId: id,
          priceCoins: dto.priceCoins ?? 0,
          currency: dto.currency?.trim().toLowerCase() ?? 'usd',
          isActive: dto.skuActive ?? true,
        },
      });
    });

    return this.getAdminCatalogEntry(id);
  }

  async deleteAdminCatalogEntry(id: string) {
    const catalog = await this.prisma.promotionalCardCatalog.findUnique({
      where: { id },
      include: {
        _count: {
          select: { instances: true },
        },
      },
    });
    if (!catalog) {
      throw new NotFoundException('Promotional card catalog entry not found');
    }

    const storeOrderCount = await this.prisma.promotionalCardStoreOrder.count({
      where: {
        sku: {
          catalogId: id,
        },
      },
    });

    if (catalog._count.instances > 0 || storeOrderCount > 0) {
      throw new BadRequestException(
        'This promotional card catalog entry already has issued cards or store orders. Deactivate it instead.',
      );
    }

    await this.prisma.promotionalCardCatalog.delete({ where: { id } });
    return { ok: true };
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

  private async getAdminCardInstance(id: string) {
    const card = await this.prisma.promotionalCardInstance.findUnique({
      where: { id },
      include: {
        catalog: { select: { label: true } },
        user: { select: { id: true, email: true, profile: { select: { displayName: true } } } },
        marketplaceListing: {
          select: { id: true, priceCoins: true, currency: true, status: true, createdAt: true },
        },
        consumedByRegistration: {
          select: {
            id: true,
            status: true,
            league: { select: { id: true, name: true } },
          },
        },
        sourceLeagueSeason: {
          select: {
            id: true,
            league: { select: { id: true, name: true } },
          },
        },
      },
    });
    if (!card) {
      throw new NotFoundException('Promotional card instance not found');
    }
    return card;
  }

  async getAdminCardInstances() {
    return this.prisma.promotionalCardInstance.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        catalog: { select: { label: true } },
        user: { select: { id: true, email: true, profile: { select: { displayName: true } } } },
        marketplaceListing: {
          select: { id: true, priceCoins: true, currency: true, status: true, createdAt: true },
        },
        consumedByRegistration: {
          select: {
            id: true,
            status: true,
            league: { select: { id: true, name: true } },
          },
        },
        sourceLeagueSeason: {
          select: {
            id: true,
            league: { select: { id: true, name: true } },
          },
        },
      },
    });
  }

  async voidAdminCardInstance(id: string) {
    const card = await this.getAdminCardInstance(id);

    if (card.status === PromotionalCardInstanceStatus.VOIDED) {
      return card;
    }

    if (card.status === PromotionalCardInstanceStatus.CONSUMED) {
      throw new BadRequestException('Consumed cards cannot be voided');
    }

    if (card.status === PromotionalCardInstanceStatus.RESERVED) {
      throw new BadRequestException(
        'Reserved cards are attached to a registration. Release the registration first before voiding the card.',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      if (card.marketplaceListing?.status === PromotionalCardListingStatus.ACTIVE) {
        await tx.promotionalCardMarketplaceListing.update({
          where: { id: card.marketplaceListing.id },
          data: {
            status: PromotionalCardListingStatus.CANCELLED,
            cancelledAt: new Date(),
          },
        });
      }

      await tx.promotionalCardInstance.update({
        where: { id },
        data: { status: PromotionalCardInstanceStatus.VOIDED },
      });
    });

    return this.getAdminCardInstance(id);
  }

  private async getAdminMarketplaceListing(id: string) {
    const listing = await this.prisma.promotionalCardMarketplaceListing.findUnique({
      where: { id },
      include: {
        cardInstance: {
          include: {
            catalog: { select: { label: true } },
            user: { select: { id: true, email: true, profile: { select: { displayName: true } } } },
          },
        },
        seller: { select: { id: true, email: true, profile: { select: { displayName: true } } } },
        buyer: { select: { id: true, email: true, profile: { select: { displayName: true } } } },
      },
    });
    if (!listing) {
      throw new NotFoundException('Marketplace listing not found');
    }
    return listing;
  }

  async getAdminMarketplaceListings() {
    return this.prisma.promotionalCardMarketplaceListing.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        cardInstance: {
          include: {
            catalog: { select: { label: true } },
            user: { select: { id: true, email: true, profile: { select: { displayName: true } } } },
          },
        },
        seller: { select: { id: true, email: true, profile: { select: { displayName: true } } } },
        buyer: { select: { id: true, email: true, profile: { select: { displayName: true } } } },
      },
    });
  }

  async cancelAdminMarketplaceListing(id: string) {
    const listing = await this.getAdminMarketplaceListing(id);

    if (listing.status !== PromotionalCardListingStatus.ACTIVE) {
      throw new BadRequestException('Only active marketplace listings can be cancelled');
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.promotionalCardMarketplaceListing.update({
        where: { id },
        data: {
          status: PromotionalCardListingStatus.CANCELLED,
          cancelledAt: new Date(),
        },
      });

      await tx.promotionalCardInstance.updateMany({
        where: {
          id: listing.cardInstanceId,
          status: PromotionalCardInstanceStatus.LISTED,
        },
        data: { status: PromotionalCardInstanceStatus.OWNED },
      });
    });

    return this.getAdminMarketplaceListing(id);
  }

  async getAdminStoreOrders() {
    return this.prisma.promotionalCardStoreOrder.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        user: { select: { id: true, email: true, profile: { select: { displayName: true } } } },
        sku: {
          select: {
            id: true,
            priceCoins: true,
            currency: true,
            isActive: true,
            catalog: {
              select: {
                id: true,
                skillTier: true,
                tierType: true,
                label: true,
              },
            },
          },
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
      name: string;
      seasonTier: { tier: SkillTier } | null;
      tiers: SkillTier[];
      tierType: TierType | null;
      division?: { name: string | null; order: number };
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
    const leagueDiv = resolveLeagueTierType(
      league.tierType,
      league.division?.name,
      league.name,
      league.division?.order,
    );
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
  computeNetEntryFee(entryFeeCoins: number, _cardValueCents: number | null): number {
    return entryFeeCoins;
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
    await this.appendOwnershipEvent(tx, {
      instanceId: cardId,
      type: PromotionalCardOwnershipEventType.RESERVE,
      fromUserId: userId,
      toUserId: userId,
      leagueRegistrationId: registrationId,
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
    const cardId = reg.promotionalCardInstanceId;
    const cardRow = await this.prisma.promotionalCardInstance.findUnique({
      where: { id: cardId },
      select: { userId: true },
    });
    if (!cardRow) return;

    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.promotionalCardInstance.updateMany({
        where: {
          id: cardId,
          status: PromotionalCardInstanceStatus.RESERVED,
        },
        data: { status: PromotionalCardInstanceStatus.OWNED },
      });
      if (updated.count === 1) {
        await this.appendOwnershipEvent(tx, {
          instanceId: cardId,
          type: PromotionalCardOwnershipEventType.RELEASE_RESERVE,
          fromUserId: cardRow.userId,
          toUserId: cardRow.userId,
          leagueRegistrationId: registrationId,
        });
      }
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
    const cardId = reg.promotionalCardInstanceId;

    await this.prisma.$transaction(async (tx) => {
      const card = await tx.promotionalCardInstance.findUnique({
        where: { id: cardId },
        select: { userId: true, status: true },
      });
      if (!card || card.status !== PromotionalCardInstanceStatus.RESERVED) {
        return;
      }
      await tx.promotionalCardInstance.update({
        where: { id: cardId },
        data: { status: PromotionalCardInstanceStatus.CONSUMED },
      });
      await this.appendOwnershipEvent(tx, {
        instanceId: cardId,
        type: PromotionalCardOwnershipEventType.CONSUME,
        fromUserId: card.userId,
        toUserId: null,
        leagueRegistrationId: registrationId,
      });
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
        amountCoins: sku.priceCoins,
        currency: sku.currency ?? 'COIN',
        status: PromotionalCardStoreOrderStatus.PENDING,
      },
    });

    return { order, sku };
  }

  /**
   * Mint from store after Stripe success. Verifies PaymentIntent metadata and amount; idempotent on order status.
   */
  async fulfillStoreOrderFromPaymentIntent(paymentIntent: Stripe.PaymentIntent) {
    const stripePaymentIntentId = paymentIntent.id;
    const order = await this.prisma.promotionalCardStoreOrder.findUnique({
      where: { stripePaymentIntentId },
      include: { sku: { include: { catalog: true } } },
    });
    if (!order || order.status === PromotionalCardStoreOrderStatus.SUCCEEDED) {
      return;
    }

    const purpose = paymentIntent.metadata?.purpose;
    if (purpose !== 'promotional_card_store') {
      this.logger.warn(
        `Store fulfill skipped: PI ${stripePaymentIntentId} purpose mismatch (got ${purpose})`,
      );
      return;
    }
    if (paymentIntent.metadata?.orderId !== order.id || paymentIntent.metadata?.userId !== order.userId) {
      this.logger.error(
        `Store fulfill aborted: PI ${stripePaymentIntentId} metadata does not match order ${order.id}`,
      );
      return;
    }
    const amountReceived = paymentIntent.amount_received ?? paymentIntent.amount;
    if (amountReceived !== order.amountCoins) {
      this.logger.error(
        `Store fulfill aborted: PI ${stripePaymentIntentId} amount ${amountReceived} !== order ${order.amountCoins}`,
      );
      return;
    }

    const cat = order.sku.catalog;
    const activeSeason = await this.prisma.season.findFirst({
      where: { status: SeasonPeriodStatus.ACTIVE },
      orderBy: [{ startDate: 'desc' }],
    });
    let valueCoins = order.amountCoins;
    let currency = 'USD';
    if (activeSeason) {
      const st = await this.prisma.seasonTier.findUnique({
        where: {
          seasonId_tier: { seasonId: activeSeason.id, tier: cat.skillTier },
        },
      });
      if (st) {
        valueCoins = st.entryFeeCoins;
        currency = st.currency ?? 'USD';
      }
    }

    const didMint = await this.prisma.$transaction(async (tx) => {
      const orderUp = await tx.promotionalCardStoreOrder.updateMany({
        where: { id: order.id, status: PromotionalCardStoreOrderStatus.PENDING },
        data: { status: PromotionalCardStoreOrderStatus.SUCCEEDED },
      });
      if (orderUp.count === 0) {
        return false;
      }

      const verificationCode = await this.allocateVerificationCode(tx);
      const created = await tx.promotionalCardInstance.create({
        data: {
          userId: order.userId,
          catalogId: cat.id,
          skillTier: cat.skillTier,
          tierType: cat.tierType,
          verificationCode,
          valueCoins,
          currency,
          status: PromotionalCardInstanceStatus.OWNED,
          provenance: PromotionalCardProvenance.PURCHASED_STORE,
        },
        select: { id: true },
      });
      await this.appendOwnershipEvent(tx, {
        instanceId: created.id,
        type: PromotionalCardOwnershipEventType.MINT,
        toUserId: order.userId,
        stripePaymentIntentId,
        storeOrderId: order.id,
      });
      return true;
    });

    if (didMint) {
      await this.notifications.create({
        userId: order.userId,
        type: NotificationType.PROMOTIONAL_CARD_EARNED,
        title: 'Promotional card purchased',
        body: `A ${cat.skillTier} · ${cat.tierType} promotional card was added to your inventory.`,
        linkUrl: '/dashboard/promotional-cards',
      });

      this.analytics.capture(order.userId, 'Store Order Completed', {
        orderId: order.id,
        catalogId: cat.id,
        amountCoins: order.amountCoins,
        stripePaymentIntentId,
      });
    }
  }

  /** Convert USD dollars to integer cents (half-up). */
  dollarsToCents(priceDollars: number): number {
    if (!Number.isFinite(priceDollars) || priceDollars <= 0) {
      throw new BadRequestException('priceDollars must be a positive number');
    }
    return Math.round(priceDollars * 100);
  }

  private priceBoundsFromRate(referencePriceCoins: number, marginBps: number) {
    const m = Math.min(10_000, Math.max(0, marginBps));
    const minCents = Math.max(1, Math.ceil((referencePriceCoins * (10_000 - m)) / 10_000));
    const maxCents = Math.max(minCents, Math.floor((referencePriceCoins * (10_000 + m)) / 10_000));
    return { minCents, maxCents };
  }

  async getMarketplaceRateForCatalogId(catalogId: string) {
    let rate = await this.prisma.promotionalCardMarketplaceRate.findUnique({
      where: { catalogId },
    });
    if (!rate) {
      const sku = await this.prisma.promotionalCardStoreSku.findFirst({
        where: { catalogId, isActive: true },
        orderBy: { priceCoins: 'asc' },
      });
      const ref = sku?.priceCoins ?? 5000;
      rate = await this.prisma.promotionalCardMarketplaceRate.create({
        data: {
          catalogId,
          referencePriceCoins: ref,
          listingMarginBps: 1000,
          maxListingWindowHours: 720,
        },
      });
    }
    return rate;
  }

  private async assertListingPriceAgainstRate(
    card: { catalogId: string },
    priceCoins: number,
  ): Promise<void> {
    const rate = await this.getMarketplaceRateForCatalogId(card.catalogId);
    const { minCents, maxCents } = this.priceBoundsFromRate(rate.referencePriceCoins, rate.listingMarginBps);
    if (priceCoins < minCents || priceCoins > maxCents) {
      throw new BadRequestException(
        `List price must be between ${minCents} and ${maxCents} coins for this pass type (±${rate.listingMarginBps / 100}% of the standard rate)`,
      );
    }
  }

  private assertListingWindowHours(
    rate: { maxListingWindowHours: number | null },
    listingWindowHours: number | null | undefined,
  ): void {
    if (listingWindowHours == null) {
      return;
    }
    if (!Number.isInteger(listingWindowHours) || listingWindowHours < 1) {
      throw new BadRequestException('listingWindowHours must be a positive integer');
    }
    if (rate.maxListingWindowHours != null && listingWindowHours > rate.maxListingWindowHours) {
      throw new BadRequestException(
        `Listing window cannot exceed ${rate.maxListingWindowHours} hours for this pass type`,
      );
    }
  }

  /**
   * Quote allowed list price range and listing window cap for an owned card (seller).
   */
  async getListingQuoteForCard(userId: string, cardInstanceId: string) {
    const card = await this.loadOwnedCardForListing(userId, cardInstanceId);
    const rate = await this.getMarketplaceRateForCatalogId(card.catalogId);
    const { minCents, maxCents } = this.priceBoundsFromRate(rate.referencePriceCoins, rate.listingMarginBps);
    return {
      cardInstanceId: card.id,
      catalogLabel: this.cardLabelForInstance(card),
      referencePriceCoins: rate.referencePriceCoins,
      listingMarginBps: rate.listingMarginBps,
      minPriceCoins: minCents,
      maxPriceCoins: maxCents,
      minPriceCents: minCents,
      maxPriceCents: maxCents,
      minPriceDollars: minCents,
      maxPriceDollars: maxCents,
      maxListingWindowHours: rate.maxListingWindowHours,
    };
  }

  async listMarketplaceRatesAdmin() {
    const catalogs = await this.prisma.promotionalCardCatalog.findMany({
      orderBy: [{ skillTier: 'asc' }, { tierType: 'asc' }],
      include: { marketplaceRate: true },
    });
    return catalogs.map((c) => ({
      catalogId: c.id,
      skillTier: c.skillTier,
      tierType: c.tierType,
      label: c.label,
      rate: c.marketplaceRate,
    }));
  }

  async updateMarketplaceRateAdmin(
    catalogId: string,
    body: { referencePriceCoins: number; listingMarginBps: number; maxListingWindowHours: number | null },
  ) {
    const catalog = await this.prisma.promotionalCardCatalog.findUnique({ where: { id: catalogId } });
    if (!catalog) {
      throw new NotFoundException('Catalog not found');
    }
    if (body.listingMarginBps < 0 || body.listingMarginBps > 10_000) {
      throw new BadRequestException('listingMarginBps must be between 0 and 10000');
    }
    if (body.referencePriceCoins < 1) {
      throw new BadRequestException('referencePriceCoins must be positive');
    }
    await this.prisma.promotionalCardMarketplaceRate.upsert({
      where: { catalogId },
      create: {
        catalogId,
        referencePriceCoins: body.referencePriceCoins,
        listingMarginBps: body.listingMarginBps,
        maxListingWindowHours: body.maxListingWindowHours,
      },
      update: {
        referencePriceCoins: body.referencePriceCoins,
        listingMarginBps: body.listingMarginBps,
        maxListingWindowHours: body.maxListingWindowHours,
      },
    });
    return this.prisma.promotionalCardMarketplaceRate.findUniqueOrThrow({ where: { catalogId } });
  }

  private async loadOwnedCardForListing(userId: string, cardInstanceId: string) {
    const card = await this.prisma.promotionalCardInstance.findFirst({
      where: {
        id: cardInstanceId,
        userId,
        status: PromotionalCardInstanceStatus.OWNED,
      },
      include: { catalog: true },
    });
    if (!card) {
      throw new NotFoundException('Card not found or not available to list');
    }
    return card;
  }

  private cardLabelForInstance(card: {
    skillTier: SkillTier;
    tierType: TierType;
    catalog: { label: string | null } | null;
  }): string {
    return card.catalog?.label ?? defaultCatalogLabel(card.skillTier, card.tierType);
  }

  private async applyMarketplaceListingInTransaction(
    tx: Prisma.TransactionClient,
    userId: string,
    cardInstanceId: string,
    priceCoins: number,
    currency: string,
    listingEndsAt: Date | null,
  ): Promise<void> {
    await tx.promotionalCardInstance.update({
      where: { id: cardInstanceId },
      data: { status: PromotionalCardInstanceStatus.LISTED },
    });
    const listing = await tx.promotionalCardMarketplaceListing.upsert({
      where: { cardInstanceId },
      create: {
        cardInstanceId,
        sellerId: userId,
        priceCoins,
        currency,
        status: PromotionalCardListingStatus.ACTIVE,
        listingEndsAt,
      },
      update: {
        sellerId: userId,
        buyerId: null,
        priceCoins,
        currency,
        status: PromotionalCardListingStatus.ACTIVE,
        stripePaymentIntentId: null,
        platformFeeCoins: 0,
        checkoutReservedUntil: null,
        listingEndsAt,
        soldAt: null,
        cancelledAt: null,
      },
      select: { id: true },
    });
    await this.appendOwnershipEvent(tx, {
      instanceId: cardInstanceId,
      type: PromotionalCardOwnershipEventType.LIST,
      fromUserId: userId,
      toUserId: userId,
      marketplaceListingId: listing.id,
    });
  }

  /**
   * Marketplace listing (internal; primary flow is OTP-gated).
   */
  async createListing(
    userId: string,
    cardInstanceId: string,
    priceCoins: number,
    listingEndsAt: Date | null = null,
  ) {
    const card = await this.loadOwnedCardForListing(userId, cardInstanceId);
    await this.assertListingPriceAgainstRate(card, priceCoins);

    await this.prisma.$transaction(async (tx) => {
      await this.applyMarketplaceListingInTransaction(
        tx,
        userId,
        cardInstanceId,
        priceCoins,
        card.currency.toLowerCase(),
        listingEndsAt,
      );
    });

    return this.prisma.promotionalCardMarketplaceListing.findUnique({
      where: { cardInstanceId },
      include: { cardInstance: { include: { catalog: true } }, seller: { select: { id: true, profile: true } } },
    });
  }

  async sendListingOtp(
    userId: string,
    cardInstanceId: string,
    priceCoins: number,
    listingWindowHours: number | null | undefined,
  ): Promise<{ ok: true }> {
    if (!Number.isInteger(priceCoins) || priceCoins <= 0) {
      throw new BadRequestException('priceCoins must be a positive integer');
    }
    const card = await this.loadOwnedCardForListing(userId, cardInstanceId);
    const rate = await this.getMarketplaceRateForCatalogId(card.catalogId);
    await this.assertListingPriceAgainstRate(card, priceCoins);
    this.assertListingWindowHours(rate, listingWindowHours);

    const listingEndsAt =
      listingWindowHours != null
        ? new Date(Date.now() + listingWindowHours * 60 * 60 * 1000)
        : null;

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true },
    });
    if (!user?.email) {
      throw new BadRequestException('Account email is required to send verification code');
    }

    const otpCode = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
    const codeHash = await hashOtp(otpCode);
    const cardLabel = this.cardLabelForInstance(card);

    await this.prisma.$transaction(async (tx) => {
      await tx.otp.updateMany({
        where: {
          userId,
          type: OtpType.MARKETPLACE_LIST_CONFIRMATION,
          used: false,
        },
        data: { used: true },
      });
      await tx.otp.create({
        data: {
          userId,
          email: user.email,
          code: codeHash,
          type: OtpType.MARKETPLACE_LIST_CONFIRMATION,
          metadata: {
            cardInstanceId,
            priceCoins,
            listingEndsAt: listingEndsAt ? listingEndsAt.toISOString() : null,
          } as Prisma.InputJsonValue,
          expiresAt,
        },
      });
    });

    this.eventEmitter.emit(
      'marketplace.listing.otp',
      new MarketplaceListingOtpEvent(user.email, otpCode, cardLabel, priceCoins),
    );
    return { ok: true as const };
  }

  async confirmListingOtp(userId: string, otpCode: string) {
    const otpRecords = await this.prisma.otp.findMany({
      where: {
        userId,
        type: OtpType.MARKETPLACE_LIST_CONFIRMATION,
        used: false,
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: 'desc' },
    });
    let otpRecord: (typeof otpRecords)[0] | null = null;
    for (const r of otpRecords) {
      if (await verifyOtp(otpCode, r.code)) {
        otpRecord = r;
        break;
      }
    }
    if (!otpRecord) {
      throw new BadRequestException('Invalid or expired OTP');
    }
    const metadata = otpRecord.metadata as {
      cardInstanceId?: string;
      priceCoins?: number;
      listingEndsAt?: string | null;
    } | null;
    const cardInstanceId =
      typeof metadata?.cardInstanceId === 'string' ? metadata.cardInstanceId : null;
    const priceCoins = typeof metadata?.priceCoins === 'number' ? metadata.priceCoins : null;
    let listingEndsAt: Date | null = null;
    if (metadata?.listingEndsAt != null) {
      if (typeof metadata.listingEndsAt === 'string') {
        const d = new Date(metadata.listingEndsAt);
        listingEndsAt = Number.isNaN(d.getTime()) ? null : d;
      }
    }
    if (!cardInstanceId || priceCoins == null) {
      throw new BadRequestException('Invalid listing verification data');
    }

    const card = await this.loadOwnedCardForListing(userId, cardInstanceId);
    await this.assertListingPriceAgainstRate(card, priceCoins);

    await this.prisma.$transaction(async (tx) => {
      await tx.otp.update({
        where: { id: otpRecord!.id },
        data: { used: true },
      });
      await this.applyMarketplaceListingInTransaction(
        tx,
        userId,
        cardInstanceId,
        priceCoins,
        card.currency.toLowerCase(),
        listingEndsAt,
      );
    });

    return this.prisma.promotionalCardMarketplaceListing.findUnique({
      where: { cardInstanceId },
      include: { cardInstance: { include: { catalog: true } }, seller: { select: { id: true, profile: true } } },
    });
  }

  async sendBuyOtp(userId: string, listingId: string): Promise<{ ok: true }> {
    const now = new Date();
    const listing = await this.prisma.promotionalCardMarketplaceListing.findFirst({
      where: {
        id: listingId,
        status: PromotionalCardListingStatus.ACTIVE,
        OR: [{ listingEndsAt: null }, { listingEndsAt: { gt: now } }],
      },
      include: {
        cardInstance: { include: { catalog: true } },
        seller: { select: { id: true } },
      },
    });
    if (!listing || listing.sellerId === userId) {
      throw new NotFoundException('Listing not found');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true },
    });
    if (!user?.email) {
      throw new BadRequestException('Account email is required to send verification code');
    }

    const otpCode = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
    const codeHash = await hashOtp(otpCode);
    const cardLabel = this.cardLabelForInstance(listing.cardInstance);

    await this.prisma.$transaction(async (tx) => {
      await tx.otp.updateMany({
        where: {
          userId,
          type: OtpType.MARKETPLACE_BUY_CONFIRMATION,
          used: false,
        },
        data: { used: true },
      });
      await tx.otp.create({
        data: {
          userId,
          email: user.email,
          code: codeHash,
          type: OtpType.MARKETPLACE_BUY_CONFIRMATION,
          metadata: { listingId } as Prisma.InputJsonValue,
          expiresAt,
        },
      });
    });

    this.eventEmitter.emit(
      'marketplace.buy.otp',
      new MarketplaceBuyOtpEvent(user.email, otpCode, listingId, cardLabel, listing.priceCoins),
    );
    return { ok: true as const };
  }

  /**
   * Verifies buy OTP, ensures metadata listing matches URL, marks OTP used.
   * Caller creates the Stripe PaymentIntent (avoids circular PaymentService ↔ PromotionalCardsService import).
   */
  async consumeBuyOtpForMarketplacePurchase(userId: string, listingId: string, otpCode: string): Promise<void> {
    const otpRecords = await this.prisma.otp.findMany({
      where: {
        userId,
        type: OtpType.MARKETPLACE_BUY_CONFIRMATION,
        used: false,
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: 'desc' },
    });
    let otpRecord: (typeof otpRecords)[0] | null = null;
    for (const r of otpRecords) {
      if (await verifyOtp(otpCode, r.code)) {
        otpRecord = r;
        break;
      }
    }
    if (!otpRecord) {
      throw new BadRequestException('Invalid or expired OTP');
    }
    const metadata = otpRecord.metadata as { listingId?: string } | null;
    const otpListingId = typeof metadata?.listingId === 'string' ? metadata.listingId : null;
    if (!otpListingId || otpListingId !== listingId) {
      throw new BadRequestException('Invalid purchase verification data');
    }

    await this.prisma.otp.update({
      where: { id: otpRecord.id },
      data: { used: true },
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
        data: {
          status: PromotionalCardListingStatus.CANCELLED,
          cancelledAt: new Date(),
          buyerId: null,
          stripePaymentIntentId: null,
          checkoutReservedUntil: null,
          platformFeeCoins: 0,
          listingEndsAt: null,
        },
      });
      await tx.promotionalCardInstance.update({
        where: { id: listing.cardInstanceId },
        data: { status: PromotionalCardInstanceStatus.OWNED },
      });
      await this.appendOwnershipEvent(tx, {
        instanceId: listing.cardInstanceId,
        type: PromotionalCardOwnershipEventType.DELIST,
        fromUserId: userId,
        toUserId: userId,
        marketplaceListingId: listingId,
      });
    });
  }

  /**
   * Auto-remove listings whose listing window has ended (unsold). Idempotent per listing.
   */
  async expireDueMarketplaceListings(): Promise<number> {
    const now = new Date();
    const due = await this.prisma.promotionalCardMarketplaceListing.findMany({
      where: {
        status: PromotionalCardListingStatus.ACTIVE,
        listingEndsAt: { lte: now },
      },
      select: { id: true, sellerId: true },
    });
    let n = 0;
    for (const row of due) {
      try {
        await this.cancelListing(row.sellerId, row.id);
        n += 1;
      } catch (e) {
        this.logger.warn(`expireDueMarketplaceListings: skip ${row.id}: ${e}`);
      }
    }
    return n;
  }

  @Cron(CronSchedule.EVERY_5_MINUTES)
  async handleMarketplaceListingExpiryCron(): Promise<void> {
    const n = await this.expireDueMarketplaceListings();
    if (n > 0) {
      this.logger.log(`Expired ${n} marketplace listing(s) (listing window ended)`);
    }
  }

  async listActiveMarketplace() {
    const now = new Date();
    return this.prisma.promotionalCardMarketplaceListing.findMany({
      where: {
        status: PromotionalCardListingStatus.ACTIVE,
        OR: [{ listingEndsAt: null }, { listingEndsAt: { gt: now } }],
      },
      orderBy: { createdAt: 'desc' },
      include: {
        cardInstance: { include: { catalog: true } },
        seller: {
          select: {
            id: true,
            profile: { select: { displayName: true, avatarUrl: true, bio: true } },
          },
        },
      },
    });
  }

  /**
   * Clear buyer checkout reservation when Stripe cancels or fails the PaymentIntent.
   */
  async releaseMarketplaceCheckoutReservationIfPending(paymentIntent: Stripe.PaymentIntent): Promise<void> {
    const purpose = paymentIntent.metadata?.purpose;
    if (purpose !== 'marketplace_listing_purchase') {
      return;
    }
    const listingId = paymentIntent.metadata?.listingId;
    if (!listingId) {
      return;
    }
    await this.prisma.promotionalCardMarketplaceListing.updateMany({
      where: {
        id: listingId,
        stripePaymentIntentId: paymentIntent.id,
        status: PromotionalCardListingStatus.ACTIVE,
      },
      data: {
        buyerId: null,
        stripePaymentIntentId: null,
        checkoutReservedUntil: null,
        platformFeeCoins: 0,
      },
    });
  }

  private async ensureMarketplaceSellerPayout(listing: {
    id: string;
    sellerId: string;
    priceCoins: number;
    platformFeeCoins: number | null;
  }): Promise<void> {
    const existing = await this.prisma.walletTransaction.findFirst({
      where: {
        referenceType: 'PromotionalCardMarketplaceListing',
        referenceId: listing.id,
        type: WalletTransactionType.MARKETPLACE_SELL_CREDIT,
      },
    });
    if (existing) {
      return;
    }
    const fee = listing.platformFeeCoins ?? 0;
    const sellerProceeds = Math.max(0, listing.priceCoins - fee);
    if (sellerProceeds > 0) {
      await this.walletService.addFunds(
        listing.sellerId,
        sellerProceeds,
        WalletTransactionType.MARKETPLACE_SELL_CREDIT,
        'PromotionalCardMarketplaceListing',
        listing.id,
      );
    }
  }

  async purchaseListingWithCoins(listingId: string, buyerId: string) {
    const listing = await this.prisma.promotionalCardMarketplaceListing.findUnique({
      where: { id: listingId },
      include: { cardInstance: true },
    });
    if (!listing || listing.status !== PromotionalCardListingStatus.ACTIVE) {
      throw new NotFoundException('Listing not found');
    }
    if (listing.sellerId === buyerId) {
      throw new BadRequestException('You cannot buy your own listing');
    }
    const fee = Math.floor((listing.priceCoins * this.platformFeeBps) / 10_000);
    await this.prisma.$transaction(async (tx) => {
      await this.coins.marketplaceTransfer(
        buyerId,
        listing.sellerId,
        listing.priceCoins,
        fee,
        { referenceType: 'PromotionalCardMarketplaceListing', referenceId: listing.id },
        tx,
      );
      await tx.promotionalCardMarketplaceListing.update({
        where: { id: listing.id },
        data: {
          buyerId,
          status: PromotionalCardListingStatus.SOLD,
          soldAt: new Date(),
          platformFeeCoins: fee,
        },
      });
      await tx.promotionalCardInstance.update({
        where: { id: listing.cardInstanceId },
        data: { userId: buyerId },
      });
      await this.appendOwnershipEvent(tx, {
        instanceId: listing.cardInstanceId,
        type: PromotionalCardOwnershipEventType.TRANSFER,
        fromUserId: listing.sellerId,
        toUserId: buyerId,
        marketplaceListingId: listing.id,
      });
    });
    return { listingId, priceCoins: listing.priceCoins, platformFeeCoins: fee };
  }

  /**
   * Transfer card to buyer after marketplace payment succeeds. Verifies PI metadata, amount, and listing/card state.
   */
  async fulfillMarketplacePurchaseFromPaymentIntent(paymentIntent: Stripe.PaymentIntent) {
    const stripePaymentIntentId = paymentIntent.id;
    const listing = await this.prisma.promotionalCardMarketplaceListing.findUnique({
      where: { stripePaymentIntentId },
      include: { cardInstance: true },
    });
    if (!listing) {
      return;
    }

    if (listing.status === PromotionalCardListingStatus.SOLD) {
      await this.ensureMarketplaceSellerPayout(listing);
      return;
    }
    if (listing.status !== PromotionalCardListingStatus.ACTIVE) {
      return;
    }

    const purpose = paymentIntent.metadata?.purpose;
    if (purpose !== 'marketplace_listing_purchase') {
      this.logger.warn(
        `Marketplace fulfill skipped: PI ${stripePaymentIntentId} purpose mismatch (got ${purpose})`,
      );
      return;
    }
    if (paymentIntent.metadata?.listingId !== listing.id) {
      this.logger.error(
        `Marketplace fulfill aborted: PI metadata listingId does not match listing ${listing.id}`,
      );
      return;
    }

    const buyerId = listing.buyerId;
    if (!buyerId) {
      this.logger.error(`Marketplace fulfill aborted: no buyer on listing ${listing.id}`);
      return;
    }
    if (paymentIntent.metadata?.userId !== buyerId) {
      this.logger.error(
        `Marketplace fulfill aborted: PI buyer metadata does not match listing for ${listing.id}`,
      );
      return;
    }

    const amountReceived = paymentIntent.amount_received ?? paymentIntent.amount;
    if (amountReceived !== listing.priceCoins) {
      this.logger.error(
        `Marketplace fulfill aborted: PI amount ${amountReceived} !== listing price ${listing.priceCoins}`,
      );
      return;
    }
    const piCurrency = (paymentIntent.currency ?? 'usd').toLowerCase();
    const listingCurrency = (listing.currency ?? 'usd').toLowerCase();
    if (piCurrency !== listingCurrency) {
      this.logger.error(
        `Marketplace fulfill aborted: currency mismatch PI ${piCurrency} vs listing ${listingCurrency}`,
      );
      return;
    }

    if (listing.cardInstance.userId !== listing.sellerId) {
      this.logger.error(
        `Marketplace fulfill aborted: card owner ${listing.cardInstance.userId} is not seller ${listing.sellerId}`,
      );
      return;
    }
    if (listing.cardInstance.status !== PromotionalCardInstanceStatus.LISTED) {
      this.logger.error(
        `Marketplace fulfill aborted: card ${listing.cardInstanceId} status ${listing.cardInstance.status} is not LISTED`,
      );
      return;
    }

    const sellerId = listing.sellerId;

    const transferred = await this.prisma.$transaction(async (tx) => {
      const cardUp = await tx.promotionalCardInstance.updateMany({
        where: {
          id: listing.cardInstanceId,
          userId: sellerId,
          status: PromotionalCardInstanceStatus.LISTED,
        },
        data: {
          userId: buyerId,
          status: PromotionalCardInstanceStatus.OWNED,
          provenance: PromotionalCardProvenance.PURCHASED_MARKETPLACE,
        },
      });
      if (cardUp.count === 0) {
        return false;
      }

      const sold = await tx.promotionalCardMarketplaceListing.updateMany({
        where: {
          id: listing.id,
          status: PromotionalCardListingStatus.ACTIVE,
          stripePaymentIntentId,
          buyerId,
        },
        data: {
          status: PromotionalCardListingStatus.SOLD,
          soldAt: new Date(),
        },
      });
      if (sold.count === 0) {
        throw new Error(
          `Marketplace listing ${listing.id} did not update after card transfer — rolled back`,
        );
      }

      await this.appendOwnershipEvent(tx, {
        instanceId: listing.cardInstanceId,
        type: PromotionalCardOwnershipEventType.TRANSFER,
        fromUserId: sellerId,
        toUserId: buyerId,
        stripePaymentIntentId,
        marketplaceListingId: listing.id,
      });
      return true;
    });

    if (!transferred) {
      return;
    }

    await this.ensureMarketplaceSellerPayout(listing);

    await this.notifications.create({
      userId: buyerId,
      type: NotificationType.PROMOTIONAL_CARD_EARNED,
      title: 'Promotional card purchased',
      body: 'A marketplace card was added to your inventory.',
      linkUrl: '/dashboard/promotional-cards',
    });
  }

}

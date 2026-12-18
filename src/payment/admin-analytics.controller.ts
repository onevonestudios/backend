import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { Permission } from '../common/permissions/permission.enum';
import { UserRole } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { WalletService } from './wallet.service';
import { PaymentStatus } from '@prisma/client';
import { response } from '../common/utils/response.util';

@ApiTags('Admin – Analytics / Payments')
@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
@RequirePermissions(Permission.VIEW_FINANCIALS)
@ApiBearerAuth('JWT-auth')
export class AdminAnalyticsController {
  constructor(
    private prisma: PrismaService,
    private walletService: WalletService,
  ) {}

  @Get('analytics/overview')
  @ApiOperation({ summary: 'Payment overview for dashboard (Admin only)' })
  @ApiResponse({ status: 200, description: 'Overview stats' })
  async getOverview(@Query('seasonId') seasonId?: string) {
    const sid = seasonId?.trim();
    const activeSeason = sid
      ? null
      : await this.prisma.season.findFirst({
          where: { status: 'ACTIVE' },
          orderBy: [{ year: 'desc' }, { quarter: 'desc' }],
          select: { id: true },
        });
    const effectiveSeasonId = sid ?? activeSeason?.id;
    const effectiveSeason = effectiveSeasonId
      ? await this.prisma.season.findUnique({
          where: { id: effectiveSeasonId },
          select: { startDate: true, endDate: true },
        })
      : null;

    const leagueWhereSeason =
      effectiveSeasonId
        ? {
            OR: [
              { seasonId: effectiveSeasonId },
              { seasonTier: { seasonId: effectiveSeasonId } },
            ],
          }
        : undefined;

    const [
      totalRevenueResult,
      totalPromoRevenueResult,
      totalRefundResult,
      revenueThisSeasonResult,
      promoRevenueThisSeasonResult,
      refundThisSeasonResult,
      totalRegistrationCount,
      totalPromoOrderCount,
    ] = await Promise.all([
      this.prisma.payment.aggregate({
        where: { status: PaymentStatus.SUCCEEDED },
        _sum: { amountCents: true },
      }),
      this.prisma.promotionalCardStoreOrder.aggregate({
        where: { status: 'SUCCEEDED' as const },
        _sum: { amountCoins: true },
      }),
      this.prisma.payment.aggregate({
        where: { status: PaymentStatus.REFUNDED },
        _sum: { amountCents: true },
      }),
      leagueWhereSeason
        ? this.prisma.payment.aggregate({
            where: {
              status: PaymentStatus.SUCCEEDED,
              leagueRegistration: { league: leagueWhereSeason },
            },
            _sum: { amountCents: true },
          })
        : Promise.resolve({ _sum: { amountCents: 0 } }),
      effectiveSeason
        ? this.prisma.promotionalCardStoreOrder.aggregate({
            where: {
              status: 'SUCCEEDED' as const,
              createdAt: {
                gte: effectiveSeason.startDate,
                lte: effectiveSeason.endDate,
              },
            },
            _sum: { amountCoins: true },
          })
        : Promise.resolve({ _sum: { amountCoins: 0 } }),
      leagueWhereSeason
        ? this.prisma.payment.aggregate({
            where: {
              status: PaymentStatus.REFUNDED,
              leagueRegistration: { league: leagueWhereSeason },
            },
            _sum: { amountCents: true },
          })
        : Promise.resolve({ _sum: { amountCents: 0 } }),
      leagueWhereSeason
        ? this.prisma.leagueRegistration.count({
            where: {
              status: 'APPROVED',
              league: leagueWhereSeason,
            },
          })
        : Promise.resolve(0),
      this.prisma.promotionalCardStoreOrder.count({
        where: { status: 'SUCCEEDED' as const },
      }),
    ]);

    const registrationRevenueCents = totalRevenueResult._sum.amountCents ?? 0;
    const promotionalCardRevenueCents = totalPromoRevenueResult._sum.amountCoins ?? 0;
    const totalRevenueCents = registrationRevenueCents + promotionalCardRevenueCents;
    const totalRefundedCents = totalRefundResult._sum.amountCents ?? 0;
    const revenueThisSeasonCents =
      (revenueThisSeasonResult._sum.amountCents ?? 0) +
      (promoRevenueThisSeasonResult._sum.amountCoins ?? 0);
    const refundThisSeasonCents =
      refundThisSeasonResult._sum.amountCents ?? 0;

    return response(
      {
        totalRevenueCents,
        registrationRevenueCents,
        promotionalCardRevenueCents,
        totalRefundedCents,
        netRevenueCents: Math.max(0, totalRevenueCents - totalRefundedCents),
        revenueThisSeasonCents,
        promotionalCardRevenueThisSeasonCents: promoRevenueThisSeasonResult._sum.amountCoins ?? 0,
        refundThisSeasonCents,
        totalRegistrationCount,
        totalPromotionalCardOrderCount: totalPromoOrderCount,
        revenueBySource: {
          LEAGUE_REGISTRATIONS: registrationRevenueCents,
          PROMOTIONAL_CARD_STORE: promotionalCardRevenueCents,
        },
      },
      'Overview retrieved',
    );
  }

  @Get('analytics/payments')
  @ApiOperation({ summary: 'Payment list and aggregates with filters (Admin only)' })
  @ApiResponse({ status: 200, description: 'Payments and aggregates' })
  async getPayments(
    @Query('seasonId') seasonId?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('leagueId') leagueId?: string,
    @Query('tier') tier?: string,
    @Query('type') tierType?: string,
    @Query('paymentMethod') paymentMethod?: string,
    @Query('limit') limitStr?: string,
    @Query('offset') offsetStr?: string,
  ) {
    const limit = limitStr != null ? Math.min(parseInt(limitStr, 10) || 50, 100) : 50;
    const offset = offsetStr != null ? Math.max(0, parseInt(offsetStr, 10) || 0) : 0;

    const where: any = {};
    const leagueReg: { leagueId?: string; league?: any } = {};
    if (leagueId) {
      leagueReg.leagueId = leagueId;
    }
    const tierNorm = (tier ?? '').trim().toUpperCase() || null;
    const typeNorm = (tierType ?? '').trim().toUpperCase() || null;
    const leagueConditions: any[] = [];
    if (seasonId) {
      leagueConditions.push({ seasonId });
    }
    if (tierNorm) {
      leagueConditions.push({
        OR: [
          { seasonTier: { tier: tierNorm } },
          { tiers: { has: tierNorm } },
        ],
      });
    }
    if (typeNorm) {
      leagueConditions.push({
        OR: [
          { tierType: typeNorm },
          { division: { name: { equals: typeNorm, mode: 'insensitive' } } },
        ],
      });
    }
    if (leagueConditions.length > 0) {
      leagueReg.league = leagueConditions.length === 1 ? leagueConditions[0] : { AND: leagueConditions };
    }
    if (Object.keys(leagueReg).length > 0) {
      where.leagueRegistration = leagueReg;
    }
    if (dateFrom || dateTo) {
      where.createdAt = {};
      if (dateFrom) {
        where.createdAt.gte = new Date(dateFrom);
      }
      if (dateTo) {
        const end = new Date(dateTo);
        end.setHours(23, 59, 59, 999);
        where.createdAt.lte = end;
      }
    }
    const methodNorm = (paymentMethod ?? '').toUpperCase().trim();
    if (methodNorm === 'CARD') {
      where.stripePaymentIntentId = { not: null };
    } else if (methodNorm === 'WALLET') {
      where.stripePaymentIntentId = null;
    }

    const [payments, total, aggregates] = await Promise.all([
      this.prisma.payment.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip: offset,
        include: {
          leagueRegistration: {
            include: {
              user: { include: { profile: true } },
              league: {
                include: {
                  division: { select: { name: true } },
                  season: { select: { name: true, year: true, quarter: true } },
                  seasonTier: { select: { tier: true } },
                },
              },
            },
          },
        },
      }),
      this.prisma.payment.count({ where }),
      this.prisma.payment.aggregate({
        where: { ...where, status: PaymentStatus.SUCCEEDED },
        _sum: { amountCents: true },
        _count: true,
      }),
    ]);

    const normalizeType = (v: string | null | undefined): string | null => {
      const s = (v ?? '').toString().trim().toUpperCase();
      return s || null;
    };

    const items = payments.map((p) => {
      const league = p.leagueRegistration?.league as any;
      const tier = league?.seasonTier?.tier ?? (Array.isArray(league?.tiers) && league.tiers[0]) ?? null;
      const tierTypeRaw = league?.tierType ?? (league?.division as any)?.name ?? null;
      const tierType = normalizeType(tierTypeRaw);
      return {
        ...p,
        paymentMethod: p.stripePaymentIntentId ? 'CARD' : 'WALLET',
        tier: tier ?? null,
        tierType: tierType ?? null,
      };
    });

    return response(
      {
        items,
        total,
        totalRevenueCents: aggregates._sum.amountCents ?? 0,
        succeededCount: aggregates._count,
      },
      'Payments retrieved',
    );
  }

  @Get('analytics/breakdown')
  @ApiOperation({ summary: 'Payment breakdown by tier and tier type (Admin only)' })
  @ApiResponse({ status: 200, description: 'Breakdown by tier (ELITE, etc.) and by type (PREMIER, etc.)' })
  async getBreakdown(
    @Query('seasonId') seasonId?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('leagueId') leagueId?: string,
  ) {
    const where: any = { status: PaymentStatus.SUCCEEDED };
    const leagueReg: { leagueId?: string; league?: { seasonId: string } } = {};
    if (leagueId) {
      leagueReg.leagueId = leagueId;
    }
    if (seasonId) {
      leagueReg.league = { seasonId };
    }
    if (Object.keys(leagueReg).length > 0) {
      where.leagueRegistration = leagueReg;
    }
    if (dateFrom || dateTo) {
      where.createdAt = {};
      if (dateFrom) {
        where.createdAt.gte = new Date(dateFrom);
      }
      if (dateTo) {
        const end = new Date(dateTo);
        end.setHours(23, 59, 59, 999);
        where.createdAt.lte = end;
      }
    }

    const payments = await this.prisma.payment.findMany({
      where,
      select: {
        amountCents: true,
        leagueRegistration: {
          select: {
            league: {
              select: {
                seasonTier: { select: { tier: true } },
                tierType: true,
                tiers: true,
                division: { select: { name: true } },
              },
            },
          },
        },
      },
    });

    const promoWhere: any = { status: 'SUCCEEDED' as const };
    if (!leagueId) {
      if (dateFrom || dateTo) {
        promoWhere.createdAt = {};
        if (dateFrom) {
          promoWhere.createdAt.gte = new Date(dateFrom);
        }
        if (dateTo) {
          const end = new Date(dateTo);
          end.setHours(23, 59, 59, 999);
          promoWhere.createdAt.lte = end;
        }
      }
      if (seasonId) {
        const season = await this.prisma.season.findUnique({
          where: { id: seasonId },
          select: { startDate: true, endDate: true },
        });
        if (season) {
          promoWhere.createdAt = {
            ...(promoWhere.createdAt ?? {}),
            gte: season.startDate,
            lte: season.endDate,
          };
        } else {
          promoWhere.id = '__season_not_found__';
        }
      }
    } else {
      promoWhere.id = '__league_filter_excludes_store_orders__';
    }

    const storeOrders = await this.prisma.promotionalCardStoreOrder.findMany({
      where: promoWhere,
      select: {
        amountCoins: true,
        sku: {
          select: {
            catalog: {
              select: {
                skillTier: true,
                tierType: true,
              },
            },
          },
        },
      },
    });

    const byTier: Record<string, { revenueCents: number; count: number }> = {};
    const byTierType: Record<string, { revenueCents: number; count: number }> = {};
    const bySource: Record<string, { revenueCents: number; count: number }> = {};

    const normalizeType = (v: string | null | undefined): string => {
      const s = (v ?? '').toString().trim().toUpperCase();
      return s || 'UNKNOWN';
    };

    for (const p of payments) {
      const league = (p.leagueRegistration as any)?.league;
      const tier = league?.seasonTier?.tier ?? (Array.isArray(league?.tiers) && league.tiers[0]) ?? 'UNKNOWN';
      const tierType = normalizeType(league?.tierType ?? (league?.division as any)?.name);

      const tierKey = String(tier);
      if (!byTier[tierKey]) {
        byTier[tierKey] = { revenueCents: 0, count: 0 };
      }
      byTier[tierKey].revenueCents += p.amountCents;
      byTier[tierKey].count += 1;

      const typeKey = String(tierType);
      if (!byTierType[typeKey]) {
        byTierType[typeKey] = { revenueCents: 0, count: 0 };
      }
      byTierType[typeKey].revenueCents += p.amountCents;
      byTierType[typeKey].count += 1;

      if (!bySource.LEAGUE_REGISTRATIONS) {
        bySource.LEAGUE_REGISTRATIONS = { revenueCents: 0, count: 0 };
      }
      bySource.LEAGUE_REGISTRATIONS.revenueCents += p.amountCents;
      bySource.LEAGUE_REGISTRATIONS.count += 1;
    }

    for (const order of storeOrders) {
      const tierKey = String(order.sku.catalog.skillTier ?? 'UNKNOWN');
      const typeKey = normalizeType(order.sku.catalog.tierType);

      if (!byTier[tierKey]) {
        byTier[tierKey] = { revenueCents: 0, count: 0 };
      }
      byTier[tierKey].revenueCents += order.amountCoins;
      byTier[tierKey].count += 1;

      if (!byTierType[typeKey]) {
        byTierType[typeKey] = { revenueCents: 0, count: 0 };
      }
      byTierType[typeKey].revenueCents += order.amountCoins;
      byTierType[typeKey].count += 1;

      if (!bySource.PROMOTIONAL_CARD_STORE) {
        bySource.PROMOTIONAL_CARD_STORE = { revenueCents: 0, count: 0 };
      }
      bySource.PROMOTIONAL_CARD_STORE.revenueCents += order.amountCoins;
      bySource.PROMOTIONAL_CARD_STORE.count += 1;
    }

    return response(
      {
        byTier,
        byTierType,
        bySource,
      },
      'Breakdown retrieved',
    );
  }

}

import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { Permission } from '../common/permissions/permission.enum';
import { UserRole } from '@prisma/client';
import { LeagueStatus, PaymentStatus, DisputeStatus } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { response } from '../common/utils/response.util';

const leagueSeasonWhere = (seasonId: string) => ({
  OR: [
    { seasonId },
    { seasonTier: { seasonId } },
  ],
});

@ApiTags('Admin – Reporting')
@Controller('admin/reporting')
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
@RequirePermissions(Permission.VIEW_FINANCIALS)
@ApiBearerAuth('JWT-auth')
export class AdminReportingController {
  constructor(private prisma: PrismaService) {}

  @Get('overview')
  @ApiOperation({ summary: 'Reporting overview – counts in one call (Admin only). Optional seasonId filters leagues, revenue, and disputes by season.' })
  @ApiResponse({ status: 200, description: 'Overview counts for reporting dashboard' })
  async getOverview(
    @Query('seasonId') seasonId?: string,
  ): Promise<ReturnType<typeof response>> {
    const sid = seasonId?.trim() || null;
    const leagueWhere = sid ? leagueSeasonWhere(sid) : undefined;
    const season = sid
      ? await this.prisma.season.findUnique({
          where: { id: sid },
          select: { startDate: true, endDate: true },
        })
      : null;

    const paymentWhere = sid
      ? {
          status: PaymentStatus.SUCCEEDED,
          leagueRegistration: {
            league: leagueSeasonWhere(sid),
          },
        }
      : { status: PaymentStatus.SUCCEEDED };

    const refundWhere = sid
      ? {
          status: PaymentStatus.REFUNDED,
          leagueRegistration: {
            league: leagueSeasonWhere(sid),
          },
        }
      : { status: PaymentStatus.REFUNDED };

    const storeOrderWhere = sid
      ? season
        ? {
            status: 'SUCCEEDED' as const,
            createdAt: {
              gte: season.startDate,
              lte: season.endDate,
            },
          }
        : {
            status: 'SUCCEEDED' as const,
            id: '__season_not_found__',
          }
      : { status: 'SUCCEEDED' as const };

    const disputeWherePending = sid
      ? { status: DisputeStatus.PENDING, matchResult: { match: { league: leagueSeasonWhere(sid) } } }
      : { status: DisputeStatus.PENDING };
    const disputeWhereResolved = sid
      ? {
          status: { in: [DisputeStatus.RESOLVED, DisputeStatus.DISMISSED] },
          matchResult: { match: { league: leagueSeasonWhere(sid) } },
        }
      : { status: { in: [DisputeStatus.RESOLVED, DisputeStatus.DISMISSED] } };

    const [
      totalUsers,
      totalLeagues,
      inProgress,
      registrationOpen,
      registrationClosed,
      completed,
      cancelled,
      draft,
      revenueAgg,
      storeRevenueAgg,
      refundAgg,
      paidCount,
      paidStoreOrdersCount,
      openDisputes,
      resolvedDisputes,
      seasonsCount,
    ] = await Promise.all([
      this.prisma.user.count(),
      leagueWhere
        ? this.prisma.league.count({ where: leagueWhere })
        : this.prisma.league.count(),
      leagueWhere
        ? this.prisma.league.count({ where: { ...leagueWhere, status: LeagueStatus.IN_PROGRESS } })
        : this.prisma.league.count({ where: { status: LeagueStatus.IN_PROGRESS } }),
      leagueWhere
        ? this.prisma.league.count({ where: { ...leagueWhere, status: LeagueStatus.REGISTRATION_OPEN } })
        : this.prisma.league.count({ where: { status: LeagueStatus.REGISTRATION_OPEN } }),
      leagueWhere
        ? this.prisma.league.count({ where: { ...leagueWhere, status: LeagueStatus.REGISTRATION_CLOSED } })
        : this.prisma.league.count({ where: { status: LeagueStatus.REGISTRATION_CLOSED } }),
      leagueWhere
        ? this.prisma.league.count({ where: { ...leagueWhere, status: LeagueStatus.COMPLETED } })
        : this.prisma.league.count({ where: { status: LeagueStatus.COMPLETED } }),
      leagueWhere
        ? this.prisma.league.count({ where: { ...leagueWhere, status: LeagueStatus.CANCELLED } })
        : this.prisma.league.count({ where: { status: LeagueStatus.CANCELLED } }),
      leagueWhere
        ? this.prisma.league.count({ where: { ...leagueWhere, status: LeagueStatus.DRAFT } })
        : this.prisma.league.count({ where: { status: LeagueStatus.DRAFT } }),
      this.prisma.payment.aggregate({
        where: paymentWhere,
        _sum: { amountCents: true },
      }),
      this.prisma.promotionalCardStoreOrder.aggregate({
        where: storeOrderWhere,
        _sum: { amountCents: true },
      }),
      this.prisma.payment.aggregate({
        where: refundWhere,
        _sum: { amountCents: true },
      }),
      this.prisma.payment.count({ where: paymentWhere }),
      this.prisma.promotionalCardStoreOrder.count({ where: storeOrderWhere }),
      this.prisma.matchDispute.count({ where: disputeWherePending }),
      this.prisma.matchDispute.count({ where: disputeWhereResolved }),
      this.prisma.season.count(),
    ]);

    const leaguesByStatus: Record<string, number> = {
      IN_PROGRESS: inProgress,
      REGISTRATION_OPEN: registrationOpen,
      REGISTRATION_CLOSED: registrationClosed,
      COMPLETED: completed,
      CANCELLED: cancelled,
      DRAFT: draft,
    };

    const registrationRevenueCents = revenueAgg._sum.amountCents ?? 0;
    const promotionalCardRevenueCents = storeRevenueAgg._sum.amountCents ?? 0;
    const totalRevenueCents = registrationRevenueCents + promotionalCardRevenueCents;
    const totalRefundedCents = refundAgg._sum.amountCents ?? 0;
    const data = {
      totalUsers,
      totalLeagues,
      leaguesByStatus,
      totalRevenueCents,
      registrationRevenueCents,
      promotionalCardRevenueCents,
      totalRefundedCents,
      netRevenueCents: Math.max(0, totalRevenueCents - totalRefundedCents),
      paidRegistrationCount: paidCount,
      paidPromotionalCardOrderCount: paidStoreOrdersCount,
      revenueBySource: {
        LEAGUE_REGISTRATIONS: registrationRevenueCents,
        PROMOTIONAL_CARD_STORE: promotionalCardRevenueCents,
      },
      openDisputesCount: openDisputes,
      resolvedDisputesCount: resolvedDisputes,
      seasonsCount,
    };

    return response(data, 'Reporting overview retrieved');
  }
}

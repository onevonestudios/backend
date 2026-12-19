import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import {
  AuditAction,
  CoinCompetitionType,
  DisputeStatus,
  MobilePrizePeriod,
  MobilePrizePeriodKind,
  MobilePrizeStatus,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { CoinService } from '../coins/coin.service';
import { WAT_TZ } from '../trivia/trivia.helpers';
import { FcMobileConfigService } from './fc-mobile-config.service';
import { integritySelect, periodIntegrity } from './fc-mobile-integrity';
import {
  MobilePlayConfigValues,
  PlannedPayout,
  dateKey,
  monthDayRange,
  passDaysRequired,
  periodBounds,
  periodCloseDueAt,
  periodEndsAt,
  planPayouts,
} from './fc-mobile.helpers';

type Client = Prisma.TransactionClient;

const COMPETITION_TYPE: Record<MobilePrizePeriodKind, CoinCompetitionType> = {
  [MobilePrizePeriodKind.DAY]: CoinCompetitionType.MOBILE_DAY,
  [MobilePrizePeriodKind.MONTH]: CoinCompetitionType.MOBILE_MONTH,
};

const PRIZE_REFERENCE: Record<MobilePrizePeriodKind, string> = {
  [MobilePrizePeriodKind.DAY]: 'MobileDailyPrize',
  [MobilePrizePeriodKind.MONTH]: 'MobileMonthlyPrize',
};

export function prizesFor(
  kind: MobilePrizePeriodKind,
  config: Pick<MobilePlayConfigValues, 'dailyPrizeCoins' | 'monthlyPrizeCoins'>,
): number[] {
  return kind === MobilePrizePeriodKind.MONTH
    ? config.monthlyPrizeCoins
    : config.dailyPrizeCoins;
}

@Injectable()
export class FcMobilePrizeService {
  private readonly logger = new Logger(FcMobilePrizeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly coins: CoinService,
    private readonly config: FcMobileConfigService,
  ) {}

  /** Days each player held a pass in the period: 1 for a day they bought, up to the month length. */
  async passDays(
    kind: MobilePrizePeriodKind,
    periodStart: Date,
    client: Client = this.prisma,
  ): Promise<Map<string, number>> {
    if (kind === MobilePrizePeriodKind.DAY) {
      const passes = await client.mobileDayPass.findMany({
        where: { day: periodStart },
        select: { userId: true },
      });
      return new Map(passes.map((p) => [p.userId, 1]));
    }
    const counts = await client.mobileDayPass.groupBy({
      by: ['userId'],
      where: { day: monthDayRange(periodStart) },
      _count: { _all: true },
    });
    return new Map(counts.map((c) => [c.userId, c._count._all]));
  }

  /** Daily: held that day's pass. Monthly: held a pass on enough days that month. */
  qualifiedFrom(
    kind: MobilePrizePeriodKind,
    periodStart: Date,
    passDays: Map<string, number>,
    minPassDays: number,
  ): Set<string> {
    const required =
      kind === MobilePrizePeriodKind.MONTH
        ? passDaysRequired(minPassDays, periodStart)
        : 1;
    return new Set(
      [...passDays].filter(([, days]) => days >= required).map(([id]) => id),
    );
  }

  /** Closes daily and monthly periods whose cut-off (end + grace hours) has passed. */
  @Cron('*/15 * * * *', { timeZone: WAT_TZ })
  async closeDuePeriods(now: Date = new Date()): Promise<number> {
    const { closeGraceHours } = await this.config.get();
    const open = await this.prisma.mobilePrizePeriod.findMany({
      where: { status: MobilePrizeStatus.OPEN },
      orderBy: { periodStart: 'asc' },
    });
    let closed = 0;
    for (const period of open) {
      if (
        now < periodCloseDueAt(period.kind, period.periodStart, closeGraceHours)
      ) {
        continue;
      }
      try {
        await this.closePeriod(period.id, null, now);
        closed++;
      } catch (err) {
        this.logger.error(
          `FC Mobile ${period.kind} ${dateKey(period.periodStart)} close failed: ${(err as Error).message}`,
        );
      }
    }
    return closed;
  }

  /**
   * Pays the fixed prizes to the top qualified players. The house funds the escrow at close.
   * `actorId` is the admin who closed it early; null when the cron closes it at the cut-off.
   */
  async closePeriod(
    periodId: string,
    actorId: string | null,
    now: Date = new Date(),
  ) {
    const config = await this.config.get();
    return this.prisma.$transaction(
      async (tx) => {
        const found = await tx.mobilePrizePeriod.findUnique({
          where: { id: periodId },
          select: { id: true },
        });
        if (!found) {
          throw new NotFoundException('Prize period not found');
        }
        await tx.$queryRaw`SELECT id FROM mobile_prize_periods WHERE id = ${periodId} FOR UPDATE`;
        const period = await tx.mobilePrizePeriod.findUniqueOrThrow({
          where: { id: periodId },
        });
        const periodStart = dateKey(period.periodStart);
        if (period.status === MobilePrizeStatus.CLOSED) {
          return {
            kind: period.kind,
            periodStart,
            alreadyClosed: true,
            payouts: (period.payouts ?? []) as unknown as PlannedPayout[],
            prizePoolCoins: period.prizePoolCoins,
          };
        }
        if (now < periodEndsAt(period.kind, period.periodStart)) {
          throw new BadRequestException(
            period.kind === MobilePrizePeriodKind.DAY
              ? 'A day can only close after midnight Africa/Lagos'
              : 'A month can only close after its last day ends in Africa/Lagos',
          );
        }

        const { integrity, payouts } = await this.planFor(tx, period, config);
        if (integrity.blocked) {
          throw new BadRequestException({
            message:
              'Prize settlement blocked: resolve mobile match reviews, disputes or score discrepancies',
            integrity,
          });
        }
        const prizePoolCoins = payouts.reduce((sum, p) => sum + p.coins, 0);
        const competition = {
          competitionType: COMPETITION_TYPE[period.kind],
          competitionId: period.id,
        };
        await this.coins.ensurePrizeCovered(competition, prizePoolCoins, tx);

        for (const payout of payouts) {
          await this.coins.creditPrize(
            payout.userId,
            payout.coins,
            competition,
            {
              referenceType: PRIZE_REFERENCE[period.kind],
              referenceId: `${period.id}:${payout.place}`,
              metadata: { kind: period.kind, periodStart, place: payout.place },
            },
            tx,
          );
          await tx.auditLog.create({
            data: {
              actorId: actorId ?? payout.userId,
              action: AuditAction.FC_MOBILE_PRIZE_PAID,
              entityType: 'MobilePrizePeriod',
              entityId: period.id,
              details: {
                kind: period.kind,
                periodStart,
                place: payout.place,
                userId: payout.userId,
                coins: payout.coins,
                closedBy: actorId ?? 'SYSTEM',
              } as Prisma.InputJsonValue,
            },
          });
        }
        await this.coins.releaseSurplus(
          competition,
          { referenceType: 'MobilePrizePeriod', referenceId: period.id },
          tx,
        );

        await tx.mobilePrizePeriod.update({
          where: { id: period.id },
          data: {
            status: MobilePrizeStatus.CLOSED,
            prizePoolCoins,
            payouts: payouts as unknown as Prisma.InputJsonValue,
            closedAt: now,
          },
        });
        if (actorId) {
          await tx.auditLog.create({
            data: {
              actorId,
              action: AuditAction.FC_MOBILE_PERIOD_CLOSED,
              entityType: 'MobilePrizePeriod',
              entityId: period.id,
              details: {
                kind: period.kind,
                periodStart,
                prizePoolCoins,
              } as Prisma.InputJsonValue,
            },
          });
        }
        return {
          kind: period.kind,
          periodStart,
          alreadyClosed: false,
          payouts,
          prizePoolCoins,
        };
      },
      {
        timeout: 30_000,
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      },
    );
  }

  private async planFor(
    client: Client,
    period: Pick<MobilePrizePeriod, 'kind' | 'periodStart'>,
    config: MobilePlayConfigValues,
  ) {
    const { startsAt, endsAt } = periodBounds(period.kind, period.periodStart);
    const [standings, passDays, matches] = await Promise.all([
      client.mobileStanding.findMany({
        where: { kind: period.kind, periodStart: period.periodStart },
      }),
      this.passDays(period.kind, period.periodStart, client),
      client.mobileDailyMatch.findMany({
        where: { pairedAt: { gte: startsAt, lt: endsAt } },
        select: integritySelect,
      }),
    ]);
    const qualified = this.qualifiedFrom(
      period.kind,
      period.periodStart,
      passDays,
      config.monthlyMinPassDays,
    );
    return {
      payouts: planPayouts(
        standings,
        qualified,
        prizesFor(period.kind, config),
      ),
      integrity: periodIntegrity(matches, standings, endsAt),
      passDays,
    };
  }

  /** Admin view: planned or paid prizes with player names, qualification, and open disputes. */
  async adminSummary(periodId: string) {
    const period = await this.prisma.mobilePrizePeriod.findUnique({
      where: { id: periodId },
    });
    if (!period) {
      throw new NotFoundException('Prize period not found');
    }
    const config = await this.config.get();
    const open = period.status === MobilePrizeStatus.OPEN;
    const plan = open ? await this.planFor(this.prisma, period, config) : null;
    const payouts =
      plan?.payouts ?? ((period.payouts ?? []) as unknown as PlannedPayout[]);
    const { startsAt, endsAt } = periodBounds(period.kind, period.periodStart);
    const [players, passDays, pendingDisputes] = await Promise.all([
      this.prisma.user.findMany({
        where: { id: { in: payouts.map((p) => p.userId) } },
        select: {
          id: true,
          email: true,
          profile: { select: { displayName: true } },
        },
      }),
      plan?.passDays ?? this.passDays(period.kind, period.periodStart),
      plan?.integrity.pendingDisputes ??
        this.prisma.matchDispute.count({
          where: {
            status: DisputeStatus.PENDING,
            matchResult: {
              match: {
                mobileDailyMatch: { pairedAt: { gte: startsAt, lt: endsAt } },
              },
            },
          },
        }),
    ]);
    const byId = new Map(players.map((p) => [p.id, p]));
    const qualified = this.qualifiedFrom(
      period.kind,
      period.periodStart,
      passDays,
      config.monthlyMinPassDays,
    );
    return {
      id: period.id,
      kind: period.kind,
      periodStart: dateKey(period.periodStart),
      endsAt: endsAt.toISOString(),
      closeDueAt: periodCloseDueAt(
        period.kind,
        period.periodStart,
        config.closeGraceHours,
      ).toISOString(),
      status: period.status,
      prizes: prizesFor(period.kind, config),
      prizePoolCoins: open
        ? payouts.reduce((sum, p) => sum + p.coins, 0)
        : period.prizePoolCoins,
      closedAt: period.closedAt,
      passDaysRequired:
        period.kind === MobilePrizePeriodKind.MONTH
          ? passDaysRequired(config.monthlyMinPassDays, period.periodStart)
          : null,
      qualifiedCount: qualified.size,
      pendingDisputes,
      integrity: plan?.integrity ?? null,
      payouts: payouts.map((p) => ({
        ...p,
        displayName: byId.get(p.userId)?.profile?.displayName ?? null,
        email: byId.get(p.userId)?.email ?? null,
      })),
    };
  }

  async adminListPeriods(kind: MobilePrizePeriodKind, limit = 31) {
    const periods = await this.prisma.mobilePrizePeriod.findMany({
      where: { kind },
      orderBy: { periodStart: 'desc' },
      take: limit,
    });
    return periods.map((p) => ({
      id: p.id,
      kind: p.kind,
      periodStart: dateKey(p.periodStart),
      status: p.status,
      prizePoolCoins: p.prizePoolCoins,
      closedAt: p.closedAt,
    }));
  }

  async adminListMatches(
    period?: { kind: MobilePrizePeriodKind; start: Date },
    limit = 100,
  ) {
    const bounds = period ? periodBounds(period.kind, period.start) : null;
    const rows = await this.prisma.mobileDailyMatch.findMany({
      where: bounds
        ? { pairedAt: { gte: bounds.startsAt, lt: bounds.endsAt } }
        : undefined,
      orderBy: { pairedAt: 'desc' },
      take: limit,
      include: {
        match: {
          select: {
            status: true,
            matchRoom: { select: { roomCode: true, status: true } },
            player1: { select: { profile: { select: { displayName: true } } } },
            player2: { select: { profile: { select: { displayName: true } } } },
          },
        },
      },
    });
    return rows.map((r) => ({
      matchId: r.matchId,
      pairedAt: r.pairedAt,
      player1: {
        id: r.player1Id,
        displayName: r.match.player1.profile?.displayName ?? null,
      },
      player2: {
        id: r.player2Id,
        displayName: r.match.player2.profile?.displayName ?? null,
      },
      matchStatus: r.match.status,
      roomCode: r.match.matchRoom?.roomCode ?? null,
      roomStatus: r.match.matchRoom?.status ?? null,
      awarded: r.pointsAwardedAt
        ? {
            p1: r.awardedP1Score,
            p2: r.awardedP2Score,
            noContest: r.awardedNoContest,
          }
        : null,
    }));
  }

  async adminListDayPasses(day: Date) {
    const passes = await this.prisma.mobileDayPass.findMany({
      where: { day },
      orderBy: { createdAt: 'asc' },
      include: {
        user: {
          select: { email: true, profile: { select: { displayName: true } } },
        },
      },
    });
    return {
      day: dateKey(day),
      count: passes.length,
      totalCoins: passes.reduce((sum, p) => sum + p.coins, 0),
      passes: passes.map((p) => ({
        userId: p.userId,
        displayName: p.user.profile?.displayName ?? null,
        email: p.user.email,
        coins: p.coins,
        boughtAt: p.createdAt,
      })),
    };
  }
}

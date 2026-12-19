import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import {
  MobilePrizePeriodKind,
  MobilePrizeStatus,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { MatchResultConfirmedEvent } from '../common/events/match-result-confirmed.event';
import { MatchDisputeResolvedEvent } from '../common/events/match-dispute-resolved.event';
import { FcMobileConfigService } from './fc-mobile-config.service';
import { checkOutcome, integritySelect } from './fc-mobile-integrity';
import { FcMobilePrizeService, prizesFor } from './fc-mobile-prize.service';
import {
  FC_MOBILE_GAME_VERSION,
  MOBILE_PLATFORMS,
  PlannedPayout,
  StandingDelta,
  compareStandings,
  dateKey,
  passDaysRequired,
  periodEndsAt,
  periodStartFor,
  standingDelta,
  todayLagos,
} from './fc-mobile.helpers';

type Tx = Prisma.TransactionClient;

const PERIOD_KINDS = [MobilePrizePeriodKind.DAY, MobilePrizePeriodKind.MONTH];

@Injectable()
export class FcMobilePointsService {
  private readonly logger = new Logger(FcMobilePointsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: FcMobileConfigService,
    private readonly prizes: FcMobilePrizeService,
  ) {}

  @OnEvent('match.result.confirmed')
  async onResultConfirmed(event: MatchResultConfirmedEvent): Promise<void> {
    const noContest =
      !!event.forfeitOutcome &&
      event.forfeitOutcome.kind !== 'opponent_no_show';
    await this.safeAward(
      event.matchId,
      event.player1Score,
      event.player2Score,
      noContest,
    );
  }

  @OnEvent('match.dispute.resolved')
  async onDisputeResolved(event: MatchDisputeResolvedEvent): Promise<void> {
    await this.safeAward(
      event.matchId,
      event.player1Score,
      event.player2Score,
      false,
    );
  }

  private async safeAward(
    matchId: string,
    p1: number,
    p2: number,
    noContest: boolean,
  ) {
    try {
      await this.award(matchId, p1, p2, noContest);
    } catch (err) {
      this.logger.error(
        `FC Mobile points failed for match ${matchId}: ${(err as Error).message}`,
      );
    }
  }

  /**
   * Applies a verified result to the daily and monthly standings of the Lagos day the match was
   * paired. Idempotent for the same result; a corrected result reverses the old one first.
   * A closed period is frozen, so a late correction only changes the periods still open.
   */
  async award(
    matchId: string,
    player1Score: number,
    player2Score: number,
    noContest: boolean,
    now: Date = new Date(),
  ): Promise<
    'awarded' | 'unchanged' | 'not_mobile' | 'period_closed' | 'held'
  > {
    return this.prisma.$transaction(async (tx) => {
      const found = await tx.mobileDailyMatch.findUnique({
        where: { matchId },
        select: { id: true },
      });
      if (!found) {
        return 'not_mobile';
      }
      await tx.$queryRaw`SELECT id FROM mobile_daily_matches WHERE id = ${found.id} FOR UPDATE`;
      const dm = await tx.mobileDailyMatch.findUniqueOrThrow({
        where: { id: found.id },
        select: integritySelect,
      });

      const outcome = checkOutcome(dm);
      if (
        outcome !== (noContest ? 'NO_CONTEST' : 'SCORED') ||
        dm.match.result?.player1Score !== player1Score ||
        dm.match.result?.player2Score !== player2Score
      ) {
        this.logger.warn(`FC Mobile award held for ${matchId}: ${outcome}`);
        return 'held';
      }

      const alreadyAwarded = !!dm.pointsAwardedAt;
      if (
        alreadyAwarded &&
        dm.awardedNoContest === noContest &&
        (noContest ||
          (dm.awardedP1Score === player1Score &&
            dm.awardedP2Score === player2Score))
      ) {
        return 'unchanged';
      }

      const day = todayLagos(dm.pairedAt);
      const openPeriods: Array<{ kind: MobilePrizePeriodKind; start: Date }> =
        [];
      for (const kind of PERIOD_KINDS) {
        const start = periodStartFor(kind, day);
        const period = await tx.mobilePrizePeriod.upsert({
          where: { kind_periodStart: { kind, periodStart: start } },
          create: { kind, periodStart: start },
          update: {},
        });
        // Empty-update upserts need not lock existing rows. Serialize with close.
        const [locked] = await tx.$queryRaw<{ status: MobilePrizeStatus }[]>`
          SELECT status FROM mobile_prize_periods WHERE id = ${period.id} FOR UPDATE`;
        if (locked?.status === MobilePrizeStatus.OPEN) {
          openPeriods.push({ kind, start });
        }
      }
      if (openPeriods.length === 0) {
        this.logger.warn(
          `Prize periods for ${dateKey(day)} are closed; result change for match ${matchId} not applied`,
        );
        return 'period_closed';
      }

      const previous =
        alreadyAwarded &&
        !dm.awardedNoContest &&
        dm.awardedP1Score != null &&
        dm.awardedP2Score != null
          ? { p1: dm.awardedP1Score, p2: dm.awardedP2Score }
          : null;
      for (const { kind, start } of openPeriods) {
        const apply = (userId: string, delta: StandingDelta) =>
          this.applyDelta(tx, userId, kind, start, delta, now);
        if (previous) {
          await apply(
            dm.player1Id,
            standingDelta(previous.p1, previous.p2, -1),
          );
          await apply(
            dm.player2Id,
            standingDelta(previous.p2, previous.p1, -1),
          );
        }
        if (!noContest) {
          await apply(dm.player1Id, standingDelta(player1Score, player2Score));
          await apply(dm.player2Id, standingDelta(player2Score, player1Score));
        }
      }

      await tx.mobileDailyMatch.update({
        where: { id: dm.id },
        data: {
          awardedP1Score: noContest ? null : player1Score,
          awardedP2Score: noContest ? null : player2Score,
          awardedNoContest: noContest,
          pointsAwardedAt: now,
        },
      });
      return 'awarded';
    });
  }

  private async applyDelta(
    tx: Tx,
    userId: string,
    kind: MobilePrizePeriodKind,
    periodStart: Date,
    delta: StandingDelta,
    now: Date,
  ) {
    const lastPointsAt = delta.points !== 0 ? now : undefined;
    await tx.mobileStanding.upsert({
      where: { userId_kind_periodStart: { userId, kind, periodStart } },
      create: {
        userId,
        kind,
        periodStart,
        ...delta,
        lastPointsAt: lastPointsAt ?? null,
      },
      update: {
        points: { increment: delta.points },
        played: { increment: delta.played },
        wins: { increment: delta.wins },
        draws: { increment: delta.draws },
        losses: { increment: delta.losses },
        goalsFor: { increment: delta.goalsFor },
        goalsAgainst: { increment: delta.goalsAgainst },
        ...(lastPointsAt ? { lastPointsAt } : {}),
      },
    });
  }

  /** Only scored mobile matches, from the signed-in player's perspective. */
  async recentMatches(userId: string) {
    const player = {
      select: { profile: { select: { displayName: true } } },
    } as const;
    const matches = await this.prisma.mobileDailyMatch.findMany({
      where: {
        OR: [{ player1Id: userId }, { player2Id: userId }],
        pointsAwardedAt: { not: null },
        awardedNoContest: false,
        awardedP1Score: { not: null },
        awardedP2Score: { not: null },
      },
      orderBy: [{ pairedAt: 'desc' }, { id: 'desc' }],
      take: 5,
      select: {
        matchId: true,
        pairedAt: true,
        player1Id: true,
        awardedP1Score: true,
        awardedP2Score: true,
        match: { select: { player1: player, player2: player } },
      },
    });
    return matches.flatMap((row) => {
      const { awardedP1Score: p1, awardedP2Score: p2 } = row;
      if (p1 == null || p2 == null) return [];
      const first = row.player1Id === userId;
      const opponent = first ? row.match.player2 : row.match.player1;
      const [goalsFor, goalsAgainst] = first ? [p1, p2] : [p2, p1];
      return [
        {
          matchId: row.matchId,
          day: dateKey(todayLagos(row.pairedAt)),
          opponent: opponent.profile?.displayName?.trim() || 'Opponent',
          goalsFor,
          goalsAgainst,
          points: standingDelta(goalsFor, goalsAgainst).points,
        },
      ];
    });
  }

  /** Public daily or monthly board: every player with a result in the period, qualified players marked. */
  async leaderboard(
    kind: MobilePrizePeriodKind,
    periodStartParam?: Date,
    now: Date = new Date(),
  ) {
    const periodStart =
      periodStartParam ?? periodStartFor(kind, todayLagos(now));
    const [period, standings, config, passDays] = await Promise.all([
      this.prisma.mobilePrizePeriod.findUnique({
        where: { kind_periodStart: { kind, periodStart } },
      }),
      this.prisma.mobileStanding.findMany({
        where: { kind, periodStart },
        include: {
          user: {
            select: {
              profile: { select: { displayName: true, avatarUrl: true } },
              gamingPlatformLinks: {
                where: {
                  gameVersion: FC_MOBILE_GAME_VERSION,
                  platform: { in: [...MOBILE_PLATFORMS] },
                },
                select: { platform: true },
                take: 1,
              },
            },
          },
        },
      }),
      this.config.get(),
      this.prizes.passDays(kind, periodStart),
    ]);
    const qualified = this.prizes.qualifiedFrom(
      kind,
      periodStart,
      passDays,
      config.monthlyMinPassDays,
    );
    const closed = period?.status === MobilePrizeStatus.CLOSED;
    const monthly = kind === MobilePrizePeriodKind.MONTH;

    const rows = standings.sort(compareStandings).map((s, i) => ({
      rank: i + 1,
      userId: s.userId,
      displayName: s.user.profile?.displayName ?? null,
      avatarUrl: s.user.profile?.avatarUrl ?? null,
      platform: s.user.gamingPlatformLinks[0]?.platform ?? null,
      points: s.points,
      played: s.played,
      wins: s.wins,
      draws: s.draws,
      losses: s.losses,
      goalsFor: s.goalsFor,
      goalsAgainst: s.goalsAgainst,
      qualified: qualified.has(s.userId),
      passDays: monthly ? (passDays.get(s.userId) ?? 0) : null,
    }));

    return {
      kind,
      periodStart: dateKey(periodStart),
      endsAt: periodEndsAt(kind, periodStart).toISOString(),
      status: period?.status ?? MobilePrizeStatus.OPEN,
      passDaysRequired: monthly
        ? passDaysRequired(config.monthlyMinPassDays, periodStart)
        : null,
      qualifiedCount: qualified.size,
      prizes: closed ? [] : prizesFor(kind, config),
      payouts: closed
        ? ((period?.payouts ?? []) as unknown as PlannedPayout[])
        : [],
      rows,
    };
  }

  async listPeriods(kind: MobilePrizePeriodKind, limit = 12) {
    const periods = await this.prisma.mobilePrizePeriod.findMany({
      where: { kind },
      orderBy: { periodStart: 'desc' },
      take: limit,
      select: {
        id: true,
        kind: true,
        periodStart: true,
        status: true,
        prizePoolCoins: true,
        closedAt: true,
      },
    });
    return periods.map((p) => ({ ...p, periodStart: dateKey(p.periodStart) }));
  }
}

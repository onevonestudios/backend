import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '../database/prisma.service';
import {
  LeagueStatus,
  MatchStatus,
  PromotionType,
  ResultStatus,
  SeasonPeriodStatus,
  SeasonStatus,
  SkillTier,
  TierType,
} from '@prisma/client';
import {
  formatEligibilityLabel,
  formatEligibilitySummary,
  tierTypeLabels,
} from './season-eligibility-messages';
import {
  PromotionRelegationProcessedEvent,
  PromotionRelegationEligibilityPayload,
} from '../common/events';
import { AchievementsService } from '../achievements/achievements.service';
import { StatisticsRecalculationService } from '../statistics/statistics-recalculation.service';
import { RankingService } from '../ranking/ranking.service';
import { PromotionalCardsService } from '../promotional-cards/promotional-cards.service';
import { CoinService } from '../coins/coin.service';
import { CoinCompetitionType } from '@prisma/client';
import {
  isElitePremierLeague,
  isIntermediateAcademyFloor,
  resolveLeagueTierType,
} from '../promotional-cards/promotional-cards.utils';

const TIER_TYPE_ORDER: TierType[] = ['ACADEMY', 'REGIONAL', 'CONFERENCE', 'PREMIER'];
const SKILL_TIER_ORDER: SkillTier[] = ['BEGINNER', 'INTERMEDIATE', 'ADVANCED', 'ELITE'];

type LadderEligibility = {
  skillTier: SkillTier;
  allowedTierTypes: TierType[];
};

const TIER_LABELS: Record<SkillTier, string> = {
  ELITE: 'Elite',
  ADVANCED: 'Advanced',
  INTERMEDIATE: 'Intermediate',
  BEGINNER: 'Beginner',
};

const TYPE_LABELS: Record<TierType, string> = {
  PREMIER: 'Premier',
  CONFERENCE: 'Conference',
  REGIONAL: 'Regional',
  ACADEMY: 'Academy',
  LEAGUE: 'Champions League',
};

/** One step down the skill ladder; BEGINNER stays BEGINNER. */
function prevSkillTier(current: SkillTier): SkillTier {
  const i = SKILL_TIER_ORDER.indexOf(current);
  return i > 0 ? SKILL_TIER_ORDER[i - 1]! : current;
}

/** One step up the skill ladder; ELITE stays ELITE. */
function nextSkillTier(current: SkillTier): SkillTier {
  const i = SKILL_TIER_ORDER.indexOf(current);
  return i < SKILL_TIER_ORDER.length - 1 ? SKILL_TIER_ORDER[i + 1]! : current;
}

function nextTierType(current: TierType): TierType {
  const i = TIER_TYPE_ORDER.indexOf(current);
  return i < TIER_TYPE_ORDER.length - 1 ? TIER_TYPE_ORDER[i + 1]! : current;
}

function prevTierType(current: TierType): TierType | null {
  const i = TIER_TYPE_ORDER.indexOf(current);
  return i > 0 ? TIER_TYPE_ORDER[i - 1]! : null;
}

/** Division types at or below `current` on the ladder (e.g. ACADEMY only for Academy league). */
function sameOrLowerTierTypes(current: TierType): TierType[] {
  const i = TIER_TYPE_ORDER.indexOf(current);
  return i >= 0 ? TIER_TYPE_ORDER.slice(0, i + 1) : [current];
}

export function getPromotionEligibility(
  currentSkillTier: SkillTier,
  currentTierType: TierType,
): LadderEligibility {
  if (currentTierType === 'PREMIER') {
    if (currentSkillTier === 'ELITE') {
      return {
        skillTier: currentSkillTier,
        allowedTierTypes: ['PREMIER'],
      };
    }

    return {
      skillTier: nextSkillTier(currentSkillTier),
      allowedTierTypes: ['ACADEMY'],
    };
  }

  return {
    skillTier: currentSkillTier,
    allowedTierTypes: [nextTierType(currentTierType)],
  };
}

export function getRelegationEligibility(
  currentSkillTier: SkillTier,
  currentTierType: TierType,
): LadderEligibility {
  if (currentTierType === 'ACADEMY') {
    if (currentSkillTier === 'BEGINNER') {
      return {
        skillTier: currentSkillTier,
        allowedTierTypes: ['ACADEMY'],
      };
    }

    return {
      skillTier: prevSkillTier(currentSkillTier),
      allowedTierTypes: ['PREMIER'],
    };
  }

  return {
    skillTier: currentSkillTier,
    allowedTierTypes: [prevTierType(currentTierType) ?? 'PREMIER'],
  };
}

export function buildTargetDescriptionFromEligibility(
  eligibility: LadderEligibility,
): string {
  const tierLabel = TIER_LABELS[eligibility.skillTier] ?? eligibility.skillTier;
  const firstAllowedType = eligibility.allowedTierTypes[0];

  if (!firstAllowedType) {
    return `Eligible for ${tierLabel}`;
  }

  return `Eligible for ${tierLabel} ${TYPE_LABELS[firstAllowedType] ?? firstAllowedType}`;
}

export function getPromotionHistoryTargetDescription(
  type: PromotionType,
  currentSkillTier: SkillTier,
  currentTierType: TierType,
): string {
  const eligibility =
    type === PromotionType.PROMOTION
      ? getPromotionEligibility(currentSkillTier, currentTierType)
      : getRelegationEligibility(currentSkillTier, currentTierType);

  return buildTargetDescriptionFromEligibility(eligibility);
}

function buildCurrentPlacementLabel(
  currentSkillTier: SkillTier | undefined,
  currentTierType: TierType | null,
  fallbackLeagueName: string,
): string {
  if (currentSkillTier && currentTierType) {
    return buildTargetDescriptionFromEligibility({
      skillTier: currentSkillTier,
      allowedTierTypes: [currentTierType],
    }).replace(/^Eligible for /, '');
  }

  return fallbackLeagueName;
}

export function shouldSyncRankPointsToEligibilityTier(
  currentSkillTier: SkillTier | null | undefined,
  targetSkillTier: SkillTier,
): boolean {
  return currentSkillTier == null || currentSkillTier !== targetSkillTier;
}

@Injectable()
export class PromotionRelegationService {
  constructor(
    private prisma: PrismaService,
    private eventEmitter: EventEmitter2,
    private readonly achievementsService: AchievementsService,
    private readonly statisticsRecalculationService: StatisticsRecalculationService,
    private readonly rankingService: RankingService,
    private readonly promotionalCardsService: PromotionalCardsService,
    private readonly coins: CoinService,
  ) {}

  private async backfillUserEligibilityForSeason(
    userId: string,
    forSeasonId: string,
  ) {
    const targetSeason = await this.prisma.season.findUnique({
      where: { id: forSeasonId },
      select: { id: true, year: true, quarter: true },
    });
    if (!targetSeason) {
      return null;
    }

    const previousSeason = await this.prisma.season.findFirst({
      where: {
        OR: [
          { year: { lt: targetSeason.year } },
          {
            year: targetSeason.year,
            quarter: { lt: targetSeason.quarter },
          },
        ],
      },
      orderBy: [{ year: 'desc' }, { quarter: 'desc' }],
      select: { id: true },
    });
    if (!previousSeason) {
      return null;
    }

    const league = await this.prisma.league.findFirst({
      where: {
        seasonId: previousSeason.id,
        status: LeagueStatus.COMPLETED,
        playerStatistics: {
          some: { userId },
        },
      },
      select: {
        name: true,
        tierType: true,
        tiers: true,
        division: { select: { name: true, order: true } },
        seasonTier: {
          select: {
            tier: true,
          },
        },
        playerStatistics: {
          select: {
            userId: true,
          },
          orderBy: [
            { points: 'desc' },
            { goalsFor: 'desc' },
            { goalsAgainst: 'asc' },
          ],
        },
      },
    });

    const leagueTierType = league
      ? resolveLeagueTierType(
          league.tierType,
          league.division?.name,
          league.name,
          league.division?.order,
        )
      : null;
    const leagueSkillTier = league?.seasonTier?.tier ?? (league?.tiers?.[0] as SkillTier | undefined);
    const statistics = league?.playerStatistics ?? [];

    if (!leagueTierType || !leagueSkillTier || statistics.length <= 5) {
      return null;
    }

    const top3 = statistics.slice(0, 3).map((stat) => stat.userId);
    const bottom3 = statistics.slice(-3).map((stat) => stat.userId);
    const middle = statistics.slice(3, -3).map((stat) => stat.userId);

    let eligibility: LadderEligibility | null = null;
    if (top3.includes(userId)) {
      eligibility = getPromotionEligibility(leagueSkillTier, leagueTierType);
    } else if (bottom3.includes(userId)) {
      eligibility = getRelegationEligibility(leagueSkillTier, leagueTierType);
    } else if (middle.includes(userId)) {
      eligibility = {
        skillTier: leagueSkillTier,
        allowedTierTypes: [leagueTierType],
      };
    }

    if (!eligibility) {
      return null;
    }

    return this.prisma.seasonEligibility.upsert({
      where: {
        userId_forSeasonId: { userId, forSeasonId },
      },
      create: {
        userId,
        forSeasonId,
        skillTier: eligibility.skillTier,
        allowedTierTypes: eligibility.allowedTierTypes,
      },
      update: {
        skillTier: eligibility.skillTier,
        allowedTierTypes: eligibility.allowedTierTypes,
      },
    });
  }

  private async getNextSeasonId(currentSeasonId: string | null): Promise<string | null> {
    if (!currentSeasonId) return null;
    const current = await this.prisma.season.findUnique({
      where: { id: currentSeasonId },
      select: { year: true, quarter: true },
    });
    if (!current) return null;
    const next = await this.prisma.season.findFirst({
      where: {
        OR: [
          { year: { gt: current.year } },
          { year: current.year, quarter: { gt: current.quarter } },
        ],
      },
      orderBy: [{ year: 'asc' }, { quarter: 'asc' }],
      select: { id: true },
    });
    return next?.id ?? null;
  }

  /**
   * Default (no forSeasonId): latest ACTIVE season — same as GET /leagues when seasonId is omitted.
   * With forSeasonId: that season (e.g. DRAFT league viewed directly).
   */
  private async resolveRegistrationSeason(forSeasonId?: string) {
    if (forSeasonId) {
      return this.prisma.season.findUnique({
        where: { id: forSeasonId },
        select: { id: true, name: true },
      });
    }
    return this.prisma.season.findFirst({
      where: { status: SeasonPeriodStatus.ACTIVE },
      orderBy: [{ year: 'desc' }, { quarter: 'desc' }],
      select: { id: true, name: true },
    });
  }

  async processSeasonEnd(
    seasonId: string,
    options?: { reprocess?: boolean },
  ): Promise<{
    message: string;
    promotions: number;
    relegations: number;
    reprocessed?: boolean;
  }> {
    const reprocess = options?.reprocess === true;

    const season = await this.prisma.leagueSeason.findUnique({
      where: { id: seasonId },
      include: {
        league: {
          include: {
            seasonTier: true,
            division: { select: { name: true, order: true } },
          },
        },
        playerStatistics: {
          include: {
            user: true,
          },
          orderBy: [
            { points: 'desc' },
            { goalsFor: 'desc' },
            { goalsAgainst: 'asc' },
          ],
        },
      },
    });

    if (!season) {
      throw new NotFoundException('Season not found');
    }

    if (reprocess) {
      if (season.status !== SeasonStatus.COMPLETED) {
        throw new BadRequestException(
          'Reprocess is only allowed after the season has been completed once. Finish processing season end first.',
        );
      }
      await this.prisma.promotionHistory.deleteMany({ where: { seasonId } });
      await this.promotionalCardsService.deleteRemintableEarnedCardsForLeagueSeason(seasonId);
    } else {
      if (season.status === SeasonStatus.COMPLETED) {
        throw new BadRequestException(
          'This season is already completed. Pass ?reprocess=true to re-run promotion/relegation and card minting.',
        );
      }

      if (season.status !== SeasonStatus.IN_PROGRESS) {
        if (season.league?.status === LeagueStatus.IN_PROGRESS) {
          await this.prisma.leagueSeason.update({
            where: { id: seasonId },
            data: { status: SeasonStatus.IN_PROGRESS },
          });
        } else {
          throw new BadRequestException('Season is not in progress');
        }
      }

      const totalMatches = await this.prisma.match.count({ where: { seasonId } });
      const matchesReady = await this.prisma.match.count({
        where: {
          seasonId,
          status: MatchStatus.COMPLETED,
          result: {
            status: { in: [ResultStatus.CONFIRMED, ResultStatus.ADMIN_OVERRIDE] },
          },
        },
      });
      if (totalMatches !== matchesReady) {
        const pending = totalMatches - matchesReady;
        throw new BadRequestException(
          `Cannot process season end: ${pending} match(es) are not completed with a confirmed result. All matches must be completed and have results confirmed before processing.`,
        );
      }

      // Rebuild season standings from finalized match results before calculating
      // promotion/relegation outcomes so single-league standings and season-end
      // placement always use the same DB source of truth.
      await this.statisticsRecalculationService.recalculateSeasonStatistics(seasonId);

      await this.prisma.leagueSeason.update({
        where: { id: seasonId },
        data: { status: SeasonStatus.COMPLETED },
      });

      await this.prisma.league.update({
        where: { id: season.leagueId },
        data: { status: LeagueStatus.COMPLETED },
      });
    }

    const league = season.league;
    const statistics = await this.prisma.playerStatistics.findMany({
      where: {
        leagueId: league.id,
        seasonId,
      },
      include: {
        user: true,
      },
      orderBy: [
        { points: 'desc' },
        { goalsFor: 'desc' },
        { goalsAgainst: 'asc' },
      ],
    });
    const n = statistics.length;

    const grandPrizeCoins =
      league.grandPrizeCoinsAtCreation ?? league.seasonTier?.grandPrizeCoins ?? 0;
    if (!reprocess && grandPrizeCoins > 0 && n > 0) {
      const winnerId = statistics[0]!.userId;
      await this.coins.creditPrize(
        winnerId,
        grandPrizeCoins,
        { competitionType: CoinCompetitionType.LEAGUE, competitionId: league.id },
        { referenceType: 'LeagueSeasonPrize', referenceId: seasonId },
      );
      await this.coins.releaseSurplus(
        { competitionType: CoinCompetitionType.LEAGUE, competitionId: league.id },
        { referenceType: 'LeagueSeasonSurplus', referenceId: seasonId },
      );
    }

    const top3 = n >= 3 ? statistics.slice(0, 3) : [];
    const bottom3Raw = n >= 3 ? statistics.slice(-3) : [];
    const top3UserIds = new Set(top3.map((s) => s.userId));
    /** Bottom 3 excluding anyone also in top 3 (small leagues where sets overlap). */
    const bottom3ForRelegation = bottom3Raw.filter((s) => !top3UserIds.has(s.userId));
    const middle = statistics.slice(3, -3);

    const currentTopLevelSeasonId = league.seasonId ?? league.seasonTier?.seasonId ?? null;
    const forSeasonId = await this.getNextSeasonId(currentTopLevelSeasonId);
    const leagueTierType = resolveLeagueTierType(
      league.tierType,
      league.division?.name,
      league.name,
      league.division?.order,
    );
    const leagueSkillTier = league.seasonTier?.tier ?? (league.tiers?.[0] as SkillTier | undefined);

    const nextSeasonMeta = forSeasonId
      ? await this.prisma.season.findUnique({
          where: { id: forSeasonId },
          select: { id: true, name: true },
        })
      : null;

    const toEligPayload = (
      skillTier: SkillTier,
      allowedTierTypes: TierType[],
    ): PromotionRelegationEligibilityPayload | null => {
      if (!nextSeasonMeta) {
        return null;
      }
      return {
        forSeasonId: nextSeasonMeta.id,
        forSeasonName: nextSeasonMeta.name,
        skillTier,
        allowedTierTypes,
      };
    };

    const elitePremier =
      leagueSkillTier != null &&
      leagueTierType != null &&
      isElitePremierLeague(leagueSkillTier, leagueTierType);
    const intermediateAcademy =
      leagueSkillTier != null &&
      leagueTierType != null &&
      isIntermediateAcademyFloor(leagueSkillTier, leagueTierType);

    let promotionsCount = 0;
    let relegationsCount = 0;

    // One row per (user, forSeasonId). Upsert keeps eligibility aligned with season-end placement;
    // rank points sync when skill tier changes.
    const mergeEligibility = async (
      userId: string,
      currentSkillTier: SkillTier | null | undefined,
      skillTier: SkillTier,
      allowedTierTypes: TierType[],
    ) => {
      if (forSeasonId != null) {
        await this.prisma.seasonEligibility.upsert({
          where: { userId_forSeasonId: { userId, forSeasonId } },
          create: { userId, forSeasonId, skillTier, allowedTierTypes },
          update: { skillTier, allowedTierTypes },
        });
      }
      if (shouldSyncRankPointsToEligibilityTier(currentSkillTier, skillTier)) {
        await this.rankingService.setUserRankPoints(userId, { skillTier });
        return;
      }

      await this.prisma.user.update({
        where: { id: userId },
        data: { skillTier },
      });
    };

    if (leagueTierType != null && leagueSkillTier != null) {
      for (const stat of top3) {
        const promotionEligibility = getPromotionEligibility(leagueSkillTier, leagueTierType);
        await mergeEligibility(
          stat.userId,
          stat.user.skillTier,
          promotionEligibility.skillTier,
          promotionEligibility.allowedTierTypes,
        );
        if (!elitePremier) {
          await this.processPromotion(
            stat.userId,
            season.leagueId,
            seasonId,
            toEligPayload(
              promotionEligibility.skillTier,
              promotionEligibility.allowedTierTypes,
            ),
          );
          promotionsCount += 1;
        }
      }

      for (const stat of bottom3Raw) {
        if (top3UserIds.has(stat.userId)) {
          continue;
        }
        if (intermediateAcademy) {
          const allowedTierTypes = sameOrLowerTierTypes(leagueTierType);
          await mergeEligibility(stat.userId, stat.user.skillTier, leagueSkillTier, allowedTierTypes);
          continue;
        }
        const skillTier =
          leagueTierType === 'ACADEMY' ? prevSkillTier(leagueSkillTier) : leagueSkillTier;
        const prevType = prevTierType(leagueTierType);
        const allowedTierTypes: TierType[] =
          leagueTierType === 'ACADEMY' ? ['PREMIER'] : prevType != null ? [prevType] : ['PREMIER'];
        await mergeEligibility(stat.userId, stat.user.skillTier, skillTier, allowedTierTypes);
        await this.processRelegation(
          stat.userId,
          season.leagueId,
          seasonId,
          toEligPayload(skillTier, allowedTierTypes),
        );
        relegationsCount += 1;
      }

      for (const stat of middle) {
        await mergeEligibility(
          stat.userId,
          stat.user.skillTier,
          leagueSkillTier,
          [leagueTierType],
        );
      }
    }

    if (leagueTierType != null && leagueSkillTier != null) {
      const promotedUserIdsForCards = elitePremier ? [] : top3.map((s) => s.userId);

      await this.promotionalCardsService.mintPromotionDestinationCardsForSeasonEnd({
        leagueSeasonId: seasonId,
        leagueId: league.id,
        leagueTierType,
        leagueSkillTier,
        promotedUserIds: promotedUserIdsForCards,
        forSeasonId,
      });

      if (n >= 4) {
        await this.promotionalCardsService.mintChampionsQualifierCardsForSeasonEnd({
          leagueSeasonId: seasonId,
          leagueId: league.id,
          leagueSkillTier,
          leagueTierType,
          top4UserIds: statistics.slice(0, 4).map((s) => s.userId),
          forSeasonId,
        });
      }
    }

    return {
      message: reprocess
        ? 'Season end reprocessed successfully (history replayed; remintable cards refreshed)'
        : 'Season end processed successfully',
      promotions: promotionsCount,
      relegations: relegationsCount,
      reprocessed: reprocess,
    };
  }

  async processSeasonEndBulk(seasonIds: string[]): Promise<{
    processed: number;
    failed: number;
    results: Array<{
      seasonId: string;
      success: boolean;
      message?: string;
      promotions?: number;
      relegations?: number;
      error?: string;
    }>;
  }> {
    const results: Array<{
      seasonId: string;
      success: boolean;
      message?: string;
      promotions?: number;
      relegations?: number;
      error?: string;
    }> = [];

    for (const seasonId of seasonIds) {
      try {
        const data = await this.processSeasonEnd(seasonId);
        results.push({
          seasonId,
          success: true,
          message: data.message,
          promotions: data.promotions,
          relegations: data.relegations,
        });
      } catch (err: unknown) {
        const errorMessage =
          err instanceof Error ? err.message : typeof err === 'string' ? err : 'Unknown error';
        results.push({
          seasonId,
          success: false,
          error: errorMessage,
        });
      }
    }

    const processed = results.filter((r) => r.success).length;
    const failed = results.filter((r) => !r.success).length;
    return { processed, failed, results };
  }

  private async processPromotion(
    userId: string,
    currentLeagueId: string,
    seasonId: string,
    eligibility: PromotionRelegationEligibilityPayload | null = null,
  ) {
    await this.prisma.promotionHistory.create({
      data: {
        userId,
        fromLeagueId: currentLeagueId,
        toLeagueId: currentLeagueId,
        seasonId,
        type: PromotionType.PROMOTION,
      },
    });

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { profile: true },
    });
    const league = await this.prisma.league.findUnique({
      where: { id: currentLeagueId },
      select: {
        name: true,
        seasonTier: { select: { tier: true } },
        tierType: true,
        division: { select: { name: true, order: true } },
        tiers: true,
      },
    });
    if (user && league) {
      const currentSkillTier =
        league.seasonTier?.tier ?? (league.tiers?.[0] as SkillTier | undefined);
      const currentTierType = resolveLeagueTierType(
        league.tierType,
        league.division?.name,
        league.name,
        league.division?.order,
      );
      const promotionEligibility =
        currentSkillTier && currentTierType
          ? getPromotionEligibility(currentSkillTier, currentTierType)
          : null;
      const nextPlacementLabel =
        promotionEligibility
          ? formatEligibilityLabel(
              promotionEligibility.skillTier,
              promotionEligibility.allowedTierTypes,
            )
          : null;
      this.eventEmitter.emit(
        'promotion.relegation.processed',
        new PromotionRelegationProcessedEvent(
          userId,
          user.email ?? '',
          'promotion',
          league.name,
          buildCurrentPlacementLabel(currentSkillTier, currentTierType, league.name),
          eligibility,
          nextPlacementLabel,
        ),
      );
    }

    await this.achievementsService.evaluate(userId);
  }

  private async processRelegation(
    userId: string,
    currentLeagueId: string,
    seasonId: string,
    eligibility: PromotionRelegationEligibilityPayload | null = null,
  ) {
    await this.prisma.promotionHistory.create({
      data: {
        userId,
        fromLeagueId: currentLeagueId,
        toLeagueId: currentLeagueId,
        seasonId,
        type: PromotionType.RELEGATION,
      },
    });

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { profile: true },
    });
    const league = await this.prisma.league.findUnique({
      where: { id: currentLeagueId },
      select: {
        name: true,
        seasonTier: { select: { tier: true } },
        tierType: true,
        division: { select: { name: true, order: true } },
        tiers: true,
      },
    });
    if (user && league) {
      const currentSkillTier =
        league.seasonTier?.tier ?? (league.tiers?.[0] as SkillTier | undefined);
      const currentTierType = resolveLeagueTierType(
        league.tierType,
        league.division?.name,
        league.name,
        league.division?.order,
      );
      const relegationEligibility =
        currentSkillTier && currentTierType
          ? getRelegationEligibility(currentSkillTier, currentTierType)
          : null;
      const nextPlacementLabel =
        relegationEligibility
          ? formatEligibilityLabel(
              relegationEligibility.skillTier,
              relegationEligibility.allowedTierTypes,
            )
          : null;
      this.eventEmitter.emit(
        'promotion.relegation.processed',
        new PromotionRelegationProcessedEvent(
          userId,
          user.email ?? '',
          'relegation',
          league.name,
          buildCurrentPlacementLabel(currentSkillTier, currentTierType, league.name),
          eligibility,
          nextPlacementLabel,
        ),
      );
    }
  }

  /**
   * Eligibility for league registration for a top-level season.
   * `forSeasonId` optional: defaults to earliest DRAFT season, else latest ACTIVE.
   * `restricted` is true when a promotion/relegation row exists for that season.
   */
  async getMyEligibility(
    userId: string,
    forSeasonId?: string,
  ): Promise<{
    seasonId: string;
    seasonName: string;
    restricted: boolean;
    skillTier?: SkillTier;
    allowedTierTypes?: TierType[];
    label: string;
    summary: string;
    eligibleDivisionLabels?: string[];
  } | null> {
    const season = await this.resolveRegistrationSeason(forSeasonId);
    if (!season) {
      return null;
    }

    const eligibility = await this.prisma.seasonEligibility.findUnique({
      where: {
        userId_forSeasonId: { userId, forSeasonId: season.id },
      },
    });
    const resolvedEligibility =
      eligibility ?? (await this.backfillUserEligibilityForSeason(userId, season.id));

    if (!resolvedEligibility) {
      return {
        seasonId: season.id,
        seasonName: season.name,
        restricted: false,
        label: 'Open ladder',
        summary:
          'You may register for any division that matches your skill tier for this season.',
      };
    }

    return {
      seasonId: season.id,
      seasonName: season.name,
      restricted: true,
      skillTier: resolvedEligibility.skillTier,
      allowedTierTypes: resolvedEligibility.allowedTierTypes,
      label: formatEligibilityLabel(
        resolvedEligibility.skillTier,
        resolvedEligibility.allowedTierTypes,
      ),
      summary: formatEligibilitySummary(
        resolvedEligibility.skillTier,
        resolvedEligibility.allowedTierTypes,
      ),
      eligibleDivisionLabels: tierTypeLabels(resolvedEligibility.allowedTierTypes),
    };
  }

  async getPromotionHistory(filters: {
    userId?: string;
    /** LeagueSeason id (per-league season row) */
    seasonId?: string;
    /** Top-level competitive Season id — all promotion rows whose league belongs to this season */
    topLevelSeasonId?: string;
    type?: 'PROMOTION' | 'RELEGATION';
    leagueId?: string;
    dateFrom?: string;
    dateTo?: string;
    playerSearch?: string;
    page?: number;
    limit?: number;
  } = {}) {
    const where: any = {};
    if (filters.userId) where.userId = filters.userId;
    if (filters.seasonId) {
      where.seasonId = filters.seasonId;
    } else if (filters.topLevelSeasonId) {
      where.season = {
        league: {
          seasonId: filters.topLevelSeasonId,
        },
      };
    }
    if (filters.type) where.type = filters.type;
    if (filters.leagueId) {
      where.OR = [
        { fromLeagueId: filters.leagueId },
        { toLeagueId: filters.leagueId },
      ];
    }
    if (filters.dateFrom || filters.dateTo) {
      where.createdAt = {};
      if (filters.dateFrom) where.createdAt.gte = new Date(filters.dateFrom);
      if (filters.dateTo) {
        const d = new Date(filters.dateTo);
        d.setUTCHours(23, 59, 59, 999);
        where.createdAt.lte = d;
      }
    }
    if (filters.playerSearch && filters.playerSearch.trim()) {
      const search = filters.playerSearch.trim().toLowerCase();
      const users = await this.prisma.user.findMany({
        where: {
          OR: [
            { email: { contains: search, mode: 'insensitive' } },
            { profile: { displayName: { contains: search, mode: 'insensitive' } } },
          ],
        },
        select: { id: true },
      });
      where.userId = { in: users.map((u) => u.id) };
    }

    const page = Math.max(1, filters.page ?? 1);
    const limit = Math.min(100, Math.max(1, filters.limit ?? 20));
    const skip = (page - 1) * limit;

    const [total, history] = await Promise.all([
      this.prisma.promotionHistory.count({ where }),
      this.prisma.promotionHistory.findMany({
        where,
        include: {
          user: {
            include: {
              profile: true,
            },
          },
          fromLeague: {
            include: {
              seasonTier: true,
              division: { select: { name: true, order: true } },
            },
          },
          toLeague: true,
          season: true,
        },
        orderBy: {
          createdAt: 'desc',
        },
        skip,
        take: limit,
      }),
    ]);

    const mapped = history.map((h) => {
      const entry = { ...h } as typeof h & { targetDescription?: string };
      if (h.type === 'RELEGATION' && h.fromLeagueId === h.toLeagueId && h.fromLeague) {
        const league = h.fromLeague as typeof h.fromLeague & {
          seasonTier?: { tier: SkillTier };
          tierType?: TierType;
          division?: { name: string; order: number };
        };
        const tier = league.seasonTier?.tier ?? (league.tiers?.[0] as SkillTier | undefined);
        const tierType = resolveLeagueTierType(
          league.tierType,
          league.division?.name,
          league.name,
          league.division?.order,
        );
        if (tier != null && tierType != null) {
          entry.targetDescription = getPromotionHistoryTargetDescription(
            PromotionType.RELEGATION,
            tier,
            tierType,
          );
        }
      }
      if (h.type === 'PROMOTION' && h.fromLeagueId === h.toLeagueId && h.fromLeague) {
        const league = h.fromLeague as typeof h.fromLeague & {
          seasonTier?: { tier: SkillTier };
          tierType?: TierType;
          division?: { name: string; order: number };
        };
        const tier = league.seasonTier?.tier ?? (league.tiers?.[0] as SkillTier | undefined);
        const tierType = resolveLeagueTierType(
          league.tierType,
          league.division?.name,
          league.name,
          league.division?.order,
        );
        if (tier != null && tierType != null) {
          entry.targetDescription = getPromotionHistoryTargetDescription(
            PromotionType.PROMOTION,
            tier,
            tierType,
          );
        }
      }
      return entry;
    });

    return {
      items: mapped,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }
}


import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '../database/prisma.service';
import { LeagueStatus, MatchStatus, PromotionType, ResultStatus, SeasonStatus, SkillTier, TierType } from '@prisma/client';
import { PromotionRelegationProcessedEvent } from '../common/events';
import { AchievementsService } from '../achievements/achievements.service';

const TIER_TYPE_ORDER: TierType[] = ['ACADEMY', 'REGIONAL', 'CONFERENCE', 'PREMIER'];
const SKILL_TIER_ORDER: SkillTier[] = ['BEGINNER', 'INTERMEDIATE', 'ADVANCED', 'ELITE'];

function nextTierType(current: TierType): TierType {
  const i = TIER_TYPE_ORDER.indexOf(current);
  return i < TIER_TYPE_ORDER.length - 1 ? TIER_TYPE_ORDER[i + 1]! : current;
}

function prevTierType(current: TierType): TierType | null {
  const i = TIER_TYPE_ORDER.indexOf(current);
  return i > 0 ? TIER_TYPE_ORDER[i - 1]! : null;
}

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

function sameOrLowerTierTypes(current: TierType): TierType[] {
  const i = TIER_TYPE_ORDER.indexOf(current);
  return TIER_TYPE_ORDER.slice(0, i + 1);
}

function nextSkillTier(current: SkillTier): SkillTier {
  const i = SKILL_TIER_ORDER.indexOf(current);
  return i < SKILL_TIER_ORDER.length - 1 ? SKILL_TIER_ORDER[i + 1]! : current;
}

function prevSkillTier(current: SkillTier): SkillTier {
  const i = SKILL_TIER_ORDER.indexOf(current);
  return i > 0 ? SKILL_TIER_ORDER[i - 1]! : current;
}

@Injectable()
export class PromotionRelegationService {
  constructor(
    private prisma: PrismaService,
    private eventEmitter: EventEmitter2,
    private readonly achievementsService: AchievementsService,
  ) {}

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

  async processSeasonEnd(seasonId: string) {
    const season = await this.prisma.leagueSeason.findUnique({
      where: { id: seasonId },
      include: {
        league: {
          include: {
            seasonTier: true,
            division: { select: { name: true } },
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

    await this.prisma.leagueSeason.update({
      where: { id: seasonId },
      data: { status: SeasonStatus.COMPLETED },
    });

    const league = season.league;
    await this.prisma.league.update({
      where: { id: league.id },
      data: { status: LeagueStatus.COMPLETED },
    });
    const statistics = season.playerStatistics;
    const top3 = statistics.slice(0, 3);
    const bottom3 = statistics.slice(-3);
    const middle = statistics.slice(3, -3);

    // Need more than 5 players so top 3 and bottom 3 are distinct; otherwise no promotion/relegation
    const applyPromotionRelegation = statistics.length > 5;

    const forSeasonId = await this.getNextSeasonId(league.seasonId ?? null);
    const leagueTierType =
      league.tierType ?? tierTypeFromDivisionName(league.division?.name);
    const leagueSkillTier = league.seasonTier?.tier ?? (league.tiers?.[0] as SkillTier | undefined);

    if (applyPromotionRelegation && leagueTierType != null && leagueSkillTier != null && forSeasonId != null) {
      const mergeEligibility = async (
        userId: string,
        skillTier: SkillTier,
        allowedTierTypes: TierType[],
      ) => {
        const existing = await this.prisma.seasonEligibility.findUnique({
          where: { userId_forSeasonId: { userId, forSeasonId } },
        });
        if (existing) {
          if (existing.skillTier !== skillTier) return;
          const merged = [...new Set([...existing.allowedTierTypes, ...allowedTierTypes])];
          await this.prisma.seasonEligibility.update({
            where: { userId_forSeasonId: { userId, forSeasonId } },
            data: { allowedTierTypes: merged },
          });
        } else {
          await this.prisma.seasonEligibility.create({
            data: { userId, forSeasonId, skillTier, allowedTierTypes },
          });
        }
      };

      for (const stat of top3) {
        if (leagueTierType === 'PREMIER') {
          await mergeEligibility(stat.userId, leagueSkillTier, ['PREMIER']);
        } else {
          await mergeEligibility(stat.userId, leagueSkillTier, [nextTierType(leagueTierType)]);
        }
        await this.processPromotion(stat.userId, season.leagueId, seasonId);
      }

      for (const stat of bottom3) {
        const skillTier =
          leagueTierType === 'ACADEMY'
            ? prevSkillTier(leagueSkillTier)
            : leagueSkillTier;
        const prevType = prevTierType(leagueTierType);
        const allowedTierTypes: TierType[] =
          leagueTierType === 'ACADEMY' ? ['PREMIER'] : prevType != null ? [prevType] : ['PREMIER'];
        await mergeEligibility(stat.userId, skillTier, allowedTierTypes);
        await this.processRelegation(stat.userId, season.leagueId, seasonId);
      }

      for (const stat of middle) {
        const allowedTierTypes = sameOrLowerTierTypes(leagueTierType);
        await mergeEligibility(stat.userId, leagueSkillTier, allowedTierTypes);
      }
    } else if (applyPromotionRelegation) {
      for (const stat of top3) {
        await this.processPromotion(stat.userId, season.leagueId, seasonId);
      }
      for (const stat of bottom3) {
        await this.processRelegation(stat.userId, season.leagueId, seasonId);
      }
    }

    return {
      message: 'Season end processed successfully',
      promotions: applyPromotionRelegation ? top3.length : 0,
      relegations: applyPromotionRelegation ? bottom3.length : 0,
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

  private async processPromotion(userId: string, currentLeagueId: string, seasonId: string) {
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
      select: { name: true },
    });
    if (user && league) {
      this.eventEmitter.emit(
        'promotion.relegation.processed',
        new PromotionRelegationProcessedEvent(
          userId,
          user.email ?? '',
          'promotion',
          league.name,
        ),
      );
    }

    await this.achievementsService.evaluate(userId);
  }

  private async processRelegation(userId: string, currentLeagueId: string, seasonId: string) {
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
      select: { name: true },
    });
    if (user && league) {
      this.eventEmitter.emit(
        'promotion.relegation.processed',
        new PromotionRelegationProcessedEvent(
          userId,
          user.email ?? '',
          'relegation',
          league.name,
        ),
      );
    }
  }

  /**
   * Get current user's season eligibility for the active (next) season.
   * Returns null if no active season or no eligibility record.
   */
  async getMyEligibility(userId: string): Promise<{
    seasonId: string;
    seasonName: string;
    skillTier: SkillTier;
    allowedTierTypes: TierType[];
    label: string;
  } | null> {
    const activeSeason = await this.prisma.season.findFirst({
      where: { status: 'ACTIVE' },
      orderBy: [{ startDate: 'desc' }],
      select: { id: true, name: true },
    });

    if (!activeSeason) return null;

    const eligibility = await this.prisma.seasonEligibility.findUnique({
      where: {
        userId_forSeasonId: { userId, forSeasonId: activeSeason.id },
      },
    });

    if (!eligibility) return null;

    const TIER_LABELS: Record<string, string> = {
      ELITE: 'Elite',
      ADVANCED: 'Advanced',
      INTERMEDIATE: 'Intermediate',
      BEGINNER: 'Beginner',
    };
    const TYPE_LABELS: Record<string, string> = {
      PREMIER: 'Premier',
      CONFERENCE: 'Conference',
      REGIONAL: 'Regional',
      ACADEMY: 'Academy',
    };

    const tierLabel = TIER_LABELS[eligibility.skillTier] ?? eligibility.skillTier;
    const types = eligibility.allowedTierTypes
      .map((t) => TYPE_LABELS[t] ?? t)
      .filter(Boolean);
    const label = types.length > 0 ? `${tierLabel} ${types[0]}` : tierLabel;

    return {
      seasonId: activeSeason.id,
      seasonName: activeSeason.name,
      skillTier: eligibility.skillTier,
      allowedTierTypes: eligibility.allowedTierTypes,
      label,
    };
  }

  async getPromotionHistory(filters: {
    userId?: string;
    seasonId?: string;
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
    if (filters.seasonId) where.seasonId = filters.seasonId;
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
              division: { select: { name: true } },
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

    const TIER_LABELS: Record<string, string> = {
      ELITE: 'Elite',
      ADVANCED: 'Advanced',
      INTERMEDIATE: 'Intermediate',
      BEGINNER: 'Beginner',
    };
    const TYPE_LABELS: Record<string, string> = {
      PREMIER: 'Premier',
      CONFERENCE: 'Conference',
      REGIONAL: 'Regional',
      ACADEMY: 'Academy',
    };

    const mapped = history.map((h) => {
      const entry = { ...h } as typeof h & { targetDescription?: string };
      if (h.type === 'RELEGATION' && h.fromLeagueId === h.toLeagueId && h.fromLeague) {
        const league = h.fromLeague as typeof h.fromLeague & {
          seasonTier?: { tier: SkillTier };
          tierType?: TierType;
          division?: { name: string };
        };
        const tier = league.seasonTier?.tier ?? (league.tiers?.[0] as SkillTier | undefined);
        const tierType = league.tierType ?? tierTypeFromDivisionName(league.division?.name);
        if (tier != null && tierType != null) {
          const prevType = prevTierType(tierType);
          if (tierType === 'ACADEMY') {
            const prevTier = prevSkillTier(tier);
            entry.targetDescription = `Eligible for ${TIER_LABELS[prevTier] ?? prevTier} Premier`;
          } else if (prevType) {
            entry.targetDescription = `Eligible for ${TIER_LABELS[tier] ?? tier} ${TYPE_LABELS[prevType] ?? prevType}`;
          }
        }
      }
      if (h.type === 'PROMOTION' && h.fromLeagueId === h.toLeagueId && h.fromLeague) {
        const league = h.fromLeague as typeof h.fromLeague & {
          seasonTier?: { tier: SkillTier };
          tierType?: TierType;
          division?: { name: string };
        };
        const tier = league.seasonTier?.tier ?? (league.tiers?.[0] as SkillTier | undefined);
        const tierType = league.tierType ?? tierTypeFromDivisionName(league.division?.name);
        if (tier != null && tierType != null) {
          if (tierType === 'PREMIER') {
            entry.targetDescription = `Eligible for ${TIER_LABELS[tier] ?? tier} Premier`;
          } else {
            const nextType = nextTierType(tierType);
            entry.targetDescription = `Eligible for ${TIER_LABELS[tier] ?? tier} ${TYPE_LABELS[nextType] ?? nextType}`;
          }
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


import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { CreateSeasonDto } from './dto/create-season.dto';
import {
  LeagueStatus,
  SeasonPeriodStatus,
  SeasonStatus,
  SkillTier,
  TierType,
} from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AuditAction } from '@prisma/client';
import { GameVersionService } from '../game-version/game-version.service';
import { CoinService } from '../coins/coin.service';
import { CoinCompetitionType } from '@prisma/client';
import {
  getPromotionEligibility,
  getRelegationEligibility,
} from '../promotion-relegation/promotion-relegation.service';

const DIVISION_NAME_TO_TIER_TYPE: Record<string, TierType> = {
  Premier: 'PREMIER',
  Conference: 'CONFERENCE',
  Regional: 'REGIONAL',
  Academy: 'ACADEMY',
};

const SKILL_TIERS: SkillTier[] = ['ELITE', 'ADVANCED', 'INTERMEDIATE', 'BEGINNER'];

function isDivisionActive(division: { isActive?: boolean }): boolean {
  return division.isActive !== false;
}

@Injectable()
export class SeasonsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly gameVersionService: GameVersionService,
    private readonly coins: CoinService,
  ) {}

  private async backfillSeasonEligibilityFromPreviousSeason(forSeasonId: string) {
    const targetSeason = await this.prisma.season.findUnique({
      where: { id: forSeasonId },
      select: { id: true, year: true, quarter: true },
    });
    if (!targetSeason) {
      return;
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
      return;
    }

    const leagues = await this.prisma.league.findMany({
      where: {
        seasonId: previousSeason.id,
        status: LeagueStatus.COMPLETED,
      },
      select: {
        tierType: true,
        tiers: true,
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

    const eligibilityByUser = new Map<
      string,
      { skillTier: SkillTier; allowedTierTypes: TierType[] }
    >();

    for (const league of leagues) {
      const leagueTierType = league.tierType;
      const leagueSkillTier = league.seasonTier?.tier ?? (league.tiers?.[0] as SkillTier | undefined);
      const statistics = league.playerStatistics;

      if (!leagueTierType || !leagueSkillTier || statistics.length <= 5) {
        continue;
      }

      const top3 = statistics.slice(0, 3);
      const bottom3 = statistics.slice(-3);
      const middle = statistics.slice(3, -3);

      const promotionEligibility = getPromotionEligibility(leagueSkillTier, leagueTierType);
      const relegationEligibility = getRelegationEligibility(leagueSkillTier, leagueTierType);

      for (const stat of top3) {
        eligibilityByUser.set(stat.userId, promotionEligibility);
      }

      for (const stat of bottom3) {
        eligibilityByUser.set(stat.userId, relegationEligibility);
      }

      for (const stat of middle) {
        eligibilityByUser.set(stat.userId, {
          skillTier: leagueSkillTier,
          allowedTierTypes: [leagueTierType],
        });
      }
    }

    if (eligibilityByUser.size === 0) {
      return;
    }

    await this.prisma.$transaction(
      Array.from(eligibilityByUser.entries()).map(([userId, eligibility]) =>
        this.prisma.seasonEligibility.upsert({
          where: { userId_forSeasonId: { userId, forSeasonId } },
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
        }),
      ),
    );
  }

  async create(dto: CreateSeasonDto, actorId?: string) {
    const startDate = new Date(dto.startDate);
    const endDate = new Date(dto.endDate);
    if (startDate >= endDate) {
      throw new BadRequestException('Season end date must be after start date');
    }

    const existing = await this.prisma.season.findUnique({
      where: {
        year_quarter: { year: dto.year, quarter: dto.quarter },
      },
    });
    if (existing) {
      throw new ConflictException(
        `Season for ${dto.year} Q${dto.quarter} already exists`,
      );
    }

    const defaultFee = { entryFeeCoins: 0, currency: 'USD' };
    const tierFees = dto.tierEntryFees ?? {};

    const season = await this.prisma.season.create({
      data: {
        name: dto.name,
        year: dto.year,
        quarter: dto.quarter,
        startDate,
        endDate,
        status: SeasonPeriodStatus.DRAFT,
        tiers: {
          create: SKILL_TIERS.map((tier) => {
            const fee = tierFees[tier] ?? defaultFee;
            return {
              tier,
              entryFeeCoins: fee.entryFeeCoins,
              grandPrizeCoins: fee.grandPrizeCoins ?? 0,
              currency: fee.currency,
            };
          }),
        },
      },
      include: {
        tiers: true,
      },
    });

    const divisions = (await this.prisma.division.findMany({
      orderBy: { order: 'asc' },
    })).filter((division) => isDivisionActive(division as { isActive?: boolean }));
    const activeGameVersionCodes = await this.gameVersionService.getActiveCodes();
    if (divisions.length === 0 || activeGameVersionCodes.length === 0) {
      return season;
    }

    const requestedCode = dto.gameVersionCode?.trim();
    let gameVersionCodesForLeagues: string[];
    if (requestedCode) {
      if (!activeGameVersionCodes.includes(requestedCode)) {
        throw new BadRequestException(
          `Game version "${requestedCode}" is not active or does not exist`,
        );
      }
      gameVersionCodesForLeagues = [requestedCode];
    } else {
      gameVersionCodesForLeagues = activeGameVersionCodes;
    }

    for (const seasonTier of season.tiers) {
      for (const division of divisions) {
        for (const gameVersion of gameVersionCodesForLeagues) {
          const name = `${season.name} - ${division.name} (${gameVersion})`;
          const tierType = DIVISION_NAME_TO_TIER_TYPE[division.name] ?? null;
          const createdLeague = await this.prisma.league.create({
            data: {
              name,
              divisionId: division.id,
              seasonTierId: seasonTier.id,
              seasonId: season.id,
              tiers: [seasonTier.tier],
              gameVersion,
              ...(tierType != null && { tierType }),
              seasonStartDate: startDate,
              seasonEndDate: endDate,
              status: LeagueStatus.DRAFT,
              maxPlayers: dto.maxPlayersPerLeague ?? 20,
              entryFeeCoinsAtCreation: seasonTier.entryFeeCoins,
              grandPrizeCoinsAtCreation: seasonTier.grandPrizeCoins,
              leagueSeasons: {
                create: {
                  name: season.name,
                  startDate,
                  endDate,
                  status: SeasonStatus.UPCOMING,
                },
              },
            } as any,
          });
          if ((seasonTier.grandPrizeCoins ?? 0) > 0) {
            await this.coins.ensurePrizeCovered(
              { competitionType: CoinCompetitionType.LEAGUE, competitionId: createdLeague.id },
              seasonTier.grandPrizeCoins,
            );
          }
        }
      }
    }

    await this.backfillSeasonEligibilityFromPreviousSeason(season.id);

    if (actorId) {
      await this.audit.log({
        actorId,
        action: AuditAction.SEASON_CREATED,
        entityType: 'Season',
        entityId: season.id,
        details: {
          name: season.name,
          year: season.year,
          quarter: season.quarter,
          ...(requestedCode
            ? { gameVersionCode: requestedCode }
            : { gameVersions: 'all_active' }),
        },
      });
    }

    return this.findById(season.id);
  }

  /**
   * Effective season status from league statuses: ACTIVE if any league has registration
   * open or is in progress; ENDED if all leagues completed/cancelled; otherwise DRAFT.
   */
  private effectiveStatusFromLeagues(
    leagues: { status: LeagueStatus }[],
    fallback: SeasonPeriodStatus,
  ): SeasonPeriodStatus {
    if (!leagues.length) return fallback;
    const statuses = leagues.map((l) => l.status);
    const hasRegistrationOpen = statuses.includes(LeagueStatus.REGISTRATION_OPEN);
    const activeStatuses: LeagueStatus[] = [
      LeagueStatus.REGISTRATION_CLOSED,
      LeagueStatus.IN_PROGRESS,
    ];
    const hasActive = statuses.some((s) => activeStatuses.includes(s));
    const endedStatuses: LeagueStatus[] = [LeagueStatus.COMPLETED, LeagueStatus.CANCELLED];
    const allEnded = statuses.every((s) => endedStatuses.includes(s));
    if (hasRegistrationOpen || hasActive) return SeasonPeriodStatus.ACTIVE;
    if (allEnded) return SeasonPeriodStatus.ENDED;
    return SeasonPeriodStatus.DRAFT;
  }

  async findAll(filters?: { status?: SeasonPeriodStatus; year?: number }) {
    const where: any = {};
    if (filters?.status) where.status = filters.status;
    if (filters?.year != null) where.year = filters.year;

    const seasons = await this.prisma.season.findMany({
      where,
      include: {
        tiers: {
          orderBy: { tier: 'asc' },
        },
        leagues: { select: { status: true } },
        _count: {
          select: { leagues: true },
        },
      },
      orderBy: [{ year: 'desc' }, { quarter: 'desc' }],
    });

    return seasons.map((s) => {
      const { leagues, _count, ...rest } = s;
      const leagueCount = _count.leagues;
      const effectiveStatus = this.effectiveStatusFromLeagues(leagues ?? [], s.status);
      return {
        ...rest,
        leagueCount,
        effectiveStatus,
        _count: undefined,
      };
    });
  }

  async findById(id: string) {
    const season = await this.prisma.season.findUnique({
      where: { id },
      include: {
        tiers: {
          orderBy: { tier: 'asc' },
          include: {
            _count: { select: { leagues: true } },
          },
        },
        leagues: { select: { status: true } },
        _count: { select: { leagues: true } },
      },
    });
    if (!season) {
      throw new NotFoundException('Season not found');
    }
    const { leagues, ...rest } = season;
    const effectiveStatus = this.effectiveStatusFromLeagues(leagues ?? [], season.status);
    return { ...rest, effectiveStatus };
  }

  async getTiers(seasonId: string) {
    const season = await this.prisma.season.findUnique({
      where: { id: seasonId },
      include: {
        tiers: {
          orderBy: { tier: 'asc' },
          include: { _count: { select: { leagues: true } } },
        },
      },
    });
    if (!season) {
      throw new NotFoundException('Season not found');
    }
    return season.tiers;
  }

  async getDivisions() {
    const divisions = await this.prisma.division.findMany({
      orderBy: { order: 'asc' },
    });

    return divisions.filter((division) => isDivisionActive(division as { isActive?: boolean }));
  }

  /**
   * Update a season tier's pricing (entry fee, grand prize, currency). Admin only.
   * Verifies the tier belongs to the given season.
   */
  async updateTier(
    seasonId: string,
    tierId: string,
    data: { entryFeeCoins?: number; grandPrizeCoins?: number; currency?: string },
  ) {
    const tier = await this.prisma.seasonTier.findFirst({
      where: { id: tierId, seasonId },
    });
    if (!tier) {
      throw new NotFoundException('Season tier not found');
    }
    const updateData: { entryFeeCoins?: number; grandPrizeCoins?: number; currency?: string } = {};
    if (data.entryFeeCoins !== undefined) updateData.entryFeeCoins = data.entryFeeCoins;
    if (data.grandPrizeCoins !== undefined) updateData.grandPrizeCoins = data.grandPrizeCoins;
    if (data.currency !== undefined) updateData.currency = data.currency;
    return this.prisma.seasonTier.update({
      where: { id: tierId },
      data: updateData,
    });
  }

  /**
   * Update season (name, dates, status). Admin can edit name, startDate, endDate, and stored status.
   */
  async update(
    id: string,
    data: {
      name?: string;
      startDate?: Date;
      endDate?: Date;
      status?: SeasonPeriodStatus;
    },
    actorId?: string,
  ): Promise<{ id: string; name: string; status: SeasonPeriodStatus; startDate: Date; endDate: Date }> {
    const season = await this.prisma.season.findUnique({
      where: { id },
      select: { id: true, name: true, status: true, startDate: true, endDate: true },
    });
    if (!season) {
      throw new NotFoundException('Season not found');
    }
    const updateData: {
      name?: string;
      startDate?: Date;
      endDate?: Date;
      status?: SeasonPeriodStatus;
    } = {};
    if (data.name !== undefined) updateData.name = data.name;
    if (data.startDate !== undefined) updateData.startDate = data.startDate;
    if (data.endDate !== undefined) updateData.endDate = data.endDate;
    if (data.status !== undefined) updateData.status = data.status;
    if (Object.keys(updateData).length === 0) {
      return season;
    }
    const updated = await this.prisma.season.update({
      where: { id },
      data: updateData,
      select: { id: true, name: true, status: true, startDate: true, endDate: true },
    });
    if (actorId) {
      await this.audit.log({
        actorId,
        action: AuditAction.SEASON_UPDATED,
        entityType: 'Season',
        entityId: id,
        details: {
          name: season.name,
          previousStatus: season.status,
          newStatus: data.status,
          updatedFields: Object.keys(updateData),
        },
      });
    }
    return updated;
  }

  /**
   * Delete a season and all associated data: leagues (registrations, matches, fixtures,
   * standings/player statistics, promotion history), then season tiers, then the season.
   */
  async delete(id: string, actorId?: string) {
    const season = await this.prisma.season.findUnique({
      where: { id },
      select: { id: true, name: true, status: true },
    });
    if (!season) {
      throw new NotFoundException('Season not found');
    }

    if (
      season.status === SeasonPeriodStatus.ACTIVE ||
      season.status === SeasonPeriodStatus.ENDED
    ) {
      throw new BadRequestException(
        'Cannot delete a season that is in progress or has ended. Only draft seasons can be deleted.',
      );
    }

    const seasonTierIds = await this.prisma.seasonTier.findMany({
      where: { seasonId: id },
      select: { id: true },
    }).then((rows) => rows.map((r) => r.id));

    const leagueIds = await this.prisma.league.findMany({
      where: {
        OR: [
          { seasonId: id },
          ...(seasonTierIds.length > 0
            ? [{ seasonTierId: { in: seasonTierIds } }]
            : []),
        ],
      },
      select: { id: true },
    }).then((rows) => rows.map((r) => r.id));

    await this.prisma.$transaction(async (tx) => {
      if (leagueIds.length > 0) {
        await tx.promotionHistory.deleteMany({
          where: {
            OR: [
              { fromLeagueId: { in: leagueIds } },
              { toLeagueId: { in: leagueIds } },
            ],
          },
        });
        await tx.league.deleteMany({
          where: { id: { in: leagueIds } },
        });
      }
      await tx.season.delete({
        where: { id },
      });
    });

    if (actorId) {
      await this.audit.log({
        actorId,
        action: AuditAction.SEASON_DELETED,
        entityType: 'Season',
        entityId: id,
        details: { name: season.name },
      });
    }

    return { id: season.id, name: season.name };
  }
}

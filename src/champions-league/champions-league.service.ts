import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { GameVersionService } from '../game-version/game-version.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  ChampionsLeagueMatchStatus,
  ChampionsLeagueRound,
  ChampionsLeagueStatus,
  BracketSlot,
  SkillTier,
  NotificationType,
  LeagueStatus,
  RescheduleRequestStatus,
} from '@prisma/client';
import type { CommenceChampionsLeagueDto } from './dto/commence-champions-league.dto';
import type { UpdateChampionsLeagueDto } from './dto/update-champions-league.dto';
import type { SubmitMatchResultDto } from './dto/submit-match-result.dto';
import type { UpdateMatchScheduledDto } from './dto/update-match-scheduled.dto';
import type { CreateRescheduleRequestDto } from '../matches/dto/create-reschedule-request.dto';
import type { RespondRescheduleDto } from '../matches/dto/respond-reschedule.dto';
import { ConfigService } from '../config/config.service';
import { EmailService } from '../common/email/email.service';
import { formatDateTimeForTimezone } from '../common/utils/timezone.util';
import { RankingService } from '../ranking/ranking.service';
import { CoinService } from '../coins/coin.service';
import { CoinCompetitionType } from '@prisma/client';

const R16_PAIRINGS: [number, number][] = [
  [0, 15],
  [7, 8],
  [3, 12],
  [4, 11],
  [1, 14],
  [6, 9],
  [2, 13],
  [5, 10],
];

/** QF pairings for 8 players: seed indices (1-based in bracket) → (1-8), (4-5), (2-7), (3-6) */
const QF_PAIRINGS_8: [number, number][] = [
  [1, 8],
  [4, 5],
  [2, 7],
  [3, 6],
];

/** SF pairings for 4 players: (1-4), (2-3) */
const SF_PAIRINGS_4: [number, number][] = [
  [1, 4],
  [2, 3],
];

const VALID_PARTICIPANT_COUNTS = [2, 4, 8, 16] as const;

/** Next round in bracket order; FINAL has no next round. */
const NEXT_ROUND: Partial<Record<ChampionsLeagueRound, ChampionsLeagueRound>> = {
  [ChampionsLeagueRound.ROUND_OF_16]: ChampionsLeagueRound.QUARTER_FINAL,
  [ChampionsLeagueRound.QUARTER_FINAL]: ChampionsLeagueRound.SEMI_FINAL,
  [ChampionsLeagueRound.SEMI_FINAL]: ChampionsLeagueRound.FINAL,
};

@Injectable()
export class ChampionsLeagueService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gameVersionService: GameVersionService,
    private readonly notificationsService: NotificationsService,
    private readonly configService: ConfigService,
    private readonly emailService: EmailService,
    private readonly rankingService: RankingService,
    private readonly coins: CoinService,
  ) {}

  async getMyChampionsLeagues(userId: string) {
    const participations = await this.prisma.championsLeagueParticipant.findMany({
      where: {
        userId,
        championsLeague: {
          status: { in: [ChampionsLeagueStatus.OPEN, ChampionsLeagueStatus.IN_PROGRESS] },
        },
      },
      include: {
        championsLeague: true,
      },
    });

    const results = await Promise.all(
      participations.map(async (p) => {
        const cl = p.championsLeague;
        // Find active or next scheduled match for this user in this CL
        const matches = await this.prisma.championsLeagueMatch.findMany({
          where: {
            championsLeagueId: cl.id,
            OR: [{ player1Id: userId }, { player2Id: userId }],
            status: { in: [ChampionsLeagueMatchStatus.IN_PLAY, ChampionsLeagueMatchStatus.SCHEDULED] },
          },
          orderBy: { scheduledDate: 'asc' },
          include: {
            player1: { include: { profile: true } },
            player2: { include: { profile: true } },
          },
        });

        const nextMatch = matches[0];

        return {
          championsLeague: {
            id: cl.id,
            name: cl.name,
            status: cl.status,
            grandPrizeCoins: cl.grandPrizeCoins,
          },
          matches: matches.map((m) => ({
            id: m.id,
            scheduledDate: m.scheduledDate,
            status: m.status,
            round: m.round,
            player1Id: m.player1Id,
            player2Id: m.player2Id,
            player1: m.player1,
            player2: m.player2,
          })),
          nextMatch: nextMatch
            ? {
                id: nextMatch.id,
                scheduledDate: nextMatch.scheduledDate,
                status: nextMatch.status,
                round: nextMatch.round,
                opponent:
                  nextMatch.player1Id === userId
                    ? nextMatch.player2
                      ? { id: nextMatch.player2.id, profile: nextMatch.player2.profile }
                      : null
                    : nextMatch.player1
                      ? { id: nextMatch.player1.id, profile: nextMatch.player1.profile }
                      : null,
              }
            : null,
        };
      }),
    );

    return results;
  }

  /**
   * Get qualified players: top 4 from each division of the given tier for the season (and optional game version).
   * Returns 0..N participants; no throw when count !== 16. Default tier: ELITE.
   */
  async getEligibility(
    seasonId: string,
    gameVersion?: string,
    skillTier: SkillTier = SkillTier.ELITE,
  ) {
    const season = await this.prisma.season.findUnique({
      where: { id: seasonId },
      include: {
        tiers: { where: { tier: skillTier }, take: 1 },
      },
    });
    if (!season) {
      throw new NotFoundException('Season not found');
    }
    const selectedTier = season.tiers[0];
    if (!selectedTier) {
      throw new BadRequestException(`Season has no ${skillTier} tier`);
    }

    const gameVersionFilter = gameVersion ?? (await this.gameVersionService.getActiveCodes())[0];
    if (!gameVersionFilter) {
      throw new BadRequestException('No game version available');
    }

    const tierLeagues = await this.prisma.league.findMany({
      where: {
        seasonId,
        seasonTierId: selectedTier.id,
        gameVersion: gameVersionFilter,
      },
      include: {
        division: true,
        leagueSeasons: { orderBy: { startDate: 'desc' }, take: 1 },
      },
      orderBy: { division: { order: 'asc' } },
    });

    if (tierLeagues.length !== 4) {
      throw new BadRequestException(
        `Expected 4 ${skillTier} leagues for this season/game version, found ${tierLeagues.length}`,
      );
    }

    const participants: {
      userId: string;
      sourceLeagueId: string;
      divisionName: string;
      positionInDivision: number;
      seed: number;
      displayName?: string;
    }[] = [];
    let seed = 0;

    const seenUserIds = new Set<string>();
    for (const league of tierLeagues) {
      if (league.status === LeagueStatus.CANCELLED) {
        continue;
      }
      const leagueSeason = league.leagueSeasons[0];
      if (!leagueSeason) {
        continue;
      }
      const stats = await this.prisma.playerStatistics.findMany({
        where: { leagueId: league.id, seasonId: leagueSeason.id },
        include: { user: { include: { profile: true } } },
        orderBy: [
          { points: 'desc' },
          { goalsFor: 'desc' },
          { goalsAgainst: 'asc' },
        ],
        take: 4,
      });
      for (let i = 0; i < stats.length; i++) {
        if (seenUserIds.has(stats[i].userId)) {
          continue;
        }
        seenUserIds.add(stats[i].userId);
        seed++;
        participants.push({
          userId: stats[i].userId,
          sourceLeagueId: league.id,
          divisionName: league.division.name,
          positionInDivision: i + 1,
          seed,
          displayName: stats[i].user.profile?.displayName ?? undefined,
        });
      }
    }

    // Re-assign seeds 1..n after deduplication
    participants.forEach((p, idx) => {
      p.seed = idx + 1;
    });

    return {
      seasonId,
      gameVersion: gameVersionFilter,
      skillTier,
      participants,
    };
  }

  /**
   * Ensure every userId in the list is a registered player in the source season (any league).
   */
  private async ensureParticipantsRegisteredInSeason(
    userIds: string[],
    sourceSeasonId: string,
  ): Promise<void> {
    const registered = await this.prisma.leagueRegistration.findMany({
      where: {
        userId: { in: userIds },
        league: { seasonId: sourceSeasonId },
      },
      select: { userId: true },
    });
    const registeredIds = new Set(registered.map((r) => r.userId));
    const notRegistered = userIds.filter((id) => !registeredIds.has(id));
    if (notRegistered.length > 0) {
      throw new BadRequestException(
        `The following user(s) are not registered in any league of the source season: ${notRegistered.join(', ')}. All participants must be registered players of the season.`,
      );
    }
  }

  /**
   * Commence a Champions League: create competition, N participants (2, 4, 8, or 16), and bracket matches.
   * Uses participantUserIds if provided (validated as registered in source season); else uses getEligibility with skillTier.
   * Runs in a single transaction so a failure rolls back the CL and no orphan records remain.
   */
  async commence(dto: CommenceChampionsLeagueDto) {
    const tier = (dto.skillTier as SkillTier) ?? SkillTier.ELITE;
    let participantList: {
      userId: string;
      sourceLeagueId: string | null;
      divisionName: string | null;
      positionInDivision: number | null;
      seed: number;
    }[];
    let gameVersion: string;

    if (dto.participantUserIds && dto.participantUserIds.length > 0) {
      await this.ensureParticipantsRegisteredInSeason(dto.participantUserIds, dto.sourceSeasonId);
      const eligibility = await this.getEligibility(dto.sourceSeasonId, dto.gameVersion, tier);
      gameVersion = eligibility.gameVersion;
      const eligibilityByUserId = new Map(
        eligibility.participants.map((p) => [p.userId, p]),
      );
      participantList = dto.participantUserIds.map((userId, idx) => {
        const fromEligibility = eligibilityByUserId.get(userId);
        return {
          userId,
          sourceLeagueId: fromEligibility?.sourceLeagueId ?? null,
          divisionName: fromEligibility?.divisionName ?? null,
          positionInDivision: fromEligibility?.positionInDivision ?? null,
          seed: idx + 1,
        };
      });
    } else {
      const eligibility = await this.getEligibility(dto.sourceSeasonId, dto.gameVersion, tier);
      gameVersion = eligibility.gameVersion;
      participantList = eligibility.participants.map((p) => ({
        userId: p.userId,
        sourceLeagueId: p.sourceLeagueId,
        divisionName: p.divisionName,
        positionInDivision: p.positionInDivision,
        seed: p.seed,
      }));
    }

    const N = participantList.length;
    if (!VALID_PARTICIPANT_COUNTS.includes(N as (typeof VALID_PARTICIPANT_COUNTS)[number])) {
      throw new BadRequestException(
        `Participant count must be 2, 4, 8, or 16. Got ${N}. Add or remove players to match a valid bracket size.`,
      );
    }

    const season = await this.prisma.season.findUnique({
      where: { id: dto.sourceSeasonId },
    });
    if (!season) {
      throw new NotFoundException('Season not found');
    }

    const name = dto.name ?? `Champions League – ${season.name}`;
    const startDate = dto.startDate ? new Date(dto.startDate) : null;
    const endDate = dto.endDate ? new Date(dto.endDate) : null;

    const cl = await this.prisma.$transaction(async (tx) => {
      const created = await tx.championsLeague.create({
        data: {
          name,
          sourceSeasonId: dto.sourceSeasonId,
          gameVersion,
          grandPrizeCoins: dto.grandPrizeCoins,
          status: ChampionsLeagueStatus.OPEN,
          ...(startDate && { startDate }),
          ...(endDate && { endDate }),
        },
      });

      await tx.championsLeagueParticipant.createMany({
        data: participantList.map((p) => ({
          championsLeagueId: created.id,
          userId: p.userId,
          sourceLeagueId: p.sourceLeagueId,
          divisionName: p.divisionName,
          positionInDivision: p.positionInDivision,
          seed: p.seed,
        })),
      });

      const participants = await tx.championsLeagueParticipant.findMany({
        where: { championsLeagueId: created.id },
        orderBy: { seed: 'asc' },
      });
      const seedToUserId = new Map(participants.map((p) => [p.seed, p.userId]));

      // Build rounds and matches based on N
      const roundsToCreate: { round: ChampionsLeagueRound; count: number }[] = [];
      if (N === 16) {
        roundsToCreate.push(
          { round: ChampionsLeagueRound.ROUND_OF_16, count: 8 },
          { round: ChampionsLeagueRound.QUARTER_FINAL, count: 4 },
          { round: ChampionsLeagueRound.SEMI_FINAL, count: 2 },
          { round: ChampionsLeagueRound.FINAL, count: 1 },
        );
      } else if (N === 8) {
        roundsToCreate.push(
          { round: ChampionsLeagueRound.QUARTER_FINAL, count: 4 },
          { round: ChampionsLeagueRound.SEMI_FINAL, count: 2 },
          { round: ChampionsLeagueRound.FINAL, count: 1 },
        );
      } else if (N === 4) {
        roundsToCreate.push(
          { round: ChampionsLeagueRound.SEMI_FINAL, count: 2 },
          { round: ChampionsLeagueRound.FINAL, count: 1 },
        );
      } else {
        roundsToCreate.push({ round: ChampionsLeagueRound.FINAL, count: 1 });
      }

      const matchRecords: { id: string; round: ChampionsLeagueRound; matchOrder: number }[] = [];
      for (const { round, count } of roundsToCreate) {
        for (let i = 0; i < count; i++) {
          const m = await tx.championsLeagueMatch.create({
            data: {
              championsLeagueId: created.id,
              round,
              matchOrder: i,
              status: 'SCHEDULED',
            },
          });
          matchRecords.push({ id: m.id, round, matchOrder: i });
        }
      }

      const getMatch = (r: ChampionsLeagueRound, order: number) =>
        matchRecords.find((m) => m.round === r && m.matchOrder === order);

      if (N === 16) {
        for (let i = 0; i < 8; i++) {
          const r16 = getMatch(ChampionsLeagueRound.ROUND_OF_16, i);
          const qf = getMatch(ChampionsLeagueRound.QUARTER_FINAL, Math.floor(i / 2));
          if (r16 && qf) {
            await tx.championsLeagueMatch.update({
              where: { id: r16.id },
              data: {
                nextMatchId: qf.id,
                nextSlot: i % 2 === 0 ? BracketSlot.PLAYER1 : BracketSlot.PLAYER2,
                player1Id: seedToUserId.get(R16_PAIRINGS[i][0] + 1) ?? null,
                player2Id: seedToUserId.get(R16_PAIRINGS[i][1] + 1) ?? null,
              },
            });
          }
        }
      } else if (N === 8) {
        for (let i = 0; i < 4; i++) {
          const qf = getMatch(ChampionsLeagueRound.QUARTER_FINAL, i);
          const sf = getMatch(ChampionsLeagueRound.SEMI_FINAL, Math.floor(i / 2));
          if (qf && sf) {
            const [s1, s2] = QF_PAIRINGS_8[i];
            await tx.championsLeagueMatch.update({
              where: { id: qf.id },
              data: {
                nextMatchId: sf.id,
                nextSlot: i % 2 === 0 ? BracketSlot.PLAYER1 : BracketSlot.PLAYER2,
                player1Id: seedToUserId.get(s1) ?? null,
                player2Id: seedToUserId.get(s2) ?? null,
              },
            });
          }
        }
      } else if (N === 4) {
        for (let i = 0; i < 2; i++) {
          const sf = getMatch(ChampionsLeagueRound.SEMI_FINAL, i);
          const fin = getMatch(ChampionsLeagueRound.FINAL, 0);
          if (sf && fin) {
            const [s1, s2] = SF_PAIRINGS_4[i];
            await tx.championsLeagueMatch.update({
              where: { id: sf.id },
              data: {
                nextMatchId: fin.id,
                nextSlot: i === 0 ? BracketSlot.PLAYER1 : BracketSlot.PLAYER2,
                player1Id: seedToUserId.get(s1) ?? null,
                player2Id: seedToUserId.get(s2) ?? null,
              },
            });
          }
        }
      } else {
        const fin = getMatch(ChampionsLeagueRound.FINAL, 0);
        if (fin) {
          await tx.championsLeagueMatch.update({
            where: { id: fin.id },
            data: {
              player1Id: seedToUserId.get(1) ?? null,
              player2Id: seedToUserId.get(2) ?? null,
            },
          });
        }
      }

      // Wire QF→SF and SF→F for 16 and 8
      if (N === 16 || N === 8) {
        for (let i = 0; i < 4; i++) {
          const qf = getMatch(ChampionsLeagueRound.QUARTER_FINAL, i);
          const sf = getMatch(ChampionsLeagueRound.SEMI_FINAL, Math.floor(i / 2));
          if (qf && sf) {
            await tx.championsLeagueMatch.update({
              where: { id: qf.id },
              data: {
                nextMatchId: sf.id,
                nextSlot: i % 2 === 0 ? BracketSlot.PLAYER1 : BracketSlot.PLAYER2,
              },
            });
          }
        }
      }
      if (N >= 4) {
        for (let i = 0; i < 2; i++) {
          const sf = getMatch(ChampionsLeagueRound.SEMI_FINAL, i);
          const fin = getMatch(ChampionsLeagueRound.FINAL, 0);
          if (sf && fin) {
            await tx.championsLeagueMatch.update({
              where: { id: sf.id },
              data: {
                nextMatchId: fin.id,
                nextSlot: i === 0 ? BracketSlot.PLAYER1 : BracketSlot.PLAYER2,
              },
            });
          }
        }
      }

      // Schedule fixture dates within competition startDate–endDate
      if (startDate && endDate && startDate.getTime() < endDate.getTime()) {
        const windowStart = new Date(startDate.getTime());
        const windowEnd = new Date(endDate.getTime());
        const windowMs = Math.max(0, windowEnd.getTime() - windowStart.getTime());
        const totalDays = Math.max(1, Math.ceil(windowMs / (24 * 60 * 60 * 1000)));
        const minHourUtc = 18;
        const maxHourUtc = 23;
        const minuteSlots = [0, 30];

        const roundScheduleOrder: Record<ChampionsLeagueRound, number> = {
          [ChampionsLeagueRound.ROUND_OF_16]: 0,
          [ChampionsLeagueRound.QUARTER_FINAL]: 1,
          [ChampionsLeagueRound.SEMI_FINAL]: 2,
          [ChampionsLeagueRound.FINAL]: 3,
        };
        const sortedByPlayOrder = [...matchRecords].sort((a, b) => {
          const r = roundScheduleOrder[a.round] - roundScheduleOrder[b.round];
          if (r !== 0) return r;
          return a.matchOrder - b.matchOrder;
        });
        const matchCount = sortedByPlayOrder.length;

        for (let idx = 0; idx < sortedByPlayOrder.length; idx++) {
          const rec = sortedByPlayOrder[idx];
          const dayOffset =
            totalDays <= 1 ? 0 : Math.floor((idx / Math.max(1, matchCount - 1)) * (totalDays - 1));
          const matchTimeUtcHours =
            minHourUtc + Math.floor(Math.random() * (maxHourUtc - minHourUtc + 1));
          const matchMinute = minuteSlots[Math.floor(Math.random() * minuteSlots.length)];
          const scheduledDate = new Date(
            Date.UTC(
              windowStart.getUTCFullYear(),
              windowStart.getUTCMonth(),
              windowStart.getUTCDate() + dayOffset,
              matchTimeUtcHours,
              matchMinute,
              0,
              0,
            ),
          );
          await tx.championsLeagueMatch.update({
            where: { id: rec.id },
            data: { scheduledDate },
          });
        }
      }

      return created;
    });

    if ((dto.grandPrizeCoins ?? 0) > 0) {
      await this.coins.ensurePrizeCovered(
        { competitionType: CoinCompetitionType.CHAMPIONS_LEAGUE, competitionId: cl.id },
        dto.grandPrizeCoins,
      );
    }

    for (const p of participantList) {
      await this.notificationsService.create({
        userId: p.userId,
        type: NotificationType.LEAGUE_STARTING,
        title: 'Qualified for Champions League!',
        body: `Congratulations! You have qualified for ${name}. Check the bracket to see your first match.`,
        linkUrl: `/champions-league/bracket?championsLeagueId=${cl.id}`,
      });
    }

    return this.findById(cl.id);
  }

  async findAll(filters?: { status?: ChampionsLeagueStatus; sourceSeasonId?: string }) {
    const where: { status?: ChampionsLeagueStatus; sourceSeasonId?: string } = {};
    if (filters?.status != null) where.status = filters.status;
    if (filters?.sourceSeasonId != null) where.sourceSeasonId = filters.sourceSeasonId;

    return this.prisma.championsLeague.findMany({
      where,
      include: {
        sourceSeason: { select: { id: true, name: true } },
        _count: { select: { participants: true, matches: true } },
        matches: {
          where: { round: 'FINAL' },
          take: 1,
          include: {
            winner: { include: { profile: { select: { displayName: true } } } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Champions Leagues where the user is a participant (OPEN or IN_PROGRESS), with their matches for schedule display.
   */
  async findById(id: string) {
    const cl = await this.prisma.championsLeague.findUnique({
      where: { id },
      include: {
        sourceSeason: { select: { id: true, name: true } },
        participants: {
          orderBy: { seed: 'asc' },
          include: {
            user: { include: { profile: { select: { displayName: true, avatarUrl: true } } } },
          },
        },
        matches: {
          orderBy: [{ round: 'asc' }, { matchOrder: 'asc' }],
          include: {
            player1: { include: { profile: { select: { displayName: true, avatarUrl: true } } } },
            player2: { include: { profile: { select: { displayName: true, avatarUrl: true } } } },
            winner: { include: { profile: { select: { displayName: true, avatarUrl: true } } } },
            rescheduleRequests: {
              where: { status: RescheduleRequestStatus.PENDING },
              include: {
                requestedBy: { include: { profile: true } },
              },
              orderBy: { createdAt: 'desc' },
              take: 1,
            },
          },
        },
      },
    });
    if (!cl) {
      throw new NotFoundException('Champions League not found');
    }
    return cl;
  }

  /**
   * Delete a Champions League and all its participants and matches (cascade).
   * Also deletes notifications that link to this CL so users are not redirected to not-found.
   */
  async remove(id: string) {
    const existing = await this.prisma.championsLeague.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException('Champions League not found');
    }
    await this.prisma.notification.deleteMany({
      where: {
        type: 'LEAGUE_STARTING',
        linkUrl: { contains: id },
      },
    });
    await this.prisma.championsLeague.delete({
      where: { id },
    });
    return { id, deleted: true };
  }

  async update(id: string, dto: UpdateChampionsLeagueDto) {
    const existing = await this.prisma.championsLeague.findUnique({
      where: { id },
      select: { status: true },
    });
    if (!existing) {
      throw new NotFoundException('Champions League not found');
    }
    if (existing.status === ChampionsLeagueStatus.COMPLETED) {
      throw new BadRequestException('Cannot edit a completed Champions League');
    }
    const data: {
      name?: string;
      grandPrizeCoins?: number;
      status?: ChampionsLeagueStatus;
      startDate?: Date | null;
      endDate?: Date | null;
    } = {};
    if (dto.name != null) data.name = dto.name;
    if (dto.grandPrizeCoins != null) data.grandPrizeCoins = dto.grandPrizeCoins;
    if (dto.status != null) data.status = dto.status;
    if (dto.startDate !== undefined) data.startDate = dto.startDate ? new Date(dto.startDate) : null;
    if (dto.endDate !== undefined) data.endDate = dto.endDate ? new Date(dto.endDate) : null;
    await this.prisma.championsLeague.update({
      where: { id },
      data,
    });
    return this.findById(id);
  }

  async updateMatchScheduledDate(
    championsLeagueId: string,
    matchId: string,
    dto: UpdateMatchScheduledDto,
  ) {
    const cl = await this.prisma.championsLeague.findUnique({
      where: { id: championsLeagueId },
      select: { status: true, name: true },
    });
    if (!cl) {
      throw new NotFoundException('Champions League not found');
    }
    if (cl.status === ChampionsLeagueStatus.COMPLETED) {
      throw new BadRequestException('Cannot edit match dates for a completed Champions League');
    }
    const match = await this.prisma.championsLeagueMatch.findFirst({
      where: { id: matchId, championsLeagueId },
      include: {
        player1: { include: { profile: true } },
        player2: { include: { profile: true } },
      },
    });
    if (!match) {
      throw new NotFoundException('Match not found');
    }

    const oldDate = match.scheduledDate;
    const newDate =
      dto.scheduledDate != null && dto.scheduledDate !== ''
        ? new Date(dto.scheduledDate)
        : null;

    if (oldDate?.getTime() !== newDate?.getTime()) {
      await this.prisma.championsLeagueMatch.update({
        where: { id: matchId },
        data: { scheduledDate: newDate },
      });

      if (newDate) {
        const frontendUrl = this.configService.app.frontendUrl;
        const bracketUrl = `${frontendUrl}/champions-league/bracket?championsLeagueId=${championsLeagueId}`;

        const notifyPlayer = async (
          player: { id: string; email: string; profile?: { displayName?: string; timezone?: string | null } | null } | null,
          opponentName: string,
        ) => {
          if (!player || !player.email) return;
          const oldDateStr = oldDate
            ? formatDateTimeForTimezone(oldDate, player.profile?.timezone)
            : 'TBD';
          const newDateStr = formatDateTimeForTimezone(
            newDate,
            player.profile?.timezone,
          );

          // Email
          await this.emailService.sendMatchScheduleUpdatedEmail(player.email, {
            leagueName: cl.name,
            opponentName,
            oldDate: oldDateStr,
            newDate: newDateStr,
            leagueUrl: bracketUrl,
          });

          // In-app notification
          await this.notificationsService.create({
            userId: player.id,
            type: NotificationType.MATCH_SCHEDULE_UPDATED,
            title: 'Match Schedule Updated',
            body: `Your match vs ${opponentName} in ${cl.name} has been rescheduled from ${oldDateStr} to ${newDateStr}.`,
            linkUrl: bracketUrl,
            metadata: { matchId, championsLeagueId, oldDate: oldDateStr, newDate: newDateStr },
          });
        };

        const p1Name = match.player1?.profile?.displayName ?? 'Opponent';
        const p2Name = match.player2?.profile?.displayName ?? 'Opponent';

        if (match.player1) {
          await notifyPlayer(match.player1 as any, p2Name);
        }
        if (match.player2) {
          await notifyPlayer(match.player2 as any, p1Name);
        }
      }
    }

    return this.findById(championsLeagueId);
  }

  async submitResult(championsLeagueId: string, matchId: string, dto: SubmitMatchResultDto) {
    const cl = await this.prisma.championsLeague.findUnique({
      where: { id: championsLeagueId },
      select: { status: true },
    });
    if (!cl) {
      throw new NotFoundException('Champions League not found');
    }
    if (cl.status === ChampionsLeagueStatus.COMPLETED) {
      throw new BadRequestException('Cannot submit results for a completed Champions League');
    }
    const match = await this.prisma.championsLeagueMatch.findFirst({
      where: { id: matchId, championsLeagueId },
      include: { nextMatch: true },
    });
    if (!match) {
      throw new NotFoundException('Match not found');
    }
    if (match.winnerId != null) {
      throw new BadRequestException('Match already has a result');
    }
    if (dto.winnerId !== match.player1Id && dto.winnerId !== match.player2Id) {
      throw new BadRequestException('Winner must be one of the two players in this match');
    }

    const updateData: {
      player1Score: number;
      player2Score: number;
      winnerId: string;
      status: 'COMPLETED';
      player1PenaltyScore?: number | null;
      player2PenaltyScore?: number | null;
    } = {
      player1Score: dto.player1Score,
      player2Score: dto.player2Score,
      winnerId: dto.winnerId,
      status: 'COMPLETED',
    };
    if (dto.player1PenaltyScore != null && dto.player2PenaltyScore != null) {
      updateData.player1PenaltyScore = dto.player1PenaltyScore;
      updateData.player2PenaltyScore = dto.player2PenaltyScore;
    }
    await this.prisma.championsLeagueMatch.update({
      where: { id: matchId },
      data: updateData,
    });

    if (match.nextMatchId && match.nextSlot) {
      await this.prisma.championsLeagueMatch.update({
        where: { id: match.nextMatchId },
        data:
          match.nextSlot === BracketSlot.PLAYER1
            ? { player1Id: dto.winnerId }
            : { player2Id: dto.winnerId },
      });
    }

    await this.rankingService.recalculateUsersFromCompetition(
      [match.player1Id, match.player2Id].filter((value): value is string => Boolean(value)),
    );

    if (match.round === ChampionsLeagueRound.FINAL) {
      const clRow = await this.prisma.championsLeague.findUnique({
        where: { id: championsLeagueId },
        select: { grandPrizeCoins: true },
      });
      const prize = clRow?.grandPrizeCoins ?? 0;
      if (prize > 0) {
        await this.coins.creditPrize(
          dto.winnerId,
          prize,
          { competitionType: CoinCompetitionType.CHAMPIONS_LEAGUE, competitionId: championsLeagueId },
          { referenceType: 'ChampionsLeaguePrize', referenceId: championsLeagueId },
        );
        await this.coins.releaseSurplus(
          { competitionType: CoinCompetitionType.CHAMPIONS_LEAGUE, competitionId: championsLeagueId },
          { referenceType: 'ChampionsLeagueSurplus', referenceId: championsLeagueId },
        );
      }
      await this.prisma.championsLeague.update({
        where: { id: championsLeagueId },
        data: { status: ChampionsLeagueStatus.COMPLETED },
      });
    }

    return this.findById(championsLeagueId);
  }

  private readonly RESCHEDULE_WINDOW_MS = 24 * 60 * 60 * 1000;

  async createRescheduleRequest(matchId: string, userId: string, dto: CreateRescheduleRequestDto) {
    const match = await this.prisma.championsLeagueMatch.findUnique({
      where: { id: matchId },
      include: {
        player1: { include: { profile: true } },
        player2: { include: { profile: true } },
        rescheduleRequests: { where: { status: RescheduleRequestStatus.PENDING }, take: 1 },
      },
    });

    if (!match) {
      throw new NotFoundException('Match not found');
    }

    if (match.player1Id !== userId && match.player2Id !== userId) {
      throw new ForbiddenException('You are not a participant in this match');
    }

    if (match.status !== 'SCHEDULED') {
      throw new BadRequestException('Only scheduled matches can be rescheduled');
    }

    if (!match.scheduledDate) {
      throw new BadRequestException('Match does not have a scheduled date');
    }

    const now = new Date();
    const minRequestTime = new Date(match.scheduledDate.getTime() - this.RESCHEDULE_WINDOW_MS);
    if (now.getTime() >= minRequestTime.getTime()) {
      throw new BadRequestException(
        'Reschedule requests must be made at least 24 hours before kick-off',
      );
    }

    if (match.rescheduleRequests.length > 0) {
      throw new BadRequestException('A reschedule request is already pending for this match');
    }

    const proposedDate = new Date(dto.proposedScheduledDate);
    if (proposedDate.getTime() <= now.getTime()) {
      throw new BadRequestException('Proposed date must be in the future');
    }

    const nextRound = NEXT_ROUND[match.round];
    if (nextRound) {
      const nextRoundMatches = await this.prisma.championsLeagueMatch.findMany({
        where: { championsLeagueId: match.championsLeagueId, round: nextRound },
        select: { scheduledDate: true },
      });
      const nextRoundDates = nextRoundMatches
        .map((m) => m.scheduledDate)
        .filter((d): d is Date => d != null);
      if (nextRoundDates.length > 0) {
        const firstNextRoundStart = new Date(Math.min(...nextRoundDates.map((d) => d.getTime())));
        if (proposedDate.getTime() > firstNextRoundStart.getTime()) {
          throw new BadRequestException(
            `Proposed date must be on or before the start of the next round (${firstNextRoundStart.toISOString()})`,
          );
        }
      }
    } else {
      const cl = await this.prisma.championsLeague.findUnique({
        where: { id: match.championsLeagueId },
        select: { endDate: true },
      });
      if (cl?.endDate && proposedDate.getTime() > cl.endDate.getTime()) {
        throw new BadRequestException(
          `Proposed date must be on or before the competition end date (${cl.endDate.toISOString()})`,
        );
      }
    }

    const opponentId = match.player1Id === userId ? match.player2Id : match.player1Id;
    if (!opponentId) {
      throw new BadRequestException('Opponent not found');
    }

    const requesterName =
      match.player1Id === userId
        ? match.player1?.profile?.displayName ?? 'Opponent'
        : match.player2?.profile?.displayName ?? 'Opponent';

    const request = await this.prisma.matchRescheduleRequest.create({
      data: {
        championsLeagueMatchId: matchId,
        requestedById: userId,
        proposedScheduledDate: proposedDate,
        status: RescheduleRequestStatus.PENDING,
      },
      include: {
        requestedBy: { include: { profile: true } },
      },
    });

    const frontendUrl = this.configService.app.frontendUrl ?? '';
    const bracketUrl = `${frontendUrl}/champions-league/bracket?championsLeagueId=${match.championsLeagueId}`;
    const proposedAt = proposedDate.toLocaleString('en-GB', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });

    await this.notificationsService.create({
      userId: opponentId,
      type: NotificationType.MATCH_RESCHEDULE_REQUESTED,
      title: 'CL Match reschedule requested',
      body: `${requesterName} requested to reschedule your Champions League match to ${proposedAt}. Open the bracket to approve or reject.`,
      linkUrl: bracketUrl,
      metadata: { matchId, requestId: request.id },
    });

    return request;
  }

  async respondToRescheduleRequest(requestId: string, userId: string, dto: RespondRescheduleDto) {
    const request = await this.prisma.matchRescheduleRequest.findUnique({
      where: { id: requestId },
      include: {
        championsLeagueMatch: {
          include: {
            player1: { include: { profile: true } },
            player2: { include: { profile: true } },
          },
        },
        requestedBy: { include: { profile: true } },
      },
    });

    if (!request || !request.championsLeagueMatch) {
      throw new NotFoundException('Reschedule request not found');
    }

    if (request.status !== RescheduleRequestStatus.PENDING) {
      throw new BadRequestException('This request has already been responded to');
    }

    const match = request.championsLeagueMatch;
    const opponentOfRequester =
      match.player1Id === request.requestedById ? match.player2Id : match.player1Id;

    if (userId !== opponentOfRequester) {
      throw new ForbiddenException('Only the opponent can approve or reject the reschedule request');
    }

    const now = new Date();

    if (dto.action === 'APPROVE') {
      await this.prisma.$transaction(async (tx) => {
        await tx.championsLeagueMatch.update({
          where: { id: match.id },
          data: { scheduledDate: request.proposedScheduledDate },
        });
        await tx.matchRescheduleRequest.update({
          where: { id: requestId },
          data: {
            status: RescheduleRequestStatus.APPROVED,
            respondedById: userId,
            respondedAt: now,
          },
        });
      });

      const frontendUrl = this.configService.app.frontendUrl ?? '';
      const bracketUrl = `${frontendUrl}/champions-league/bracket?championsLeagueId=${match.championsLeagueId}`;
      const newAt = request.proposedScheduledDate.toLocaleString('en-GB', {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });

      await this.notificationsService.create({
        userId: request.requestedById,
        type: NotificationType.MATCH_RESCHEDULE_APPROVED,
        title: 'CL Reschedule approved',
        body: `Your opponent approved the new time: ${newAt}.`,
        linkUrl: bracketUrl,
        metadata: { matchId: match.id },
      });

      return { status: 'APPROVED', matchId: match.id };
    }

    await this.prisma.matchRescheduleRequest.update({
      where: { id: requestId },
      data: {
        status: RescheduleRequestStatus.REJECTED,
        respondedById: userId,
        respondedAt: now,
        rejectionReason: dto.rejectionReason ?? null,
      },
    });

    const frontendUrl = this.configService.app.frontendUrl ?? '';
    const bracketUrl = `${frontendUrl}/champions-league/bracket?championsLeagueId=${match.championsLeagueId}`;

    await this.notificationsService.create({
      userId: request.requestedById,
      type: NotificationType.MATCH_RESCHEDULE_REJECTED,
      title: 'CL Reschedule rejected',
      body: dto.rejectionReason
        ? `Your opponent declined the reschedule: ${dto.rejectionReason}`
        : 'Your opponent declined the reschedule request.',
      linkUrl: bracketUrl,
      metadata: { matchId: match.id },
    });

    return { status: 'REJECTED', matchId: match.id };
  }
}

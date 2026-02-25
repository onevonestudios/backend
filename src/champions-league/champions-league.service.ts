import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { GameVersionService } from '../game-version/game-version.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  ChampionsLeagueRound,
  ChampionsLeagueStatus,
  BracketSlot,
  SkillTier,
  NotificationType,
} from '@prisma/client';
import type { CommenceChampionsLeagueDto } from './dto/commence-champions-league.dto';
import type { UpdateChampionsLeagueDto } from './dto/update-champions-league.dto';
import type { SubmitMatchResultDto } from './dto/submit-match-result.dto';
import type { UpdateMatchScheduledDto } from './dto/update-match-scheduled.dto';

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

@Injectable()
export class ChampionsLeagueService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gameVersionService: GameVersionService,
    private readonly notificationsService: NotificationsService,
  ) {}

  /**
   * Get 16 qualified players: top 4 from each ELITE division for the given season (and optional game version).
   */
  async getEligibility(seasonId: string, gameVersion?: string) {
    const season = await this.prisma.season.findUnique({
      where: { id: seasonId },
      include: {
        tiers: { where: { tier: SkillTier.ELITE }, take: 1 },
      },
    });
    if (!season) {
      throw new NotFoundException('Season not found');
    }
    const eliteTier = season.tiers[0];
    if (!eliteTier) {
      throw new BadRequestException('Season has no ELITE tier');
    }

    const gameVersionFilter = gameVersion ?? (await this.gameVersionService.getActiveCodes())[0];
    if (!gameVersionFilter) {
      throw new BadRequestException('No game version available');
    }

    const eliteLeagues = await this.prisma.league.findMany({
      where: {
        seasonId,
        seasonTierId: eliteTier.id,
        gameVersion: gameVersionFilter,
      },
      include: {
        division: true,
        leagueSeasons: { orderBy: { startDate: 'desc' }, take: 1 },
      },
      orderBy: { division: { order: 'asc' } },
    });

    if (eliteLeagues.length !== 4) {
      throw new BadRequestException(
        `Expected 4 ELITE leagues for this season/game version, found ${eliteLeagues.length}`,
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
    for (const league of eliteLeagues) {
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

    if (participants.length !== 16) {
      throw new BadRequestException(
        `Expected 16 unique qualified players, found ${participants.length}. Ensure each ELITE division has at least 4 players with standings and no player is top-4 in more than one division.`,
      );
    }

    return {
      seasonId,
      gameVersion: gameVersionFilter,
      participants,
    };
  }

  /**
   * Commence a Champions League: create competition, 16 participants, and 15 bracket matches (R16 seeded).
   * Runs in a single transaction so a failure rolls back the CL and no orphan records remain.
   */
  async commence(dto: CommenceChampionsLeagueDto) {
    const eligibility = await this.getEligibility(dto.sourceSeasonId, dto.gameVersion);
    const gameVersion = eligibility.gameVersion;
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
          grandPrizeCents: dto.grandPrizeCents,
          status: ChampionsLeagueStatus.OPEN,
          ...(startDate && { startDate }),
          ...(endDate && { endDate }),
        },
      });

      await tx.championsLeagueParticipant.createMany({
        data: eligibility.participants.map((p) => ({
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

      const roundOrder: ChampionsLeagueRound[] = [
        ChampionsLeagueRound.FINAL,
        ChampionsLeagueRound.SEMI_FINAL,
        ChampionsLeagueRound.QUARTER_FINAL,
        ChampionsLeagueRound.ROUND_OF_16,
      ];

      const matchRecords: { id: string; round: ChampionsLeagueRound; matchOrder: number }[] = [];

      for (const round of roundOrder) {
        const count = round === ChampionsLeagueRound.ROUND_OF_16 ? 8 : round === ChampionsLeagueRound.QUARTER_FINAL ? 4 : round === ChampionsLeagueRound.SEMI_FINAL ? 2 : 1;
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

      // Schedule fixture dates within competition startDate–endDate; time between 18:00–23:00 (30-min granularity)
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

    for (const p of eligibility.participants) {
      await this.notificationsService.create({
        userId: p.userId,
        type: NotificationType.LEAGUE_STARTING,
        title: 'Qualified for Champions League!',
        body: `Congratulations! You have qualified for ${name} based on your Elite Division performance. Check the bracket to see your first match.`,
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
            winner: { include: { profile: { select: { displayName: true } } } },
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
      grandPrizeCents?: number;
      status?: ChampionsLeagueStatus;
      startDate?: Date | null;
      endDate?: Date | null;
    } = {};
    if (dto.name != null) data.name = dto.name;
    if (dto.grandPrizeCents != null) data.grandPrizeCents = dto.grandPrizeCents;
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
      select: { status: true },
    });
    if (!cl) {
      throw new NotFoundException('Champions League not found');
    }
    if (cl.status === ChampionsLeagueStatus.COMPLETED) {
      throw new BadRequestException('Cannot edit match dates for a completed Champions League');
    }
    const match = await this.prisma.championsLeagueMatch.findFirst({
      where: { id: matchId, championsLeagueId },
    });
    if (!match) {
      throw new NotFoundException('Match not found');
    }
    const scheduledDate =
      dto.scheduledDate != null && dto.scheduledDate !== ''
        ? new Date(dto.scheduledDate)
        : null;
    await this.prisma.championsLeagueMatch.update({
      where: { id: matchId },
      data: { scheduledDate },
    });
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
    if (match.status === 'COMPLETED') {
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

    return this.findById(championsLeagueId);
  }
}

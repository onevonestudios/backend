import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  MatchRoomStatus,
  MatchStatus,
  MobileQueueStatus,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { MatchRoomService } from '../match-room/match-room.service';
import { FcMobileAccessService } from './fc-mobile-access.service';
import { FcMobileSystemLeagueService } from './fc-mobile-system-league.service';
import {
  FC_MOBILE_GAME_VERSION,
  QUEUE_HEARTBEAT_SECONDS,
  todayLagos,
} from './fc-mobile.helpers';

function opponentFcMobileName(player: {
  profile: { displayName: string | null } | null;
  gamingPlatformLinks: Array<{ platformId: string }>;
}): string | null {
  return (
    player.gamingPlatformLinks[0]?.platformId ??
    player.profile?.displayName ??
    null
  );
}

const ACTIVE_MATCH_STATUSES: MatchStatus[] = [
  MatchStatus.SCHEDULED,
  MatchStatus.ROOM_ACTIVE,
  MatchStatus.IN_PROGRESS,
];

/** How many fresh searchers to pick a random opponent from. */
const PAIRING_CANDIDATES = 20;

export type QueueState =
  | { state: 'IDLE'; lastMatchId?: string }
  | { state: 'SEARCHING'; since: string }
  | {
      state: 'MATCHED';
      matchId: string;
      roomCode: string | null;
      matchStatus: MatchStatus;
      opponent: { id: string; displayName: string | null };
    };

@Injectable()
export class FcMobileQueueService {
  private readonly logger = new Logger(FcMobileQueueService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: FcMobileAccessService,
    private readonly systemLeague: FcMobileSystemLeagueService,
    private readonly matchRooms: MatchRoomService,
  ) {}

  async join(userId: string, now: Date = new Date()): Promise<QueueState> {
    const current = await this.state(userId);
    if (current.state === 'MATCHED') {
      return current;
    }
    await this.access.requireProfile(userId);
    if (!(await this.access.hasDayPass(userId, now))) {
      throw new ForbiddenException('Buy today’s pass to play');
    }
    if (await this.hasOpenMatchRoom(userId)) {
      throw new BadRequestException(
        'Finish your open match before searching again',
      );
    }

    const day = todayLagos(now);
    await this.prisma.mobileQueueEntry.upsert({
      where: { userId },
      create: {
        userId,
        day,
        status: MobileQueueStatus.SEARCHING,
        lastSeenAt: now,
      },
      update: {
        day,
        status: MobileQueueStatus.SEARCHING,
        matchId: null,
        lastSeenAt: now,
        createdAt: now,
      },
    });
    await this.tryPair(userId, now);
    return this.state(userId);
  }

  // Queue acknowledgement removes the entry, not the player's right to resume.
  async resume(userId: string, now = new Date()) {
    const participant = {
      OR: [{ player1Id: userId }, { player2Id: userId }],
      mobileDailyMatch: { isNot: null },
    };
    const active = await this.prisma.matchRoom.findFirst({
      where: {
        match: { ...participant, status: { in: ACTIVE_MATCH_STATUSES } },
        status: { in: [MatchRoomStatus.WAITING, MatchRoomStatus.ACTIVE] },
        matchEndedAt: null,
        OR: [{ matchStartedAt: { not: null } }, { expiresAt: { gt: now } }],
      },
      orderBy: { createdAt: 'desc' },
      select: { roomCode: true },
    });
    if (active) return { roomCode: active.roomCode, status: 'ACTIVE' };
    const pending = await this.prisma.matchRoom.findFirst({
      where: {
        match: { ...participant, status: MatchStatus.PENDING_PROOF },
        matchEndedAt: { not: null },
      },
      orderBy: { matchEndedAt: 'desc' },
      select: { roomCode: true },
    });
    return { roomCode: pending?.roomCode ?? null, status: pending ? 'PENDING' : null };
  }

  /** Heartbeat while searching. Also the only way a searcher learns they were paired if sockets drop. */
  async poll(userId: string, now: Date = new Date()): Promise<QueueState> {
    const entry = await this.prisma.mobileQueueEntry.findUnique({
      where: { userId },
    });
    if (entry?.status === MobileQueueStatus.SEARCHING) {
      if (entry.day.getTime() !== todayLagos(now).getTime()) {
        await this.prisma.mobileQueueEntry.updateMany({
          where: { userId, status: MobileQueueStatus.SEARCHING },
          data: { status: MobileQueueStatus.CANCELLED },
        });
        return { state: 'IDLE' };
      }
      await this.prisma.mobileQueueEntry.updateMany({
        where: { userId, status: MobileQueueStatus.SEARCHING },
        data: { lastSeenAt: now },
      });
      await this.tryPair(userId, now);
    }
    return this.state(userId);
  }

  async retryRoom(userId: string): Promise<QueueState> {
    const current = await this.state(userId);
    if (current.state !== 'MATCHED' || current.roomCode) return current;
    if (current.matchStatus !== MatchStatus.SCHEDULED) {
      throw new BadRequestException('This match is no longer awaiting a room.');
    }
    try {
      const { roomCode } = await this.matchRooms.createRoom(current.matchId);
      return { ...current, roomCode };
    } catch (error) {
      // The opponent or lifecycle worker may have created the same room.
      const latest = await this.state(userId);
      if (latest.state !== 'MATCHED' || latest.matchId !== current.matchId || latest.roomCode) {
        return latest;
      }
      this.logger.error(`Room retry failed for ${current.matchId}: ${(error as Error).message}`);
      throw new ServiceUnavailableException('Room unavailable. Your pairing is saved. Try again shortly.');
    }
  }

  async cancel(userId: string): Promise<QueueState> {
    const cancelled = await this.prisma.mobileQueueEntry.updateMany({
      where: { userId, status: MobileQueueStatus.SEARCHING },
      data: { status: MobileQueueStatus.CANCELLED },
    });
    const current = await this.state(userId);
    if (cancelled.count === 0 && current.state === 'MATCHED') {
      throw new BadRequestException(
        'You have already been paired. Go to your match room.',
      );
    }
    return current;
  }

  async state(userId: string): Promise<QueueState> {
    const entry = await this.prisma.mobileQueueEntry.findUnique({
      where: { userId },
    });
    if (!entry) {
      return { state: 'IDLE' };
    }
    if (entry.status === MobileQueueStatus.SEARCHING) {
      return { state: 'SEARCHING', since: entry.createdAt.toISOString() };
    }
    if (entry.status === MobileQueueStatus.MATCHED && entry.matchId) {
      const match = await this.prisma.match.findUnique({
        where: { id: entry.matchId },
        select: {
          id: true,
          status: true,
          player1Id: true,
          player2Id: true,
          matchRoom: { select: { roomCode: true } },
          player1: {
            select: {
              profile: { select: { displayName: true } },
              gamingPlatformLinks: {
                where: { gameVersion: FC_MOBILE_GAME_VERSION },
                select: { platformId: true },
                take: 1,
              },
            },
          },
          player2: {
            select: {
              profile: { select: { displayName: true } },
              gamingPlatformLinks: {
                where: { gameVersion: FC_MOBILE_GAME_VERSION },
                select: { platformId: true },
                take: 1,
              },
            },
          },
        },
      });
      if (match && ACTIVE_MATCH_STATUSES.includes(match.status)) {
        const isP1 = match.player1Id === userId;
        return {
          state: 'MATCHED',
          matchId: match.id,
          roomCode: match.matchRoom?.roomCode ?? null,
          matchStatus: match.status,
          opponent: {
            id: isP1 ? match.player2Id : match.player1Id,
            displayName: opponentFcMobileName(
              isP1 ? match.player2 : match.player1,
            ),
          },
        };
      }
      return { state: 'IDLE', lastMatchId: entry.matchId };
    }
    return { state: 'IDLE' };
  }

  /**
   * Pairs the caller with a random fresh searcher. A global advisory lock serialises pairing so
   * nobody is matched twice. Returns the new match id, or null if nobody was available.
   */
  async tryPair(
    userId: string,
    now: Date = new Date(),
  ): Promise<string | null> {
    const day = todayLagos(now);
    const freshSince = new Date(now.getTime() - QUEUE_HEARTBEAT_SECONDS * 1000);

    const matchId = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('fc_mobile_queue'))::text AS locked`;
      const me = await tx.mobileQueueEntry.findUnique({ where: { userId } });
      if (
        !me ||
        me.status !== MobileQueueStatus.SEARCHING ||
        me.day.getTime() !== day.getTime()
      ) {
        return null;
      }
      const candidates = await tx.mobileQueueEntry.findMany({
        where: {
          status: MobileQueueStatus.SEARCHING,
          day,
          lastSeenAt: { gte: freshSince },
          userId: { not: userId },
        },
        orderBy: { createdAt: 'asc' },
        take: PAIRING_CANDIDATES,
      });
      if (candidates.length === 0) {
        return null;
      }
      const opponent =
        candidates[Math.floor(Math.random() * candidates.length)];
      return this.createDailyMatch(tx, opponent.userId, userId, now);
    });

    if (matchId) {
      try {
        await this.matchRooms.createRoom(matchId);
      } catch (err) {
        // The match lifecycle cron creates rooms for due matches that have none.
        this.logger.error(
          `Room creation failed for FC Mobile match ${matchId}: ${(err as Error).message}`,
        );
      }
    }
    return matchId;
  }

  private async createDailyMatch(
    tx: Prisma.TransactionClient,
    player1Id: string,
    player2Id: string,
    now: Date,
  ): Promise<string> {
    const { leagueId, seasonId } = await this.systemLeague.ensure(tx);
    const match = await tx.match.create({
      data: {
        leagueId,
        seasonId,
        player1Id,
        player2Id,
        scheduledDate: now,
        status: MatchStatus.SCHEDULED,
      },
    });
    await tx.mobileDailyMatch.create({
      data: { matchId: match.id, player1Id, player2Id, pairedAt: now },
    });
    await tx.mobileQueueEntry.updateMany({
      where: { userId: { in: [player1Id, player2Id] } },
      data: { status: MobileQueueStatus.MATCHED, matchId: match.id },
    });
    return match.id;
  }

  private async hasOpenMatchRoom(userId: string): Promise<boolean> {
    const count = await this.prisma.match.count({
      where: {
        OR: [{ player1Id: userId }, { player2Id: userId }],
        status: { in: ACTIVE_MATCH_STATUSES },
        matchRoom: {
          status: { in: [MatchRoomStatus.WAITING, MatchRoomStatus.ACTIVE] },
        },
      },
    });
    return count > 0;
  }
}

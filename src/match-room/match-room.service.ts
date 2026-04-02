import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '../database/prisma.service';
import { MatchGateway } from '../gateway/match.gateway';
import { StreamValidationService } from '../match-proof/stream-validation.service';
import { MatchRoomStreamGateService } from './match-room-stream-gate.service';
import { MatchRoomStatus, MatchStatus, Prisma } from '@prisma/client';
import { MATCH_ROOM_JOIN_WINDOW_MINUTES } from '../common/constants/match-room.constants';
import {
  MatchRoomCreatedEvent,
  MatchRoomBothJoinedEvent,
  MatchRoomExpiredEvent,
  MatchRoomStartedEvent,
  MatchRoomEndedEvent,
} from '../common/events';

const ROOM_EXPIRY_MINUTES = 30;
const PROOF_DEADLINE_MINUTES = 10;
const ROOM_GRACE_MINUTES = 15;
const STREAM_SETUP_MINUTES = 20;

@Injectable()
export class MatchRoomService {
  private readonly logger = new Logger(MatchRoomService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: MatchGateway,
    private readonly eventEmitter: EventEmitter2,
    private readonly streamValidation: StreamValidationService,
    private readonly streamGate: MatchRoomStreamGateService,
  ) {}

  private generateRoomCode(): string {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return code;
  }

  private async allocateUniqueVerificationCode(): Promise<string> {
    const maxAttempts = 20;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const verificationCode = this.generateRoomCode();
      const taken = await this.prisma.matchRoom.findUnique({
        where: { verificationCode },
        select: { id: true },
      });
      if (!taken) return verificationCode;
    }
    throw new Error('Could not allocate unique verificationCode for match room');
  }

  /**
   * On-demand room creation for match participants.
   * Creates a room if the match is within the join window and none exists yet.
   * Returns the room (existing or freshly created) or null when it's too early.
   */
  async ensureRoomForMatch(matchId: string, userId: string) {
    const match = await this.prisma.match.findUnique({
      where: { id: matchId },
      select: {
        id: true,
        player1Id: true,
        player2Id: true,
        status: true,
        scheduledDate: true,
      },
    });

    if (!match) throw new NotFoundException('Match not found');

    if (match.player1Id !== userId && match.player2Id !== userId) {
      throw new ForbiddenException('You are not a participant in this match');
    }

    const now = new Date();
    const joinWindowMs = MATCH_ROOM_JOIN_WINDOW_MINUTES * 60 * 1000;
    const withinWindow =
      match.scheduledDate.getTime() - now.getTime() <= joinWindowMs;
    const matchInFutureOrJustStarted =
      match.status === MatchStatus.SCHEDULED ||
      match.status === MatchStatus.IN_PROGRESS ||
      match.status === MatchStatus.ROOM_ACTIVE;

    if (!withinWindow || !matchInFutureOrJustStarted) {
      const existing = await this.prisma.matchRoom.findUnique({ where: { matchId } });
      if (existing) {
        return this.getRoomByMatchId(matchId);
      }
      return null;
    }

    await this.createRoom(matchId);
    return this.getRoomByMatchId(matchId);
  }

  async createRoom(matchId: string): Promise<{ roomCode: string; matchRoomId: string }> {
    const match = await this.prisma.match.findUnique({
      where: { id: matchId },
      select: { id: true, player1Id: true, player2Id: true, status: true },
    });

    if (!match) throw new NotFoundException('Match not found');

    const existing = await this.prisma.matchRoom.findUnique({ where: { matchId } });
    if (existing) {
      return { roomCode: existing.roomCode, matchRoomId: existing.id };
    }

    let roomCode = this.generateRoomCode();
    let attempts = 0;
    while (attempts < 10) {
      const exists = await this.prisma.matchRoom.findUnique({ where: { roomCode } });
      if (!exists) break;
      roomCode = this.generateRoomCode();
      attempts++;
    }

    const expiresAt = new Date(Date.now() + ROOM_EXPIRY_MINUTES * 60 * 1000);
    const verificationCode = await this.allocateUniqueVerificationCode();

    const data: Prisma.MatchRoomUncheckedCreateInput = {
      matchId,
      roomCode,
      verificationCode,
      status: MatchRoomStatus.WAITING,
      expiresAt,
    };
    const room = await this.prisma.matchRoom.create({ data });

    this.eventEmitter.emit(
      'match.room.created',
      new MatchRoomCreatedEvent(matchId, roomCode, match.player1Id, match.player2Id),
    );

    this.logger.log(`Room ${roomCode} created for match ${matchId}`);
    return { roomCode: room.roomCode, matchRoomId: room.id };
  }

  async joinRoom(roomCode: string, userId: string) {
    const room = await this.prisma.matchRoom.findUnique({
      where: { roomCode },
      include: {
        match: {
          select: { id: true, player1Id: true, player2Id: true, status: true },
        },
        review: {
          select: { decision: true, additionalProofDeadline: true },
        },
      },
    });

    if (!room) throw new NotFoundException('Room not found');

    const isPendingProof = room.match.status === MatchStatus.PENDING_PROOF;
    const isInfoRequested =
      room.review?.decision === 'INFO_REQUESTED' &&
      room.review?.additionalProofDeadline &&
      new Date() < room.review.additionalProofDeadline;
    const inGracePeriod =
      room.matchStartedAt &&
      !room.matchEndedAt &&
      room.createdAt.getTime() +
        (ROOM_EXPIRY_MINUTES + ROOM_GRACE_MINUTES) * 60 * 1000 >
        Date.now();

    if (
      room.status === MatchRoomStatus.EXPIRED &&
      !isPendingProof &&
      !isInfoRequested &&
      !inGracePeriod
    ) {
      throw new BadRequestException('Room has expired');
    }
    if (
      room.status !== MatchRoomStatus.WAITING &&
      room.status !== MatchRoomStatus.ACTIVE &&
      room.status !== MatchRoomStatus.EXPIRED &&
      !isPendingProof
    ) {
      throw new BadRequestException('Room is not accepting joins');
    }

    const { match } = room;
    const isPlayer1 = match.player1Id === userId;
    const isPlayer2 = match.player2Id === userId;
    if (!isPlayer1 && !isPlayer2) {
      throw new ForbiddenException('You are not a participant in this match');
    }

    const updateData: Record<string, Date> = {};
    if (isPlayer1 && !room.playerAJoinedAt) {
      updateData.playerAJoinedAt = new Date();
    } else if (isPlayer2 && !room.playerBJoinedAt) {
      updateData.playerBJoinedAt = new Date();
    }

    if (Object.keys(updateData).length === 0) {
      const bothReady = !!room.playerAJoinedAt && !!room.playerBJoinedAt;
      return { alreadyJoined: true, room, bothReady };
    }

    const otherJoined = isPlayer1 ? room.playerBJoinedAt : room.playerAJoinedAt;
    const bothJoined = !!otherJoined;

    if (bothJoined) {
      updateData.status = MatchRoomStatus.ACTIVE as unknown as Date;
    }

    const streamSetupDeadlineAt = bothJoined
      ? new Date(Date.now() + STREAM_SETUP_MINUTES * 60 * 1000)
      : undefined;

    const updated = await this.prisma.matchRoom.update({
      where: { id: room.id },
      data: {
        ...updateData,
        ...(bothJoined
          ? {
              status: MatchRoomStatus.ACTIVE,
              streamSetupDeadlineAt,
            }
          : {}),
      },
    });

    this.gateway.emitToRoom(roomCode, 'room:player-joined', {
      userId,
      bothReady: bothJoined,
    });

    if (bothJoined && streamSetupDeadlineAt) {
      await this.prisma.match.update({
        where: { id: match.id },
        data: { status: MatchStatus.ROOM_ACTIVE },
      });

      this.gateway.emitToRoom(roomCode, 'room:both-ready', {
        roomCode,
        matchId: match.id,
        streamSetupDeadlineAt: streamSetupDeadlineAt.toISOString(),
      });

      this.eventEmitter.emit(
        'match.room.both_joined',
        new MatchRoomBothJoinedEvent(match.id, roomCode, match.player1Id, match.player2Id),
      );
    }

    return { alreadyJoined: false, room: updated, bothReady: bothJoined };
  }

  async leaveRoom(roomCode: string, userId: string) {
    const room = await this.prisma.matchRoom.findUnique({
      where: { roomCode },
      include: {
        match: {
          select: { id: true, player1Id: true, player2Id: true, status: true },
        },
      },
    });

    if (!room) throw new NotFoundException('Room not found');
    if (room.status === MatchRoomStatus.EXPIRED || room.status === MatchRoomStatus.COMPLETED) {
      throw new BadRequestException('Cannot leave a room that is expired or completed');
    }
    if (room.matchStartedAt) {
      throw new BadRequestException('Cannot leave after the match has started');
    }

    const { match } = room;
    const isPlayer1 = match.player1Id === userId;
    const isPlayer2 = match.player2Id === userId;
    if (!isPlayer1 && !isPlayer2) {
      throw new ForbiddenException('You are not a participant in this match');
    }

    const alreadyLeft = isPlayer1
      ? !room.playerAJoinedAt
      : !room.playerBJoinedAt;
    if (alreadyLeft) {
      throw new BadRequestException('You have not joined this room');
    }

    await this.prisma.matchRoom.update({
      where: { id: room.id },
      data: {
        ...(isPlayer1
          ? { playerAJoinedAt: null }
          : { playerBJoinedAt: null }),
        status: MatchRoomStatus.WAITING,
        streamSetupDeadlineAt: null,
        player1StreamPlatform: null,
        player1StreamSubject: null,
        player1StreamActivatedAt: null,
        player2StreamPlatform: null,
        player2StreamSubject: null,
        player2StreamActivatedAt: null,
        streamGateLiveSince: null,
        streamGateConsecutiveLive: 0,
        streamFeaturedTwitchLogin: null,
        streamFeaturedYoutubeVideoId: null,
        streamLastProbeAt: null,
      },
    });

    if (match.status === MatchStatus.ROOM_ACTIVE) {
      await this.prisma.match.update({
        where: { id: match.id },
        data: { status: MatchStatus.IN_PROGRESS },
      });
    }

    this.gateway.emitToRoom(roomCode, 'room:player-left', {
      userId,
      roomCode,
    });

    this.logger.log(`Player ${userId} left room ${roomCode}`);
    return { left: true };
  }

  async startMatch(roomCode: string, userId: string) {
    const room = await this.prisma.matchRoom.findUnique({
      where: { roomCode },
      include: {
        match: { select: { id: true, player1Id: true, player2Id: true } },
      },
    });

    if (!room) throw new NotFoundException('Room not found');
    if (room.status !== MatchRoomStatus.ACTIVE) {
      throw new BadRequestException('Room is not active. Both players must join first.');
    }
    if (room.matchStartedAt) {
      throw new BadRequestException('Match already started');
    }

    const { match } = room;
    if (match.player1Id !== userId && match.player2Id !== userId) {
      throw new ForbiddenException('You are not a participant in this match');
    }

    await this.streamGate.assertKickoffAllowed(roomCode);

    const now = new Date();
    await this.prisma.matchRoom.update({
      where: { id: room.id },
      data: { matchStartedAt: now },
    });

    await this.prisma.match.update({
      where: { id: match.id },
      data: { status: MatchStatus.IN_PROGRESS },
    });

    this.gateway.emitToRoom(roomCode, 'room:match-started', {
      roomCode,
      matchId: match.id,
      startedAt: now.toISOString(),
    });

    this.gateway.broadcastToScoresFeed('scores:match-started', {
      matchId: match.id,
    });

    this.eventEmitter.emit(
      'match.room.started',
      new MatchRoomStartedEvent(match.id, roomCode),
    );

    return { startedAt: now };
  }

  async endMatch(
    roomCode: string,
    userId: string,
    player1Score: number,
    player2Score: number,
  ) {
    const room = await this.prisma.matchRoom.findUnique({
      where: { roomCode },
      include: {
        match: { select: { id: true, player1Id: true, player2Id: true } },
      },
    });

    if (!room) throw new NotFoundException('Room not found');
    if (!room.matchStartedAt) {
      throw new BadRequestException('Match has not started yet');
    }
    if (room.matchEndedAt) {
      throw new BadRequestException('Match already ended');
    }

    const { match } = room;
    if (match.player1Id !== userId && match.player2Id !== userId) {
      throw new ForbiddenException('You are not a participant in this match');
    }

    const now = new Date();
    const proofDeadline = new Date(now.getTime() + PROOF_DEADLINE_MINUTES * 60 * 1000);

    await this.prisma.matchRoom.update({
      where: { id: room.id },
      data: {
        matchEndedAt: now,
        proofDeadline,
        livePlayer1Score: player1Score,
        livePlayer2Score: player2Score,
      },
    });

    await this.prisma.match.update({
      where: { id: match.id },
      data: { status: MatchStatus.PENDING_PROOF },
    });

    this.gateway.emitToRoom(roomCode, 'room:match-ended', {
      roomCode,
      matchId: match.id,
      endedAt: now.toISOString(),
      proofDeadline: proofDeadline.toISOString(),
      player1Score,
      player2Score,
    });

    this.gateway.broadcastToScoresFeed('scores:match-ended', {
      matchId: match.id,
      player1Score,
      player2Score,
    });

    this.eventEmitter.emit(
      'match.room.ended',
      new MatchRoomEndedEvent(match.id, roomCode, room.id),
    );

    return { endedAt: now, proofDeadline };
  }

  async submitStreamForRoom(
    roomCode: string,
    userId: string,
    streamUrl: string,
  ): Promise<{ streamId: string; isValid: boolean; error?: string }> {
    const room = await this.prisma.matchRoom.findUnique({
      where: { roomCode },
      include: {
        match: { select: { player1Id: true, player2Id: true } },
      },
    });

    if (!room) throw new NotFoundException('Room not found');

    const { match } = room;
    if (match.player1Id !== userId && match.player2Id !== userId) {
      throw new ForbiddenException('You are not a participant in this match');
    }

    return this.streamValidation.submitStream(room.id, userId, streamUrl.trim());
  }

  async getRoomByCode(roomCode: string) {
    const room = await this.prisma.matchRoom.findUnique({
      where: { roomCode },
      include: {
        match: {
          select: {
            id: true,
            leagueId: true,
            player1Id: true,
            player2Id: true,
            status: true,
            player1: { select: { id: true, profile: { select: { displayName: true } } } },
            player2: { select: { id: true, profile: { select: { displayName: true } } } },
          },
        },
        proofs: { select: { id: true, playerId: true, proofType: true, submittedAt: true, validationStatus: true } },
        streams: {
          select: {
            id: true,
            playerId: true,
            streamUrl: true,
            platform: true,
            validationStatus: true,
            validationError: true,
            createdAt: true,
          },
          orderBy: { createdAt: 'desc' },
        },
        review: { select: { decision: true, additionalProofDeadline: true, notes: true } },
      },
    });

    if (!room) throw new NotFoundException('Room not found');
    return room;
  }

  private findRoomByMatch(matchId: string) {
    return this.prisma.matchRoom.findUnique({
      where: { matchId },
      include: {
        match: {
          select: {
            id: true,
            leagueId: true,
            player1Id: true,
            player2Id: true,
            status: true,
            scheduledDate: true,
            player1: { select: { id: true, profile: { select: { displayName: true } } } },
            player2: { select: { id: true, profile: { select: { displayName: true } } } },
          },
        },
        proofs: true,
        review: { select: { decision: true, additionalProofDeadline: true, notes: true } },
      },
    });
  }

  async getRoomByMatchId(matchId: string) {
    let room = await this.findRoomByMatch(matchId);

    if (!room) {
      const match = await this.prisma.match.findUnique({
        where: { id: matchId },
        select: { id: true, status: true, scheduledDate: true },
      });
      if (match) {
        const now = Date.now();
        const joinWindowMs = MATCH_ROOM_JOIN_WINDOW_MINUTES * 60 * 1000;
        const withinWindow = match.scheduledDate.getTime() - now <= joinWindowMs;
        const eligible =
          match.status === MatchStatus.SCHEDULED ||
          match.status === MatchStatus.IN_PROGRESS;
        if (withinWindow && eligible) {
          try {
            await this.createRoom(matchId);
            room = await this.findRoomByMatch(matchId);
          } catch {
            // createRoom may fail (race, etc.) — next poll retries
          }
        }
      }
    }

    return room;
  }

  async activateStreamForRoom(
    roomCode: string,
    userId: string,
    platform: 'TWITCH' | 'YOUTUBE',
  ) {
    return this.streamGate.activateStream(roomCode, userId, platform);
  }

  async getStreamGateSnapshot(roomCode: string) {
    return this.streamGate.probeByRoomCode(roomCode);
  }

  @Cron('*/1 * * * *')
  async expireStaleRooms() {
    const now = new Date();
    const staleRooms = await this.prisma.matchRoom.findMany({
      where: {
        status: { in: [MatchRoomStatus.WAITING, MatchRoomStatus.ACTIVE] },
        expiresAt: { lte: now },
      },
      select: {
        id: true,
        roomCode: true,
        expiresAt: true,
        createdAt: true,
        matchStartedAt: true,
        matchEndedAt: true,
        match: { select: { id: true, status: true } },
      },
    });

    for (const room of staleRooms) {
      if (room.matchStartedAt && !room.matchEndedAt) {
        const originalExpiry =
          room.createdAt.getTime() + ROOM_EXPIRY_MINUTES * 60 * 1000;
        const graceEnd = originalExpiry + ROOM_GRACE_MINUTES * 60 * 1000;

        if (now.getTime() < graceEnd) {
          if (room.expiresAt.getTime() < graceEnd) {
            await this.prisma.matchRoom.update({
              where: { id: room.id },
              data: { expiresAt: new Date(graceEnd) },
            });
          }
          this.logger.debug(
            `Room ${room.roomCode} in grace period (match started, not ended). Grace ends at ${new Date(graceEnd).toISOString()}`,
          );
          continue;
        }
      }

      await this.prisma.matchRoom.update({
        where: { id: room.id },
        data: { status: MatchRoomStatus.EXPIRED },
      });

      const matchStatus = room.match.status;
      if (
        matchStatus === MatchStatus.ROOM_ACTIVE ||
        matchStatus === MatchStatus.IN_PROGRESS
      ) {
        await this.prisma.match.update({
          where: { id: room.match.id },
          data: { status: MatchStatus.COMPLETED },
        });
      }

      this.gateway.emitToRoom(room.roomCode, 'room:expired', {
        roomCode: room.roomCode,
        matchId: room.match.id,
      });

      this.eventEmitter.emit(
        'match.room.expired',
        new MatchRoomExpiredEvent(room.match.id, room.roomCode),
      );

      this.logger.warn(`Room ${room.roomCode} expired for match ${room.match.id}`);
    }
  }
}

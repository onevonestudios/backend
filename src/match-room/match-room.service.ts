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
import {
  MatchRoomStatus,
  MatchStatus,
  ResultStatus,
  RoomForfeitType,
  AuditAction,
  Prisma,
  StreamPlatform,
} from '@prisma/client';
import { MATCH_ROOM_JOIN_WINDOW_MINUTES, FORFEIT_WINDOW_MINUTES } from '../common/constants/match-room.constants';
import {
  MatchRoomCreatedEvent,
  MatchRoomBothJoinedEvent,
  MatchRoomExpiredEvent,
  MatchRoomStartedEvent,
  MatchRoomEndedEvent,
  MatchResultConfirmedEvent,
} from '../common/events';

const ROOM_EXPIRY_MINUTES = 30;
const PROOF_DEADLINE_MINUTES = 10;
const ROOM_GRACE_MINUTES = 15;
const STREAM_SETUP_MINUTES = 20;

const MATCH_ROOM_STREAMS_SELECT = {
  id: true,
  playerId: true,
  streamUrl: true,
  platform: true,
  streamId: true,
  vodAvailable: true,
  validationStatus: true,
  validationError: true,
  createdAt: true,
} as const;

type MatchRoomStreamRow = {
  playerId: string;
  streamUrl: string;
  platform: StreamPlatform;
  streamId: string | null;
  vodAvailable: boolean;
  createdAt: Date;
};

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

  private replayUrlFromStream(stream: MatchRoomStreamRow): string | null {
    if (stream.platform === StreamPlatform.TWITCH) {
      if (/\/videos\/\d+/.test(stream.streamUrl)) {
        const u = stream.streamUrl.trim();
        return u.startsWith('http') ? u : `https://${u}`;
      }
      if (
        stream.vodAvailable &&
        stream.streamId &&
        /^\d+$/.test(stream.streamId)
      ) {
        return `https://www.twitch.tv/videos/${stream.streamId}`;
      }
      return null;
    }
    if (stream.platform === StreamPlatform.YOUTUBE) {
      const u = stream.streamUrl.trim();
      if (u.includes('youtube.com') || u.includes('youtu.be')) {
        return u.startsWith('http') ? u : `https://${u}`;
      }
      return null;
    }
    return null;
  }

  private attachReplayUrlsToRoom<
    T extends {
      streams: MatchRoomStreamRow[];
      match: { player1Id: string; player2Id: string };
    },
  >(
    room: T,
  ): T & { player1ReplayUrl: string | null; player2ReplayUrl: string | null } {
    const latestFor = (playerId: string) =>
      room.streams
        .filter(
          (s) =>
            s.playerId === playerId &&
            (s.platform === StreamPlatform.TWITCH ||
              s.platform === StreamPlatform.YOUTUBE),
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];

    const p1s = latestFor(room.match.player1Id);
    const p2s = latestFor(room.match.player2Id);

    return {
      ...room,
      player1ReplayUrl: p1s ? this.replayUrlFromStream(p1s) : null,
      player2ReplayUrl: p2s ? this.replayUrlFromStream(p2s) : null,
    };
  }

  /**
   * Stream activation stores Twitch login on the room but does not create {@link MatchStream} rows.
   * Those rows are required to resolve VOD URLs; create a channel URL row on demand.
   */
  private async ensureImplicitTwitchStreamsFromActivation(room: {
    id: string;
    player1StreamPlatform: StreamPlatform | null;
    player1StreamSubject: string | null;
    player2StreamPlatform: StreamPlatform | null;
    player2StreamSubject: string | null;
    match: { player1Id: string; player2Id: string };
  }): Promise<void> {
    const ensure = async (
      platform: StreamPlatform | null,
      subject: string | null,
      playerId: string,
    ) => {
      if (platform !== StreamPlatform.TWITCH || !subject?.trim()) return;
      const login = subject.replace(/^#/, '').toLowerCase();
      if (!/^[a-zA-Z0-9_]{3,25}$/.test(login)) return;
      const exists = await this.prisma.matchStream.findFirst({
        where: {
          matchRoomId: room.id,
          playerId,
          platform: StreamPlatform.TWITCH,
        },
      });
      if (exists) return;
      await this.prisma.matchStream.create({
        data: {
          matchRoomId: room.id,
          playerId,
          platform: StreamPlatform.TWITCH,
          streamUrl: `https://www.twitch.tv/${login}`,
        },
      });
    };

    await ensure(
      room.player1StreamPlatform,
      room.player1StreamSubject,
      room.match.player1Id,
    );
    await ensure(
      room.player2StreamPlatform,
      room.player2StreamSubject,
      room.match.player2Id,
    );
  }

  /**
   * YouTube activation stores channel id on the room but may not create {@link MatchStream} rows.
   * Create a canonical channel URL row so replay resolution can map to `watch?v=` after the stream.
   */
  private async ensureImplicitYouTubeStreamsFromActivation(room: {
    id: string;
    player1StreamPlatform: StreamPlatform | null;
    player1StreamSubject: string | null;
    player2StreamPlatform: StreamPlatform | null;
    player2StreamSubject: string | null;
    match: { player1Id: string; player2Id: string };
  }): Promise<void> {
    const ensure = async (
      platform: StreamPlatform | null,
      subject: string | null,
      playerId: string,
    ) => {
      if (platform !== StreamPlatform.YOUTUBE || !subject?.trim()) return;
      const cid = subject.trim();
      if (!/^UC[a-zA-Z0-9_-]{10,}$/.test(cid)) return;
      const exists = await this.prisma.matchStream.findFirst({
        where: {
          matchRoomId: room.id,
          playerId,
          platform: StreamPlatform.YOUTUBE,
        },
      });
      if (exists) return;
      await this.prisma.matchStream.create({
        data: {
          matchRoomId: room.id,
          playerId,
          platform: StreamPlatform.YOUTUBE,
          streamUrl: `https://www.youtube.com/channel/${cid}`,
        },
      });
    };

    await ensure(
      room.player1StreamPlatform,
      room.player1StreamSubject,
      room.match.player1Id,
    );
    await ensure(
      room.player2StreamPlatform,
      room.player2StreamSubject,
      room.match.player2Id,
    );
  }

  /** Refresh Twitch/YouTube rows to VOD/watch URLs after a match (VODs may lag the end of broadcast). */
  private async syncAllStreamRecordingsForReplay(matchRoomId: string): Promise<void> {
    const streams = await this.prisma.matchStream.findMany({
      where: { matchRoomId },
      select: { id: true, platform: true, streamUrl: true },
    });
    for (const s of streams) {
      if (s.platform === StreamPlatform.TWITCH) {
        if (!/\/videos\/\d+/.test(s.streamUrl)) {
          await this.streamValidation.syncTwitchStreamRecording(s.id);
        }
      } else if (s.platform === StreamPlatform.YOUTUBE) {
        if (!/youtube\.com\/watch\?v=/.test(s.streamUrl) && !/youtu\.be\//.test(s.streamUrl)) {
          await this.streamValidation.syncYouTubeStreamRecording(s.id);
        }
      }
    }
  }

  async refreshStreamReplays(roomCode: string, userId: string) {
    const room = await this.loadRoomForReplayEnrichment(roomCode);
    if (!room) throw new NotFoundException('Room not found');

    const { player1Id, player2Id } = room.match;
    if (player1Id !== userId && player2Id !== userId) {
      throw new ForbiddenException('You are not a participant in this match');
    }

    await this.ensureImplicitTwitchStreamsFromActivation(room);
    await this.ensureImplicitYouTubeStreamsFromActivation(room);

    const twitchStreams = await this.prisma.matchStream.findMany({
      where: { matchRoomId: room.id, platform: StreamPlatform.TWITCH },
    });

    for (const s of twitchStreams) {
      await this.streamValidation.syncTwitchStreamRecording(s.id);
      await this.streamValidation.validateStream(s.id);
    }

    const youtubeStreams = await this.prisma.matchStream.findMany({
      where: { matchRoomId: room.id, platform: StreamPlatform.YOUTUBE },
    });

    for (const s of youtubeStreams) {
      await this.streamValidation.syncYouTubeStreamRecording(s.id);
      await this.streamValidation.validateStream(s.id);
    }

    const reloaded = await this.loadRoomForReplayEnrichment(roomCode);
    if (!reloaded) throw new NotFoundException('Room not found');
    return this.enrichRoomWithReplayUrls(reloaded, { bypassCache: true });
  }

  /**
   * Resolve replay watch URLs for admin match review (no participant check).
   * Ensures implicit Twitch channel rows from stream activation, optionally syncs Twitch VOD metadata.
   */
  async getReplayLinksForAdminMatchReview(
    matchRoomId: string,
    options: { bypassCache: boolean; syncTwitchVods: boolean },
  ): Promise<{
    player1ReplayUrl: string | null;
    player2ReplayUrl: string | null;
    broadcastReplayUrl: string | null;
  } | null> {
    const row = await this.prisma.matchRoom.findUnique({
      where: { id: matchRoomId },
      select: { roomCode: true, id: true },
    });
    if (!row) return null;

    let room = await this.loadRoomForReplayEnrichment(row.roomCode);
    if (!room) return null;

    await this.ensureImplicitTwitchStreamsFromActivation(room);

    let current = await this.loadRoomForReplayEnrichment(row.roomCode);
    if (!current) return null;

    if (options.syncTwitchVods) {
      const twitchStreams = await this.prisma.matchStream.findMany({
        where: { matchRoomId: current.id, platform: StreamPlatform.TWITCH },
      });
      for (const s of twitchStreams) {
        await this.streamValidation.syncTwitchStreamRecording(s.id);
        await this.streamValidation.validateStream(s.id);
      }
      const reloaded = await this.loadRoomForReplayEnrichment(row.roomCode);
      if (!reloaded) return null;
      current = reloaded;
    }

    const enriched = await this.enrichRoomWithReplayUrls(current, {
      bypassCache: options.bypassCache,
    });

    const broadcastReplayUrl = enriched.streamFeaturedYoutubeVideoId
      ? `https://www.youtube.com/watch?v=${enriched.streamFeaturedYoutubeVideoId}`
      : null;

    return {
      player1ReplayUrl: enriched.player1ReplayUrl,
      player2ReplayUrl: enriched.player2ReplayUrl,
      broadcastReplayUrl,
    };
  }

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
      select: { id: true, player1Id: true, player2Id: true, status: true, scheduledDate: true },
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

    const now = Date.now();
    const forfeitDeadline = Math.max(match.scheduledDate.getTime(), now) + FORFEIT_WINDOW_MINUTES * 60 * 1000;
    const expiresAt = new Date(Math.min(now + ROOM_EXPIRY_MINUTES * 60 * 1000, forfeitDeadline));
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
      !inGracePeriod &&
      room.match.status !== MatchStatus.COMPLETED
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

    if (match.status === MatchStatus.COMPLETED) {
      const snapshot = await this.getRoomByCode(room.roomCode);
      return { alreadyJoined: true, room: snapshot, bothReady: false };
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

    const roomForStreams = await this.prisma.matchRoom.findUnique({
      where: { id: room.id },
      select: {
        id: true,
        player1StreamPlatform: true,
        player1StreamSubject: true,
        player2StreamPlatform: true,
        player2StreamSubject: true,
        match: { select: { player1Id: true, player2Id: true } },
      },
    });
    if (roomForStreams) {
      await this.ensureImplicitTwitchStreamsFromActivation(roomForStreams);
      await this.ensureImplicitYouTubeStreamsFromActivation(roomForStreams);
    }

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

  private async loadRoomForReplayEnrichment(roomCode: string) {
    return this.prisma.matchRoom.findUnique({
      where: { roomCode },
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
            result: {
              select: {
                id: true,
                status: true,
                player1Score: true,
                player2Score: true,
              },
            },
          },
        },
        proofs: { select: { id: true, playerId: true, proofType: true, submittedAt: true, validationStatus: true } },
        streams: {
          select: { ...MATCH_ROOM_STREAMS_SELECT },
          orderBy: { createdAt: 'desc' },
        },
        review: { select: { decision: true, additionalProofDeadline: true, notes: true } },
      },
    });
  }

  private async enrichRoomWithReplayUrls<
    T extends NonNullable<Awaited<ReturnType<MatchRoomService['loadRoomForReplayEnrichment']>>>,
  >(
    room: T,
    opts: { bypassCache: boolean },
  ): Promise<T & { player1ReplayUrl: string | null; player2ReplayUrl: string | null }> {
    let player1ReplayUrl: string | null = null;
    let player2ReplayUrl: string | null = null;

    if (!room.matchEndedAt) {
      return { ...room, player1ReplayUrl, player2ReplayUrl };
    }

    const { player1Id, player2Id } = room.match;
    const latestStreamFor = (playerId: string) => {
      const rows = room.streams.filter(
        (s) =>
          s.playerId === playerId &&
          (s.platform === StreamPlatform.TWITCH ||
            s.platform === StreamPlatform.YOUTUBE),
      );
      if (rows.length === 0) return undefined;
      return rows.reduce((a, b) =>
        a.createdAt.getTime() >= b.createdAt.getTime() ? a : b,
      );
    };

    if (
      room.player1StreamPlatform === StreamPlatform.TWITCH ||
      room.player1StreamPlatform === StreamPlatform.YOUTUBE
    ) {
      const s = latestStreamFor(player1Id);
      if (s && (s.platform === StreamPlatform.TWITCH || s.platform === StreamPlatform.YOUTUBE)) {
        player1ReplayUrl = await this.streamValidation.resolveReplayWatchUrl(
          s.platform,
          s.streamUrl,
          opts.bypassCache,
        );
      }
    }

    if (
      room.player2StreamPlatform === StreamPlatform.TWITCH ||
      room.player2StreamPlatform === StreamPlatform.YOUTUBE
    ) {
      const s = latestStreamFor(player2Id);
      if (s && (s.platform === StreamPlatform.TWITCH || s.platform === StreamPlatform.YOUTUBE)) {
        player2ReplayUrl = await this.streamValidation.resolveReplayWatchUrl(
          s.platform,
          s.streamUrl,
          opts.bypassCache,
        );
      }
    }

    return { ...room, player1ReplayUrl, player2ReplayUrl };
  }

  async getRoomByCode(roomCode: string) {
    let room = await this.loadRoomForReplayEnrichment(roomCode);
    if (!room) throw new NotFoundException('Room not found');
    if (room.matchEndedAt) {
      await this.syncAllStreamRecordingsForReplay(room.id);
      const reloaded = await this.loadRoomForReplayEnrichment(roomCode);
      if (!reloaded) throw new NotFoundException('Room not found');
      room = reloaded;
    }
    return this.enrichRoomWithReplayUrls(room, {
      bypassCache: !!room.matchEndedAt,
    });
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
            result: {
              select: {
                id: true,
                status: true,
                player1Score: true,
                player2Score: true,
              },
            },
          },
        },
        proofs: true,
        streams: {
          select: { ...MATCH_ROOM_STREAMS_SELECT },
          orderBy: { createdAt: 'desc' },
        },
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

    if (!room) return null;
    return this.attachReplayUrlsToRoom(room);
  }

  async getRoomForfeitDetail(matchId: string) {
    const room = await this.prisma.matchRoom.findUnique({
      where: { matchId },
      select: {
        id: true,
        roomCode: true,
        status: true,
        createdAt: true,
        expiresAt: true,
        playerAJoinedAt: true,
        playerBJoinedAt: true,
        matchStartedAt: true,
        forfeitType: true,
        forfeitResolvedAt: true,
        forfeitWinnerId: true,
        match: {
          select: {
            id: true,
            scheduledDate: true,
            status: true,
            leagueId: true,
            seasonId: true,
            player1: { select: { id: true, profile: { select: { displayName: true } } } },
            player2: { select: { id: true, profile: { select: { displayName: true } } } },
            result: {
              select: {
                player1Score: true,
                player2Score: true,
                status: true,
                confirmedAt: true,
              },
            },
            league: { select: { name: true } },
            season: { select: { name: true } },
          },
        },
      },
    });

    if (!room) throw new NotFoundException('Match room not found');

    return room;
  }

  async activateStreamForRoom(
    roomCode: string,
    userId: string,
    platform: 'TWITCH' | 'YOUTUBE',
  ) {
    return this.streamGate.activateStream(roomCode, userId, platform);
  }

  async getStreamGateSnapshot(roomCode: string, viewerUserId?: string | null) {
    return this.streamGate.probeByRoomCode(roomCode, viewerUserId);
  }

  /**
   * Every minute: resolve WAITING rooms that have passed the forfeit deadline
   * (max(match.scheduledDate, room.createdAt) + FORFEIT_WINDOW_MINUTES).
   *
   * - One player joined → opponent_no_show, 3-0 win for the present player.
   * - Neither joined → mutual_no_show, 0-0 draw.
   */
  @Cron('*/1 * * * *')
  async resolveForfeitRooms() {
    const now = new Date();

    const candidates = await this.prisma.matchRoom.findMany({
      where: {
        status: MatchRoomStatus.WAITING,
        matchStartedAt: null,
        forfeitType: RoomForfeitType.NONE,
        match: {
          status: { in: [MatchStatus.IN_PROGRESS, MatchStatus.ROOM_ACTIVE, MatchStatus.SCHEDULED] },
          result: null,
        },
      },
      select: {
        id: true,
        roomCode: true,
        createdAt: true,
        playerAJoinedAt: true,
        playerBJoinedAt: true,
        match: {
          select: {
            id: true,
            leagueId: true,
            seasonId: true,
            player1Id: true,
            player2Id: true,
            scheduledDate: true,
          },
        },
      },
    });

    for (const room of candidates) {
      const deadlineMs =
        Math.max(room.match.scheduledDate.getTime(), room.createdAt.getTime()) +
        FORFEIT_WINDOW_MINUTES * 60 * 1000;

      if (now.getTime() < deadlineMs) continue;

      const playerAJoined = !!room.playerAJoinedAt;
      const playerBJoined = !!room.playerBJoinedAt;

      if (playerAJoined && playerBJoined) continue;

      const isMutual = !playerAJoined && !playerBJoined;
      const forfeitType = isMutual
        ? RoomForfeitType.MUTUAL_NO_SHOW
        : RoomForfeitType.OPPONENT_NO_SHOW;

      let player1Score: number;
      let player2Score: number;
      let forfeitWinnerId: string | null;

      if (isMutual) {
        player1Score = 0;
        player2Score = 0;
        forfeitWinnerId = null;
      } else if (playerAJoined) {
        player1Score = 3;
        player2Score = 0;
        forfeitWinnerId = room.match.player1Id;
      } else {
        player1Score = 0;
        player2Score = 3;
        forfeitWinnerId = room.match.player2Id;
      }

      try {
        await this.prisma.$transaction(async (tx) => {
          await tx.matchRoom.update({
            where: { id: room.id },
            data: {
              status: MatchRoomStatus.EXPIRED,
              forfeitType,
              forfeitResolvedAt: now,
              forfeitWinnerId,
            },
          });

          const createdResult = await tx.matchResult.create({
            data: {
              matchId: room.match.id,
              player1Score,
              player2Score,
              submittedBy: room.match.player1Id,
              confirmedBy: room.match.player1Id,
              status: ResultStatus.FORFEIT,
              confirmedAt: now,
            },
          });

          await tx.match.update({
            where: { id: room.match.id },
            data: {
              status: MatchStatus.COMPLETED,
              resultId: createdResult.id,
            },
          });

          await tx.auditLog.create({
            data: {
              actorId: room.match.player1Id,
              action: AuditAction.MATCH_FORFEIT_RESOLVED,
              entityType: 'Match',
              entityId: room.match.id,
              details: {
                roomCode: room.roomCode,
                forfeitType,
                forfeitWinnerId,
                player1Score,
                player2Score,
              } as Prisma.InputJsonValue,
            },
          });
        });

        this.gateway.emitToRoom(room.roomCode, 'room:forfeit', {
          roomCode: room.roomCode,
          matchId: room.match.id,
          forfeitType,
          forfeitWinnerId,
          player1Score,
          player2Score,
        });

        this.eventEmitter.emit(
          'match.result.confirmed',
          new MatchResultConfirmedEvent(
            room.match.id,
            room.match.leagueId,
            room.match.seasonId,
            room.match.player1Id,
            room.match.player2Id,
            player1Score,
            player2Score,
            room.match.player1Id,
            false,
            {
              kind: isMutual ? 'mutual' : 'opponent_no_show',
              winnerId: forfeitWinnerId ?? undefined,
            },
          ),
        );

        this.logger.warn(
          `Room ${room.roomCode} resolved as ${forfeitType} forfeit for match ${room.match.id} (${player1Score}-${player2Score})`,
        );
      } catch (err) {
        this.logger.error(
          `Failed to resolve forfeit for room ${room.roomCode}: ${(err as Error).message}`,
        );
      }
    }
  }

  @Cron('*/1 * * * *')
  async expireStaleRooms() {
    const now = new Date();
    const staleRooms = await this.prisma.matchRoom.findMany({
      where: {
        status: { in: [MatchRoomStatus.WAITING, MatchRoomStatus.ACTIVE] },
        expiresAt: { lte: now },
        forfeitType: RoomForfeitType.NONE,
      },
      select: {
        id: true,
        roomCode: true,
        status: true,
        expiresAt: true,
        createdAt: true,
        matchStartedAt: true,
        matchEndedAt: true,
        match: { select: { id: true, status: true, result: { select: { id: true } } } },
      },
    });

    for (const room of staleRooms) {
      if (room.match.result) continue;

      // Do not bare-expire pre-match waiting rooms: resolveForfeitRooms creates the
      // FORFEIT result and EXPIRED status on the same deadline. Running this first
      // would leave EXPIRED with no result and the forfeit cron would skip the room.
      if (room.status === MatchRoomStatus.WAITING && !room.matchStartedAt) {
        continue;
      }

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

      // Do not set Match → COMPLETED here: completion is driven by the match room result
      // flow (forfeit resolution, endMatch / proof / review), not room expiry alone.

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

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
import { VodAnalysisQueueService } from '../match-proof/vod-analysis-queue.service';
import { MatchRoomStreamGateService } from './match-room-stream-gate.service';
import {
  type MatchRoom,
  MatchRoomStatus,
  MatchStatus,
  ResultStatus,
  RoomForfeitType,
  AuditAction,
  Prisma,
  ReviewDecision,
  StreamPlatform,
  ScoreAgreementStatus,
  ProofValidationStatus,
  NotificationType,
} from '@prisma/client';
import type { MatchRoomSideDto } from './dto/set-stream-presentation.dto';
import { unstartedCancelForfeit } from './unstarted-cancel.util';
import { holdMobileScore, redactSealedScores } from './mobile-score-report';
import { mobileRoomUrl } from './mobile-room-url';
import { MATCH_ROOM_JOIN_WINDOW_MINUTES, FORFEIT_WINDOW_MINUTES } from '../common/constants/match-room.constants';
import { FC_MOBILE_GAME_VERSION } from '../fc-mobile/fc-mobile.helpers';
import {
  MatchRoomCreatedEvent,
  MatchRoomBothJoinedEvent,
  MatchRoomExpiredEvent,
  MatchRoomStartedEvent,
  MatchRoomEndedEvent,
  MatchResultConfirmedEvent,
} from '../common/events';
import { AnalyticsService } from '../analytics/analytics.service';
import { ConfigService } from '../config/config.service';
import { NotificationsService } from '../notifications/notifications.service';
import { MatchRoomFeedbackService } from '../match-room-feedback/match-room-feedback.service';

const ROOM_EXPIRY_MINUTES = 30;

/** Optional narrowing for {@link MatchRoomService.adminSearchMatchRooms}. */
export type AdminMatchRoomSearchFilters = {
  hasStream?: boolean;
  matchEnded?: boolean;
  matchStatus?: MatchStatus;
  roomStatus?: MatchRoomStatus;
  /** Use `NONE` to require no `MatchReview` row. */
  reviewDecision?: ReviewDecision | 'NONE';
};

export function hasAnyAdminMatchRoomSearchFilter(
  f?: AdminMatchRoomSearchFilters,
): boolean {
  if (!f) return false;
  return Boolean(
    f.hasStream ||
    f.matchEnded ||
    f.matchStatus ||
    f.roomStatus ||
    f.reviewDecision,
  );
}

function matchRoomAdminSearchFilterAnd(
  filters?: AdminMatchRoomSearchFilters,
): Prisma.MatchRoomWhereInput[] {
  if (!filters) return [];
  const and: Prisma.MatchRoomWhereInput[] = [];
  if (filters.hasStream) {
    and.push({
      OR: [
        { player1StreamActivatedAt: { not: null } },
        { player2StreamActivatedAt: { not: null } },
        { streams: { some: {} } },
      ],
    });
  }
  if (filters.matchEnded) {
    and.push({ matchEndedAt: { not: null } });
  }
  if (filters.roomStatus) {
    and.push({ status: filters.roomStatus });
  }
  if (filters.reviewDecision === 'NONE') {
    and.push({ review: null });
  } else if (filters.reviewDecision) {
    and.push({ review: { decision: filters.reviewDecision } });
  }
  return and;
}

function matchRoomPresentationComplete(room: {
  player1Side: unknown;
  player2Side: unknown;
  player1KitColor: string | null;
  player2KitColor: string | null;
}): boolean {
  return (
    room.player1Side != null &&
    room.player2Side != null &&
    Boolean(room.player1KitColor?.trim()) &&
    Boolean(room.player2KitColor?.trim())
  );
}

const MATCH_ROOM_PLAYER_SELECT = {
  id: true,
  profile: { select: { displayName: true } },
  gamingPlatformLinks: {
    where: { gameVersion: FC_MOBILE_GAME_VERSION },
    select: { platformId: true },
    take: 1,
  },
} as const;
const PROOF_DEADLINE_MINUTES = 10;
const ROOM_GRACE_MINUTES = 15;
/**
 * Time both players have, after joining the room, to activate their stream
 * and clear the stream gate before kickoff. Env-overridable so we can tune
 * per-environment (e.g. tighter in staging soak tests) without a redeploy.
 * Default raised to 60 mins (was 20) to account for players who routinely
 * troubleshoot OBS / Twitch settings live, instead of forfeiting them.
 */
const STREAM_SETUP_MINUTES = parseInt(
  process.env.STREAM_SETUP_MINUTES ?? '60',
  10,
);
/** If room is fully kickoff-ready but players don't click Start, auto-start after this delay. */
const AUTO_START_READY_DELAY_MINUTES = parseInt(
  process.env.AUTO_START_READY_DELAY_MINUTES ?? '2',
  10,
);
/** Time (minutes) the opponent has to confirm the score before falling back to VOD analysis. */
const SCORE_CONFIRMATION_WINDOW_MINUTES = 5;
/** After stream setup deadline, still allow starting the match before bare room expiry (late go-live / delays). */
const POST_STREAM_SETUP_GRACE_MINUTES = 30;
/**
 * From match kickoff (`matchStartedAt`): room must stay usable for long matches + pauses.
 * Old logic used `createdAt + 45m`, which expired mid-game when the room was created early + 20m setup + ~20m play.
 */
const MATCH_IN_PROGRESS_ROOM_MINUTES = 120;

function quickKickoffCandidates(now: Date): Prisma.MatchRoomWhereInput {
  return {
    mobileMatchdayV2: true,
    mobileStreamEvidence: { equals: Prisma.DbNull },
    status: MatchRoomStatus.ACTIVE,
    matchStartedAt: null,
    matchEndedAt: null,
    forfeitResolvedAt: null,
    playerAJoinedAt: { not: null },
    playerBJoinedAt: { not: null },
    mobileLobbyConfirmedP1: true,
    mobileLobbyConfirmedP2: true,
    mobileLobbyRevision: { gt: 0 },
    mobileLobby: { is: { expiresAt: null, OR: [{ code: { not: null } }, { url: { not: null } }] } },
    match: { status: MatchStatus.ROOM_ACTIVE, mobileDailyMatch: { isNot: null } },
    streamSetupDeadlineAt: { gt: now },
    OR: [{ player1StreamActivatedAt: { not: null } }, { player2StreamActivatedAt: { not: null } }],
  };
}

const MATCH_ROOM_STREAMS_SELECT = {
  id: true,
  playerId: true,
  streamUrl: true,
  platform: true,
  streamId: true,
  vodAvailable: true,
  validationStatus: true,
  validationError: true,
  streamVerified: true,
  contentAnalysisStatus: true,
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
    private readonly vodAnalysisQueue: VodAnalysisQueueService,
    private readonly analytics: AnalyticsService,
    private readonly configService: ConfigService,
    private readonly notifications: NotificationsService,
    private readonly matchRoomFeedbackService: MatchRoomFeedbackService,
  ) { }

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
      where: {
        matchRoomId,
        validationStatus: { not: ProofValidationStatus.INVALID },
      },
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
      where: {
        matchRoomId: room.id,
        platform: StreamPlatform.TWITCH,
        validationStatus: { not: ProofValidationStatus.INVALID },
      },
    });

    for (const s of twitchStreams) {
      await this.streamValidation.syncTwitchStreamRecording(s.id);
      await this.streamValidation.validateStream(s.id);
    }

    const youtubeStreams = await this.prisma.matchStream.findMany({
      where: {
        matchRoomId: room.id,
        platform: StreamPlatform.YOUTUBE,
        validationStatus: { not: ProofValidationStatus.INVALID },
      },
    });

    for (const s of youtubeStreams) {
      await this.streamValidation.syncYouTubeStreamRecording(s.id);
      await this.streamValidation.validateStream(s.id);
    }

    const reloaded = await this.loadRoomForReplayEnrichment(roomCode);
    if (!reloaded) throw new NotFoundException('Room not found');
    return this.enrichRoomWithReplayUrls(redactSealedScores(reloaded), { bypassCache: true });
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
    steps: string[];
  } | null> {
    const steps: string[] = [];
    const row = await this.prisma.matchRoom.findUnique({
      where: { id: matchRoomId },
      select: { roomCode: true, id: true },
    });
    if (!row) return null;

    steps.push(`Room ${row.roomCode}: loading replay context`);

    let room = await this.loadRoomForReplayEnrichment(row.roomCode);
    if (!room) return null;

    await this.ensureImplicitTwitchStreamsFromActivation(room);
    steps.push('Ensured implicit Twitch stream rows from gate activation (if any)');

    let current = await this.loadRoomForReplayEnrichment(row.roomCode);
    if (!current) return null;

    if (options.syncTwitchVods) {
      const twitchStreams = await this.prisma.matchStream.findMany({
        where: { matchRoomId: current.id, platform: StreamPlatform.TWITCH },
      });
      steps.push(
        `Twitch VOD refresh: syncing ${twitchStreams.length} stream record(s) + revalidation`,
      );
      for (const s of twitchStreams) {
        await this.streamValidation.syncTwitchStreamRecording(s.id);
        await this.streamValidation.validateStream(s.id);
        const updated = await this.prisma.matchStream.findUnique({
          where: { id: s.id },
          select: {
            validationStatus: true,
            vodAvailable: true,
            streamStartedAt: true,
            streamEndedAt: true,
          },
        });
        steps.push(
          `  • ${s.id.slice(0, 8)}… validation=${updated?.validationStatus ?? '?'}, vodAvailable=${updated?.vodAvailable ? 'yes' : 'no'}`,
        );
      }
      const reloaded = await this.loadRoomForReplayEnrichment(row.roomCode);
      if (!reloaded) return null;
      current = reloaded;
    } else {
      steps.push('Twitch VOD sync skipped (pipeline load uses cache-friendly path)');
    }

    const enriched = await this.enrichRoomWithReplayUrls(current, {
      bypassCache: options.bypassCache,
    });

    const broadcastReplayUrl = enriched.streamFeaturedYoutubeVideoId
      ? `https://www.youtube.com/watch?v=${enriched.streamFeaturedYoutubeVideoId}`
      : enriched.player1ReplayUrl ?? enriched.player2ReplayUrl ?? null;

    steps.push(
      `Resolved URLs — P1: ${enriched.player1ReplayUrl ?? '—'}, P2: ${enriched.player2ReplayUrl ?? '—'}, broadcast: ${broadcastReplayUrl ?? '—'}`,
    );

    return {
      player1ReplayUrl: enriched.player1ReplayUrl,
      player2ReplayUrl: enriched.player2ReplayUrl,
      broadcastReplayUrl,
      steps,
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
      select: {
        id: true, player1Id: true, player2Id: true, scheduledDate: true,
        mobileDailyMatch: { select: { matchId: true } },
      },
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
      mobileMatchdayV2: process.env.FC_MOBILE_MATCHDAY_V2 === 'true' && !!match.mobileDailyMatch,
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
          select: {
            id: true,
            player1Id: true,
            player2Id: true,
            status: true,
            leagueId: true,
            mobileDailyMatch: { select: { matchId: true } },
          },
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
      room.matchStartedAt.getTime() + MATCH_IN_PROGRESS_ROOM_MINUTES * 60 * 1000 >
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
    let bothJoined = !!otherJoined;
    const activation = {
      status: MatchRoomStatus.ACTIVE,
      streamSetupDeadlineAt: new Date(Date.now() + STREAM_SETUP_MINUTES * 60 * 1000),
    };
    let updated: MatchRoom;
    if (room.mobileMatchdayV2) {
      // Concurrent first visits can both read WAITING. Derive activation from
      // the row after writing our arrival, while still holding its lock.
      const arrival = await this.prisma.$transaction(async tx => {
        const joined = await tx.matchRoom.updateMany({
          where: {
            id: room.id, status: MatchRoomStatus.WAITING, matchStartedAt: null,
            matchEndedAt: null, forfeitResolvedAt: null, expiresAt: { gt: new Date() },
            ...(isPlayer1 ? { playerAJoinedAt: null } : { playerBJoinedAt: null }),
          },
          data: updateData,
        });
        const current = await tx.matchRoom.findUniqueOrThrow({ where: { id: room.id } });
        if (!joined.count) {
          if (!(isPlayer1 ? current.playerAJoinedAt : current.playerBJoinedAt))
            throw new BadRequestException('Room is not accepting joins');
          return { alreadyJoined: true, room: current };
        }
        if (!current.playerAJoinedAt || !current.playerBJoinedAt)
          return { alreadyJoined: false, room: current };
        await tx.match.update({
          where: { id: match.id, status: { in: [MatchStatus.SCHEDULED, MatchStatus.ROOM_ACTIVE, MatchStatus.IN_PROGRESS] } },
          data: { status: MatchStatus.ROOM_ACTIVE },
        });
        return {
          alreadyJoined: false,
          room: await tx.matchRoom.update({ where: { id: room.id }, data: activation }),
        };
      });
      updated = arrival.room;
      bothJoined = !!updated.playerAJoinedAt && !!updated.playerBJoinedAt;
      if (arrival.alreadyJoined) return { ...arrival, bothReady: bothJoined };
    } else {
      updated = await this.prisma.matchRoom.update({
        where: { id: room.id },
        data: { ...updateData, ...(bothJoined ? activation : {}) },
      });
    }
    const streamSetupDeadlineAt = bothJoined ? activation.streamSetupDeadlineAt : undefined;

    this.gateway.emitToRoom(roomCode, 'room:player-joined', {
      userId,
      bothReady: bothJoined,
    });

    if (bothJoined && streamSetupDeadlineAt) {
      if (!room.mobileMatchdayV2) {
        await this.prisma.match.update({
          where: { id: match.id },
          data: { status: MatchStatus.ROOM_ACTIVE },
        });
      }

      this.gateway.emitToRoom(roomCode, 'room:both-ready', {
        roomCode,
        matchId: match.id,
        streamSetupDeadlineAt: streamSetupDeadlineAt.toISOString(),
      });

      this.eventEmitter.emit(
        'match.room.both_joined',
        new MatchRoomBothJoinedEvent(match.id, roomCode, match.player1Id, match.player2Id),
      );

      const opponentId = isPlayer1 ? match.player2Id : match.player1Id;
      await this.notifyOpponentIfNotInMatchSocketRoom(
        {
          roomCode,
          matchId: match.id,
          joinerId: userId,
          mobile: !!match.mobileDailyMatch,
          opponentId,
          streamSetupDeadlineAt,
        },
      );
    }

    this.analytics.capture(userId, 'Match Room Joined', {
      matchId: match.id,
      roomCode,
      ...(match.leagueId != null ? { leagueId: match.leagueId } : {}),
    });

    return { alreadyJoined: false, room: updated, bothReady: bothJoined };
  }

  private async notifyOpponentIfNotInMatchSocketRoom(args: {
    roomCode: string;
    matchId: string;
    joinerId: string;
    mobile: boolean;
    opponentId: string;
    streamSetupDeadlineAt: Date;
  }): Promise<void> {
    const { roomCode, matchId, joinerId, opponentId, streamSetupDeadlineAt } = args;
    if (await this.gateway.isUserInMatchSocketRoom(opponentId, roomCode)) {
      return;
    }
    try {
      const frontendUrl = this.configService.app?.frontendUrl ?? '';
      const linkUrl = args.mobile
        ? mobileRoomUrl(roomCode)
        : `${frontendUrl}/dashboard/match-room?code=${roomCode}`;
      await this.notifications.create({
        userId: opponentId,
        type: NotificationType.MATCH_ROOM_OPPONENT_JOINED,
        title: 'Opponent is ready in the match room',
        body: 'Your opponent has joined. Return to the match room to set up your stream and continue.',
        linkUrl,
        metadata: { roomCode, matchId, joinerId },
      });
      if (this.gateway.isUserConnected(opponentId)) {
        this.gateway.emitToUser(opponentId, 'room:opponent-joined', {
          roomCode,
          matchId,
          linkUrl,
          streamSetupDeadlineAt: streamSetupDeadlineAt.toISOString(),
        });
      }
    } catch (err: unknown) {
      this.logger.warn(
        `Failed to nudge away opponent in match room ${roomCode}: ${err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  async leaveRoom(roomCode: string, userId: string) {
    const room = await this.prisma.matchRoom.findUnique({
      where: { roomCode },
      include: {
        match: {
          select: {
            id: true,
            player1Id: true,
            player2Id: true,
            status: true,
            leagueId: true,
          },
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
      where: { id: room.id, ...(room.mobileMatchdayV2 && { matchStartedAt: null }) },
      data: {
        ...(room.mobileMatchdayV2 && {
          mobileLobbyConfirmedP1: false,
          mobileLobbyConfirmedP2: false,
          mobileLobbyRevision: { increment: 1 },
          player1Side: null, player2Side: null,
          player1KitColor: null, player2KitColor: null,
        }),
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

    if (!room.mobileMatchdayV2 && match.status === MatchStatus.ROOM_ACTIVE) {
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

  /**
   * FC Mobile only: end an unstarted pairing so a player is not stuck waiting
   * on an unresponsive opponent. Completes the match as a forfeit.
   */
  async cancelUnstartedMatch(roomCode: string, userId: string) {
    const room = await this.prisma.matchRoom.findUnique({
      where: { roomCode },
      include: {
        match: {
          select: {
            id: true,
            player1Id: true,
            player2Id: true,
            leagueId: true,
            seasonId: true,
            status: true,
            result: { select: { id: true } },
          },
        },
      },
    });

    if (!room) throw new NotFoundException('Room not found');
    if (room.matchStartedAt) {
      throw new BadRequestException('Cannot cancel after the match has started');
    }
    if (room.status === MatchRoomStatus.EXPIRED || room.status === MatchRoomStatus.COMPLETED) {
      throw new BadRequestException('This room is already closed');
    }
    if (room.match.result) {
      throw new BadRequestException('This match already has a result');
    }

    const { match } = room;
    const isPlayer1 = match.player1Id === userId;
    const isPlayer2 = match.player2Id === userId;
    if (!isPlayer1 && !isPlayer2) {
      throw new ForbiddenException('You are not a participant in this match');
    }
    if (!(await this.isFcMobileMatch(match.id))) {
      throw new BadRequestException('Cancel is only available for FC Mobile daily matches');
    }

    const outcome = unstartedCancelForfeit({
      cancellerIsPlayer1: isPlayer1,
      playerAJoined: !!room.playerAJoinedAt,
      playerBJoined: !!room.playerBJoinedAt,
      player1Id: match.player1Id,
      player2Id: match.player2Id,
    });
    const now = new Date();

    await this.prisma.$transaction(async (tx) => {
      await tx.matchRoom.update({
        where: { id: room.id, ...(room.mobileMatchdayV2 && { matchStartedAt: null }) },
        data: {
          status: MatchRoomStatus.EXPIRED,
          forfeitType: outcome.forfeitType,
          forfeitResolvedAt: now,
          forfeitWinnerId: outcome.forfeitWinnerId,
        },
      });

      const createdResult = await tx.matchResult.create({
        data: {
          matchId: match.id,
          player1Score: outcome.player1Score,
          player2Score: outcome.player2Score,
          submittedBy: userId,
          confirmedBy: userId,
          status: ResultStatus.FORFEIT,
          confirmedAt: now,
        },
      });

      await tx.match.update({
        where: { id: match.id },
        data: { status: MatchStatus.COMPLETED, resultId: createdResult.id },
      });

      await tx.auditLog.create({
        data: {
          actorId: userId,
          action: AuditAction.MATCH_FORFEIT_RESOLVED,
          entityType: 'Match',
          entityId: match.id,
          details: {
            roomCode: room.roomCode,
            forfeitType: outcome.forfeitType,
            forfeitWinnerId: outcome.forfeitWinnerId,
            player1Score: outcome.player1Score,
            player2Score: outcome.player2Score,
            reason: 'FC_MOBILE_UNSTARTED_CANCEL',
          } as Prisma.InputJsonValue,
        },
      });
    });

    this.gateway.emitToRoom(room.roomCode, 'room:forfeit', {
      roomCode: room.roomCode,
      matchId: match.id,
      forfeitType: outcome.forfeitType,
      forfeitWinnerId: outcome.forfeitWinnerId,
      player1Score: outcome.player1Score,
      player2Score: outcome.player2Score,
    });

    this.eventEmitter.emit(
      'match.result.confirmed',
      new MatchResultConfirmedEvent(
        match.id,
        match.leagueId,
        match.seasonId,
        match.player1Id,
        match.player2Id,
        outcome.player1Score,
        outcome.player2Score,
        userId,
        false,
        {
          kind: outcome.forfeitKind,
          winnerId: outcome.forfeitWinnerId ?? undefined,
        },
        false,
      ),
    );

    this.logger.log(
      `FC Mobile room ${room.roomCode} cancelled before kickoff (${outcome.forfeitType}) by ${userId}`,
    );
    return {
      cancelled: true,
      forfeitType: outcome.forfeitType,
      player1Score: outcome.player1Score,
      player2Score: outcome.player2Score,
    };
  }

  async startMatch(roomCode: string, userId: string, mobileLobbyRevision?: number) {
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

    if (room.mobileMatchdayV2) {
      throw new BadRequestException('Quick setup rooms start automatically');
    }
    if (!matchRoomPresentationComplete(room)) {
      throw new BadRequestException(
        'Both players must choose home/away side and jersey colour (broadcast setup) before starting the match.',
      );
    }

    if (await this.isFcMobileMatch(match.id)) {
      this.assertMobileLobby(room, mobileLobbyRevision);
      return this.startMatchInternal(room, room.mobileLobbyRevision);
    }
    return this.startMatchInternal(room);
  }

  private assertMobileLobby(room: {
    mobileLobbyRevision: number;
    mobileLobbyConfirmedP1: boolean;
    mobileLobbyConfirmedP2: boolean;
  }, revision?: number) {
    if (!revision || room.mobileLobbyRevision !== revision ||
        !room.mobileLobbyConfirmedP1 || !room.mobileLobbyConfirmedP2) {
      throw new BadRequestException('Both players must confirm the current FC Mobile invitation.');
    }
  }

  private async isFcMobileMatch(matchId: string): Promise<boolean> {
    const row = await this.prisma.mobileDailyMatch.findUnique({
      where: { matchId },
      select: { matchId: true },
    });
    return !!row;
  }

  /**
   * Shared start transition used by manual Start button and auto-start cron.
   * Guarded with `updateMany(where: { matchStartedAt: null })` so racing calls
   * (two clients click, or client + cron) only produce one authoritative start.
   */
  private async startMatchInternal(
    room: Pick<MatchRoom,
      'id' | 'roomCode' | 'player1StreamActivatedAt' | 'player2StreamActivatedAt' |
      'mobileMatchdayV2' | 'playerAJoinedAt' | 'playerBJoinedAt' |
      'player1StreamPlatform' | 'player1StreamSubject' | 'player2StreamPlatform' | 'player2StreamSubject' |
      'player1Side' | 'player2Side' | 'player1KitColor' | 'player2KitColor'
    > & {
      match: { id: string; player1Id?: string; player2Id?: string };
    },
    mobileRevision?: number,
  ): Promise<{ startedAt: Date }> {
    if (mobileRevision !== undefined && room.player1Side === room.player2Side) {
      throw new BadRequestException('Choose different home and away sides.');
    }
    const mobile = mobileRevision !== undefined
      ? await this.streamGate.assertMobileKickoffAllowed(room.roomCode)
      : null;
    if (mobileRevision !== undefined && !mobile?.streams.length) {
      throw new BadRequestException('A live participant stream is required');
    }
    const { streamTitleHadRoomOrVerificationToken } = mobile
      ? mobile
      : await this.streamGate.assertKickoffAllowed(room.roomCode);
    const now = new Date();
    const persist = async (db: Prisma.TransactionClient) => {
      const started = await db.matchRoom.updateMany({
        where: {
          id: room.id, matchStartedAt: null,
          ...(mobile && {
            status: MatchRoomStatus.ACTIVE, matchEndedAt: null,
            mobileLobbyRevision: mobileRevision,
            mobileLobbyConfirmedP1: true, mobileLobbyConfirmedP2: true,
            player1Side: room.player1Side, player2Side: room.player2Side,
            player1KitColor: room.player1KitColor, player2KitColor: room.player2KitColor,
            player1StreamActivatedAt: room.player1StreamActivatedAt,
            player2StreamActivatedAt: room.player2StreamActivatedAt,
            playerAJoinedAt: room.playerAJoinedAt ?? { not: null },
            playerBJoinedAt: room.playerBJoinedAt ?? { not: null },
            player1StreamPlatform: room.player1StreamPlatform,
            player1StreamSubject: room.player1StreamSubject,
            player2StreamPlatform: room.player2StreamPlatform,
            player2StreamSubject: room.player2StreamSubject,
            mobileMatchdayV2: room.mobileMatchdayV2,
            ...(room.mobileMatchdayV2 && { AND: quickKickoffCandidates(now) }),
            OR: [{ streamSetupDeadlineAt: null }, { streamSetupDeadlineAt: { gt: now } }],
          }),
        },
        data: {
          matchStartedAt: now,
          kickoffStreamTitleHadToken: streamTitleHadRoomOrVerificationToken,
          ...(mobile && {
            mobileEvidenceMode: 'LIVE_STREAM' as const,
            mobileStreamEvidence: { startedAt: now.toISOString(), streams: mobile.streams, gaps: [] },
          }),
        },
      });
      if (!started.count) {
        throw new BadRequestException(mobile ? 'Room changed or setup expired. Refresh before kickoff.' : 'Match already started');
      }
      await db.match.update({
        where: { id: room.match.id, ...(mobile && { status: MatchStatus.ROOM_ACTIVE }) },
        data: { status: MatchStatus.IN_PROGRESS },
      });
    };
    if (mobile) await this.prisma.$transaction(persist);
    else await persist(this.prisma);

    this.gateway.emitToRoom(room.roomCode, 'room:match-started', {
      roomCode: room.roomCode,
      matchId: room.match.id,
      startedAt: now.toISOString(),
    });

    this.gateway.broadcastToScoresFeed('scores:match-started', {
      matchId: room.match.id,
    });

    this.eventEmitter.emit(
      'match.room.started',
      new MatchRoomStartedEvent(room.match.id, room.roomCode),
    );

    if (room.mobileMatchdayV2) {
      await Promise.all([room.match.player1Id, room.match.player2Id].map(async userId => {
        if (!userId) return;
        try {
          await this.notifications.create({
            userId,
            type: NotificationType.MATCH_ROOM_READY,
            title: 'Both players are ready',
            body: 'Stream verified. Return to FC Mobile to play your Quick Match.',
            linkUrl: mobileRoomUrl(room.roomCode),
            metadata: { roomCode: room.roomCode, matchId: room.match.id },
          });
        } catch {
          this.logger.warn(`Kickoff notice failed for room ${room.id}`);
        }
      }));
    }
    return { startedAt: now };
  }

  private readonly pendingKickoffs = new Map<string, Promise<void>>();

  tryQuickKickoff(roomCode: string): Promise<void> {
    const pending = this.pendingKickoffs.get(roomCode);
    if (pending) return pending;
    const attempt = this.checkQuickKickoff(roomCode).finally(() => {
      this.pendingKickoffs.delete(roomCode);
    });
    this.pendingKickoffs.set(roomCode, attempt);
    return attempt;
  }

  private async checkQuickKickoff(roomCode: string): Promise<void> {
    try {
      const room = await this.prisma.matchRoom.findUnique({
        where: { roomCode, AND: quickKickoffCandidates(new Date()) },
        include: { match: { select: { id: true, player1Id: true, player2Id: true } } },
      });
      if (!room?.mobileMatchdayV2 || !room.playerAJoinedAt || !room.playerBJoinedAt ||
          !room.mobileLobbyConfirmedP1 || !room.mobileLobbyConfirmedP2 ||
          !matchRoomPresentationComplete(room)) return;
      await this.startMatchInternal(room, room.mobileLobbyRevision);
    } catch (error) {
      // Readiness has already committed. A pending stream or a concurrent
      // setup change must not turn a successful ready command into a failure.
      const message = `Quick kickoff skipped for ${roomCode}: ${String(error)}`;
      if (error instanceof BadRequestException) this.logger.debug(message);
      else this.logger.warn(message);
    }
  }

  @Cron('*/10 * * * * *', { waitForCompletion: true })
  async retryQuickKickoffs(): Promise<void> {
    const candidates = await this.prisma.matchRoom.findMany({
      where: quickKickoffCandidates(new Date()),
      orderBy: [{ streamLastProbeAt: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }],
      select: { roomCode: true },
      take: 8,
    });
    await Promise.all(candidates.map(({ roomCode }) => this.tryQuickKickoff(roomCode)));
  }

  /**
   * Auto-start safety net: when both players have completed all backend-verifiable
   * kickoff prerequisites (both joined, presentation complete, stream gate passes)
   * but nobody clicks "Start Match", start automatically after a short delay.
   *
   * Delay anchor = latest of:
   * - the second player's join timestamp
   * - current stream live-since timestamp
   *
   * This avoids instant starts the moment readiness flips and gives both players
   * a final grace window to click Start themselves.
   */
  @Cron('*/1 * * * *')
  async autoStartReadyRooms() {
    const now = new Date();
    const delayMs = AUTO_START_READY_DELAY_MINUTES * 60 * 1000;

    const candidates = await this.prisma.matchRoom.findMany({
      where: {
        mobileMatchdayV2: false,
        status: MatchRoomStatus.ACTIVE,
        matchStartedAt: null,
        matchEndedAt: null,
        playerAJoinedAt: { not: null },
        playerBJoinedAt: { not: null },
        match: {
          status: MatchStatus.ROOM_ACTIVE,
        },
      },
      select: {
        id: true,
        roomCode: true,
        playerAJoinedAt: true,
        playerBJoinedAt: true,
        streamGateLiveSince: true,
        mobileMatchdayV2: true,
        player1StreamPlatform: true,
        player1StreamSubject: true,
        player2StreamPlatform: true,
        player2StreamSubject: true,
        mobileLobbyRevision: true,
        mobileLobbyConfirmedP1: true,
        mobileLobbyConfirmedP2: true,
        player1StreamActivatedAt: true,
        player2StreamActivatedAt: true,
        player1Side: true,
        player2Side: true,
        player1KitColor: true,
        player2KitColor: true,
        match: { select: { id: true, mobileDailyMatch: { select: { matchId: true } } } },
      },
    });

    for (const room of candidates) {
      const latestJoinMs = Math.max(
        room.playerAJoinedAt!.getTime(),
        room.playerBJoinedAt!.getTime(),
      );
      const liveSinceMs = room.streamGateLiveSince?.getTime() ?? 0;
      const readyAnchorMs = Math.max(latestJoinMs, liveSinceMs);

      if (now.getTime() - readyAnchorMs < delayMs) {
        continue;
      }

      if (!matchRoomPresentationComplete(room)) {
        continue;
      }

      try {
        const mobile = !!room.match.mobileDailyMatch;
        if (mobile) this.assertMobileLobby(room, room.mobileLobbyRevision);
        await this.startMatchInternal(room, mobile ? room.mobileLobbyRevision : undefined);
        this.logger.log(
          `Auto-started room ${room.roomCode} for match ${room.match.id} after ${AUTO_START_READY_DELAY_MINUTES}m ready delay`,
        );
      } catch (err) {
        // Expected when gate isn't fully ready yet (not live / unstable / deadline expired)
        // or another actor started it concurrently between fetch and update.
        this.logger.debug(
          `Auto-start skipped for room ${room.roomCode}: ${(err as Error).message}`,
        );
      }
    }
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
    if (room.matchEndedAt && !room.mobileEvidenceMode && room.mobileStreamEvidence == null) {
      throw new BadRequestException('Match already ended');
    }

    const { match } = room;
    if (match.player1Id !== userId && match.player2Id !== userId) {
      throw new ForbiddenException('You are not a participant in this match');
    }

    const now = new Date();
    const proofDeadline = new Date(now.getTime() + PROOF_DEADLINE_MINUTES * 60 * 1000);
    const scoreConfirmationDeadline = new Date(
      now.getTime() + SCORE_CONFIRMATION_WINDOW_MINUTES * 60 * 1000,
    );

    const isPlayer1 = match.player1Id === userId;
    const confirmData = isPlayer1
      ? {
        player1ConfirmedP1Score: player1Score,
        player1ConfirmedP2Score: player2Score,
        player1ScoreConfirmedAt: now,
      }
      : {
        player2ConfirmedP1Score: player1Score,
        player2ConfirmedP2Score: player2Score,
        player2ScoreConfirmedAt: now,
      };

    if (room.mobileEvidenceMode || room.mobileStreamEvidence != null) {
      // Both devices can still be displaying the in-play form. Only the winner
      // opens the window; the other request is a normal second report.
      const opened = !room.matchEndedAt && await this.prisma.$transaction(async (tx) => {
        const { count } = await tx.matchRoom.updateMany({
          where: {
            id: room.id,
            status: MatchRoomStatus.ACTIVE,
            matchEndedAt: null,
            player1ScoreConfirmedAt: null,
            player2ScoreConfirmedAt: null,
          },
          data: {
            matchEndedAt: now,
            proofDeadline,
            scoreAgreementStatus: ScoreAgreementStatus.PENDING,
            scoreConfirmationDeadline,
            ...confirmData,
          },
        });
        if (!count) return false;
        await tx.match.update({
          where: { id: match.id, status: MatchStatus.IN_PROGRESS },
          data: { status: MatchStatus.PENDING_PROOF },
        });
        return true;
      });
      if (!opened) {
        return this.confirmScoreForRoom(roomCode, userId, player1Score, player2Score);
      }

      this.gateway.emitToRoom(roomCode, 'room:match-ended', {
        roomCode,
        matchId: match.id,
        endedAt: now.toISOString(),
        proofDeadline: proofDeadline.toISOString(),
        scoreConfirmationDeadline: scoreConfirmationDeadline.toISOString(),
        [isPlayer1 ? 'player1ScoreConfirmedAt' : 'player2ScoreConfirmedAt']: now.toISOString(),
      });
      this.gateway.broadcastToScoresFeed('scores:match-ended', { matchId: match.id });
      try {
        await Promise.all([
          this.ensureImplicitTwitchStreamsFromActivation(room),
          this.ensureImplicitYouTubeStreamsFromActivation(room),
        ]);
      } catch (error) {
        this.logger.error(`Stream setup failed for ended room ${room.id}`, error);
      } finally {
        this.eventEmitter.emit(
          'match.room.ended',
          new MatchRoomEndedEvent(match.id, roomCode, room.id),
        );
      }
      return { endedAt: now, proofDeadline, scoreConfirmationDeadline };
    }

    await this.prisma.matchRoom.update({
      where: { id: room.id },
      data: {
        matchEndedAt: now,
        proofDeadline,
        livePlayer1Score: player1Score,
        livePlayer2Score: player2Score,
        scoreAgreementStatus: ScoreAgreementStatus.PENDING,
        scoreConfirmationDeadline,
        ...confirmData,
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
      scoreConfirmationDeadline: scoreConfirmationDeadline.toISOString(),
      player1Score,
      player2Score,
      // So the opponent’s client can show “opponent confirmed” + the submitted line score
      // before refetch (same timestamps/values as the DB row).
      ...(isPlayer1
        ? {
          player1ConfirmedP1Score: player1Score,
          player1ConfirmedP2Score: player2Score,
          player1ScoreConfirmedAt: now.toISOString(),
        }
        : {
          player2ConfirmedP1Score: player1Score,
          player2ConfirmedP2Score: player2Score,
          player2ScoreConfirmedAt: now.toISOString(),
        }),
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

    return { endedAt: now, proofDeadline, scoreConfirmationDeadline };
  }

  async confirmScoreForRoom(
    roomCode: string,
    userId: string,
    player1Score: number,
    player2Score: number,
  ) {
    const room = await this.prisma.matchRoom.findUnique({
      where: { roomCode },
      include: {
        match: {
          select: {
            id: true,
            player1Id: true,
            player2Id: true,
            leagueId: true,
            seasonId: true,
            result: true,
          },
        },
      },
    });

    if (!room) throw new NotFoundException('Room not found');
    if (!room.matchEndedAt) {
      throw new BadRequestException('Match has not ended yet');
    }
    if (room.scoreAgreementStatus !== ScoreAgreementStatus.PENDING) {
      throw new BadRequestException(
        `Score agreement already resolved: ${room.scoreAgreementStatus}`,
      );
    }

    const { match } = room;
    if (match.player1Id !== userId && match.player2Id !== userId) {
      throw new ForbiddenException('You are not a participant in this match');
    }

    const isPlayer1 = match.player1Id === userId;
    const now = new Date();

    const alreadyConfirmed = isPlayer1
      ? room.player1ScoreConfirmedAt
      : room.player2ScoreConfirmedAt;
    if (alreadyConfirmed) {
      throw new BadRequestException('You have already confirmed the score');
    }

    const confirmData = isPlayer1
      ? {
        player1ConfirmedP1Score: player1Score,
        player1ConfirmedP2Score: player2Score,
        player1ScoreConfirmedAt: now,
      }
      : {
        player2ConfirmedP1Score: player1Score,
        player2ConfirmedP2Score: player2Score,
        player2ScoreConfirmedAt: now,
      };

    if (room.mobileEvidenceMode || room.mobileStreamEvidence != null) {
      if (!room.scoreConfirmationDeadline || room.scoreConfirmationDeadline <= now) {
        await this.expireScoreConfirmationIfNeeded(room);
        throw new BadRequestException('The score reporting window has closed');
      }
      const agrees = isPlayer1
        ? room.player2ConfirmedP1Score === player1Score && room.player2ConfirmedP2Score === player2Score
        : room.player1ConfirmedP1Score === player1Score && room.player1ConfirmedP2Score === player2Score;
      await this.prisma.$transaction(async (tx) => {
        const { count } = await tx.matchRoom.updateMany({
          where: {
            id: room.id,
            status: MatchRoomStatus.ACTIVE,
            scoreAgreementStatus: ScoreAgreementStatus.PENDING,
            scoreConfirmationDeadline: { gt: new Date() },
            player1ScoreConfirmedAt: isPlayer1 ? null : { not: null },
            player2ScoreConfirmedAt: isPlayer1 ? { not: null } : null,
          },
          data: {
            ...confirmData,
            scoreAgreementStatus: agrees ? ScoreAgreementStatus.AGREED : ScoreAgreementStatus.DISPUTED,
            ...(agrees && { livePlayer1Score: player1Score, livePlayer2Score: player2Score }),
          },
        });
        if (!count) throw new BadRequestException('Score reporting already closed');
        await holdMobileScore(tx, room.id, agrees ? 'Mobile scores agree' : 'Mobile scores differ');
      });
      // Agreement is evidence, not a result. Keep VOD processing active.
      this.gateway.emitToRoom(roomCode, 'room:score-confirmed', {
        roomCode, userId, isPlayer1, reviewPending: true,
      });
      return { status: 'under_review', message: 'Score reports submitted for human review.' };
    }

    await this.prisma.matchRoom.update({
      where: { id: room.id },
      data: confirmData,
    });

    this.gateway.emitToRoom(roomCode, 'room:score-confirmed', {
      roomCode,
      userId,
      player1Score,
      player2Score,
      isPlayer1,
      player1ScoreConfirmedAt: isPlayer1
        ? now.toISOString()
        : room.player1ScoreConfirmedAt?.toISOString() ?? null,
      player2ScoreConfirmedAt: !isPlayer1
        ? now.toISOString()
        : room.player2ScoreConfirmedAt?.toISOString() ?? null,
      player1ConfirmedP1Score: isPlayer1
        ? player1Score
        : room.player1ConfirmedP1Score,
      player1ConfirmedP2Score: isPlayer1
        ? player2Score
        : room.player1ConfirmedP2Score,
      player2ConfirmedP1Score: !isPlayer1
        ? player1Score
        : room.player2ConfirmedP1Score,
      player2ConfirmedP2Score: !isPlayer1
        ? player2Score
        : room.player2ConfirmedP2Score,
    });

    const otherConfirmedP1 = isPlayer1
      ? room.player2ConfirmedP1Score
      : room.player1ConfirmedP1Score;
    const otherConfirmedP2 = isPlayer1
      ? room.player2ConfirmedP2Score
      : room.player1ConfirmedP2Score;
    const otherHasConfirmed = (isPlayer1
      ? room.player2ScoreConfirmedAt
      : room.player1ScoreConfirmedAt) != null;

    if (otherHasConfirmed) {
      const scoresMatch =
        otherConfirmedP1 === player1Score && otherConfirmedP2 === player2Score;

      if (scoresMatch) {
        return this.resolveScoreAgreement(room, match, player1Score, player2Score);
      }
      return this.resolveScoreDispute(room);
    }

    return {
      status: 'waiting',
      message: 'Score confirmed. Waiting for opponent.',
    };
  }

  private async resolveScoreAgreement(
    room: { id: string; roomCode: string },
    match: {
      id: string;
      player1Id: string;
      player2Id: string;
      leagueId: string;
      seasonId: string;
      result: { id: string; status: string } | null;
    },
    player1Score: number,
    player2Score: number,
  ) {
    await this.prisma.matchRoom.update({
      where: { id: room.id },
      data: { scoreAgreementStatus: ScoreAgreementStatus.AGREED },
    });

    const resultAlreadyConfirmed =
      match.result &&
      (match.result.status === ResultStatus.CONFIRMED ||
        match.result.status === ResultStatus.ADMIN_OVERRIDE);

    if (!resultAlreadyConfirmed) {
      if (match.result) {
        await this.prisma.matchResult.update({
          where: { id: match.result.id },
          data: {
            player1Score,
            player2Score,
            status: ResultStatus.CONFIRMED,
            confirmedBy: match.player2Id,
            confirmedAt: new Date(),
          },
        });
      } else {
        const result = await this.prisma.matchResult.create({
          data: {
            matchId: match.id,
            player1Score,
            player2Score,
            submittedBy: match.player1Id,
            status: ResultStatus.CONFIRMED,
            confirmedBy: match.player2Id,
            confirmedAt: new Date(),
          },
        });
        await this.prisma.match.update({
          where: { id: match.id },
          data: { resultId: result.id, status: MatchStatus.COMPLETED },
        });
      }

      this.eventEmitter.emit(
        'match.result.confirmed',
        new MatchResultConfirmedEvent(
          match.id,
          match.leagueId,
          match.seasonId,
          match.player1Id,
          match.player2Id,
          player1Score,
          player2Score,
          match.player2Id,
        ),
      );

      await this.prisma.matchRoom.update({
        where: { id: room.id },
        data: { status: MatchRoomStatus.COMPLETED },
      });
    }

    this.gateway.emitToRoom(room.roomCode, 'room:scores-agreed', {
      roomCode: room.roomCode,
      player1Score,
      player2Score,
      agreed: true,
    });

    this.gateway.broadcastToScoresFeed('scores:result-confirmed', {
      matchId: match.id,
      player1Score,
      player2Score,
    });

    this.logger.log(
      `Score agreement reached for room ${room.roomCode}: ${player1Score}-${player2Score}`,
    );

    await this.vodAnalysisQueue.skipVodForResolvedScores(
      room.id,
      'Scores agreed — VOD analysis not required',
    );

    return { status: 'agreed', player1Score, player2Score };
  }

  private async resolveScoreDispute(
    room: { id: string; roomCode: string },
  ) {
    await this.prisma.matchRoom.update({
      where: { id: room.id },
      data: { scoreAgreementStatus: ScoreAgreementStatus.DISPUTED },
    });

    this.gateway.emitToRoom(room.roomCode, 'room:scores-disputed', {
      roomCode: room.roomCode,
    });

    this.logger.log(
      `Score dispute for room ${room.roomCode} — VOD will enqueue when both players have submitted proof`,
    );

    return { status: 'disputed', message: 'Scores do not match. VOD analysis will run.' };
  }

  /**
   * Called by match-lifecycle cron: when the score confirmation deadline expires
   * without both players confirming, fall back to VOD analysis.
   */
  async expireScoreConfirmationIfNeeded(room: {
    id: string;
    roomCode: string;
    scoreAgreementStatus: ScoreAgreementStatus;
    scoreConfirmationDeadline: Date | null;
  }) {
    if (room.scoreAgreementStatus !== ScoreAgreementStatus.PENDING) return;
    if (
      !room.scoreConfirmationDeadline ||
      new Date() < room.scoreConfirmationDeadline
    ) {
      return;
    }

    const enqueue = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.matchRoom.updateMany({
        where: {
          id: room.id,
          scoreAgreementStatus: ScoreAgreementStatus.PENDING,
          scoreConfirmationDeadline: { lte: new Date() },
        },
        data: { scoreAgreementStatus: ScoreAgreementStatus.DISPUTED },
      });
      if (!count) return false;
      const current = await tx.matchRoom.findUniqueOrThrow({
        where: { id: room.id },
        select: { mobileEvidenceMode: true, mobileStreamEvidence: true },
      });
      if (!current.mobileEvidenceMode && current.mobileStreamEvidence == null) return true;
      await holdMobileScore(tx, room.id, 'Mobile score reporting timed out');
      // The mobile queue upsert recovers missing jobs without resetting active ones.
      return true;
    });
    if (enqueue) await this.vodAnalysisQueue.enqueueForRoom(room.id);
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

  async confirmTeamForRoom(
    roomCode: string,
    userId: string,
    clubKey: string,
  ): Promise<{ confirmed: boolean }> {
    const room = await this.prisma.matchRoom.findUnique({
      where: { roomCode },
      include: {
        match: { select: { player1Id: true, player2Id: true, seasonId: true } },
      },
    });
    if (!room) throw new NotFoundException('Room not found');
    const { match } = room;
    if (match.player1Id !== userId && match.player2Id !== userId) {
      throw new ForbiddenException('You are not a participant in this match');
    }
    const key = clubKey.trim().toLowerCase();
    const leagueSeasonId = match.seasonId;
    const cts = this.prisma as unknown as {
      confirmedTeamSelection: {
        upsert: (args: {
          where: {
            userId_leagueSeasonId: {
              userId: string;
              leagueSeasonId: string;
            };
          };
          create: {
            userId: string;
            leagueSeasonId: string;
            clubKey: string;
          };
          update: { clubKey: string; confirmedAt: Date };
        }) => Promise<unknown>;
      };
    };
    await cts.confirmedTeamSelection.upsert({
      where: {
        userId_leagueSeasonId: {
          userId,
          leagueSeasonId,
        },
      },
      create: {
        userId,
        leagueSeasonId,
        clubKey: key,
      },
      update: {
        clubKey: key,
        confirmedAt: new Date(),
      },
    });
    return { confirmed: true };
  }

  async setStreamPresentationForRoom(
    roomCode: string,
    userId: string,
    body: { side?: MatchRoomSideDto; kitColor?: string; mobileLobbyRevision?: number },
  ): Promise<{ updated: boolean }> {
    const room = await this.prisma.matchRoom.findUnique({
      where: { roomCode },
      select: {
        id: true,
        matchStartedAt: true,
        matchEndedAt: true,
        mobileMatchdayV2: true,
        mobileLobbyRevision: true,
        mobileLobbyConfirmedP1: true,
        mobileLobbyConfirmedP2: true,
        player1Side: true,
        player2Side: true,
        match: { select: { player1Id: true, player2Id: true, mobileDailyMatch: { select: { matchId: true } } } },
      },
    });
    if (!room) throw new NotFoundException('Room not found');
    if (room.matchEndedAt) {
      throw new BadRequestException(
        'Cannot change stream presentation after the match has ended',
      );
    }
    const { match } = room;
    const isP1 = match.player1Id === userId;
    const isP2 = match.player2Id === userId;
    if (!isP1 && !isP2) {
      throw new ForbiddenException('You are not a participant in this match');
    }
    if (room.mobileMatchdayV2) {
      throw new BadRequestException('Use mobile lobby ready to choose your side and kit');
    }
    const data: Record<string, string> = {};
    if (isP1) {
      if (body.side !== undefined) data.player1Side = body.side;
      if (body.kitColor !== undefined) data.player1KitColor = body.kitColor;
    } else {
      if (body.side !== undefined) data.player2Side = body.side;
      if (body.kitColor !== undefined) data.player2KitColor = body.kitColor;
    }
    if (body.side !== undefined) {
      const nextP1 =
        data.player1Side !== undefined
          ? data.player1Side
          : room.player1Side;
      const nextP2 =
        data.player2Side !== undefined
          ? data.player2Side
          : room.player2Side;
      if (
        nextP1 != null &&
        nextP2 != null &&
        nextP1 === nextP2
      ) {
        throw new BadRequestException(
          'That side is already taken by your opponent. Choose the other side (home or away).',
        );
      }
    }
    if (Object.keys(data).length === 0) {
      return { updated: false };
    }
    if (match.mobileDailyMatch) {
      this.assertMobileLobby(room, body.mobileLobbyRevision);
      const updated = await this.prisma.matchRoom.updateMany({
        where: {
          id: room.id, status: MatchRoomStatus.ACTIVE, matchStartedAt: null, matchEndedAt: null,
          mobileLobbyRevision: room.mobileLobbyRevision,
          mobileLobbyConfirmedP1: true, mobileLobbyConfirmedP2: true,
          ...(body.side && { player1Side: room.player1Side, player2Side: room.player2Side }),
        },
        data: data as Prisma.MatchRoomUpdateManyMutationInput,
      });
      if (!updated.count) throw new BadRequestException('Lobby or side changed. Refresh and try again.');
      return { updated: true };
    }
    await this.prisma.matchRoom.update({
      where: { id: room.id },
      data: data as Prisma.MatchRoomUpdateInput,
    });
    return { updated: true };
  }

  private async loadRoomForReplayEnrichment(roomCode: string) {
    return this.prisma.matchRoom.findUnique({
      where: { roomCode },
      include: {
        match: {
          select: {
            id: true,
            leagueId: true,
            seasonId: true,
            player1Id: true,
            player2Id: true,
            status: true,
            scheduledDate: true,
            player1: { select: MATCH_ROOM_PLAYER_SELECT },
            player2: { select: MATCH_ROOM_PLAYER_SELECT },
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
            s.platform === StreamPlatform.YOUTUBE) &&
          s.validationStatus !== ProofValidationStatus.INVALID,
      );
      if (rows.length === 0) return undefined;
      return rows.reduce((a, b) =>
        a.createdAt.getTime() >= b.createdAt.getTime() ? a : b,
      );
    };

    const replayMatchWindow = {
      matchStartedAt: room.matchStartedAt,
      matchEndedAt: room.matchEndedAt,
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
          replayMatchWindow,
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
          replayMatchWindow,
        );
      }
    }

    return { ...room, player1ReplayUrl, player2ReplayUrl };
  }

  async getRoomByCode(roomCode: string, viewerUserId?: string) {
    let room = await this.loadRoomForReplayEnrichment(roomCode);
    if (!room) throw new NotFoundException('Room not found');
    if (room.matchEndedAt) {
      await this.syncAllStreamRecordingsForReplay(room.id);
      const reloaded = await this.loadRoomForReplayEnrichment(roomCode);
      if (!reloaded) throw new NotFoundException('Room not found');
      room = reloaded;
    }
    const enriched = await this.enrichRoomWithReplayUrls(redactSealedScores(room), {
      bypassCache: !!room.matchEndedAt,
    });
    if (viewerUserId) {
      const withTeam = await this.attachTeamDetectionConfirmSuggestion(
        enriched,
        viewerUserId,
      );
      if (this.configService.get('MATCH_ROOM_FEEDBACK_ENABLED')) {
        const matchRoomFeedback = await this.matchRoomFeedbackService.computeForRoomPayload(
          withTeam,
          viewerUserId,
        );
        return { ...withTeam, matchRoomFeedback };
      }
      return withTeam;
    }
    return enriched;
  }

  private async attachTeamDetectionConfirmSuggestion<
    T extends {
      id: string;
      match: { seasonId: string; player1Id: string; player2Id: string };
    },
  >(
    room: T,
    viewerUserId: string,
  ): Promise<
    T & {
      teamDetectionConfirmSuggestion: {
        detectedClubKey: string;
        confidence: number;
      } | null;
    }
  > {
    if (
      viewerUserId !== room.match.player1Id &&
      viewerUserId !== room.match.player2Id
    ) {
      return { ...room, teamDetectionConfirmSuggestion: null };
    }

    const prismaX = this.prisma as unknown as {
      teamDetectionResult: {
        findFirst: (args: {
          where: { matchRoomId: string; userId: string };
          orderBy: { createdAt: 'desc' };
        }) => Promise<{
          detectedClubKey: string;
          confidence: number;
        } | null>;
      };
      confirmedTeamSelection: {
        findUnique: (args: {
          where: {
            userId_leagueSeasonId: {
              userId: string;
              leagueSeasonId: string;
            };
          };
        }) => Promise<{ clubKey: string } | null>;
      };
    };

    const latest = await prismaX.teamDetectionResult.findFirst({
      where: { matchRoomId: room.id, userId: viewerUserId },
      orderBy: { createdAt: 'desc' },
    });
    if (!latest || latest.confidence < 0.45) {
      return { ...room, teamDetectionConfirmSuggestion: null };
    }

    const existing = await prismaX.confirmedTeamSelection.findUnique({
      where: {
        userId_leagueSeasonId: {
          userId: viewerUserId,
          leagueSeasonId: room.match.seasonId,
        },
      },
    });
    if (existing && existing.clubKey === latest.detectedClubKey) {
      return { ...room, teamDetectionConfirmSuggestion: null };
    }

    return {
      ...room,
      teamDetectionConfirmSuggestion: {
        detectedClubKey: latest.detectedClubKey,
        confidence: latest.confidence,
      },
    };
  }

  private findRoomByMatch(matchId: string) {
    return this.prisma.matchRoom.findUnique({
      where: { matchId },
      include: {
        match: {
          select: {
            id: true,
            leagueId: true,
            seasonId: true,
            player1Id: true,
            player2Id: true,
            status: true,
            scheduledDate: true,
            player1: { select: MATCH_ROOM_PLAYER_SELECT },
            player2: { select: MATCH_ROOM_PLAYER_SELECT },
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
    return this.attachReplayUrlsToRoom(redactSealedScores(room));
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

  async getAdminMatchTrackingDetail(matchId: string) {
    const match = await this.prisma.match.findUnique({
      where: { id: matchId },
      select: {
        id: true,
        status: true,
        scheduledDate: true,
        player1Id: true,
        player2Id: true,
        player1: { select: { id: true, profile: { select: { displayName: true } } } },
        player2: { select: { id: true, profile: { select: { displayName: true } } } },
        league: { select: { id: true, name: true } },
        season: { select: { id: true, name: true } },
        result: {
          select: {
            id: true,
            status: true,
            player1Score: true,
            player2Score: true,
            submittedAt: true,
            confirmedAt: true,
            submittedBy: true,
            confirmedBy: true,
            screenshotUrl: true,
            ocrDetectedScore: true,
            ocrFailureReason: true,
            dispute: {
              select: { id: true, status: true, createdAt: true },
            },
          },
        },
        rescheduleRequests: {
          where: { status: 'PENDING' },
          select: {
            id: true,
            status: true,
            proposedScheduledDate: true,
            requestedBy: { select: { profile: { select: { displayName: true } } } },
          },
          take: 1,
        },
        matchRoom: {
          select: {
            id: true,
            roomCode: true,
            status: true,
            createdAt: true,
            expiresAt: true,
            proofDeadline: true,
            playerAJoinedAt: true,
            playerBJoinedAt: true,
            matchStartedAt: true,
            matchEndedAt: true,
            livePlayer1Score: true,
            livePlayer2Score: true,
            forfeitType: true,
            forfeitResolvedAt: true,
            forfeitWinnerId: true,
            proofs: {
              select: {
                id: true,
                playerId: true,
                proofType: true,
                validationStatus: true,
                isLate: true,
                submittedAt: true,
                player: { select: { profile: { select: { displayName: true } } } },
              },
              orderBy: { submittedAt: 'asc' },
            },
            streams: {
              select: {
                id: true,
                playerId: true,
                platform: true,
                validationStatus: true,
                contentAnalysisStatus: true,
                isLiveVerified: true,
                vodAvailable: true,
              },
              orderBy: { createdAt: 'asc' },
            },
            review: {
              select: {
                decision: true,
                reviewedAt: true,
                notes: true,
                reviewer: { select: { profile: { select: { displayName: true } } } },
              },
            },
            riskAssessment: {
              select: {
                action: true,
                normalizedScore: true,
                totalScore: true,
                assessedAt: true,
              },
            },
            vodAnalysisJobs: {
              orderBy: { updatedAt: 'desc' },
              take: 1,
              select: { status: true, lastError: true, updatedAt: true },
            },
          },
        },
      },
    });

    if (!match) throw new NotFoundException('Match not found');

    const p1Name = match.player1.profile?.displayName ?? 'Player 1';
    const p2Name = match.player2.profile?.displayName ?? 'Player 2';
    const room = match.matchRoom;
    const forfeitWinnerName =
      room?.forfeitWinnerId === match.player1Id
        ? p1Name
        : room?.forfeitWinnerId === match.player2Id
          ? p2Name
          : null;

    return {
      matchId: match.id,
      matchRoomId: room?.id ?? null,
      fixture: {
        status: match.status,
        scheduledDate: match.scheduledDate,
        leagueId: match.league.id,
        leagueName: match.league.name,
        seasonName: match.season.name,
        player1: { id: match.player1Id, displayName: p1Name },
        player2: { id: match.player2Id, displayName: p2Name },
        result: match.result,
        pendingDispute:
          match.result?.dispute?.status === 'PENDING' ? match.result.dispute : null,
        pendingReschedule: match.rescheduleRequests[0]
          ? {
            id: match.rescheduleRequests[0].id,
            proposedScheduledDate: match.rescheduleRequests[0].proposedScheduledDate,
            requestedByName:
              match.rescheduleRequests[0].requestedBy.profile?.displayName ?? 'Unknown',
          }
          : null,
      },
      room: room
        ? {
          id: room.id,
          roomCode: room.roomCode,
          status: room.status,
          createdAt: room.createdAt,
          expiresAt: room.expiresAt,
          proofDeadline: room.proofDeadline,
          playerAJoinedAt: room.playerAJoinedAt,
          playerBJoinedAt: room.playerBJoinedAt,
          matchStartedAt: room.matchStartedAt,
          matchEndedAt: room.matchEndedAt,
          livePlayer1Score: room.livePlayer1Score,
          livePlayer2Score: room.livePlayer2Score,
          forfeitType: room.forfeitType,
          forfeitResolvedAt: room.forfeitResolvedAt,
          forfeitWinnerId: room.forfeitWinnerId,
          forfeitWinnerName,
        }
        : null,
      review: room?.review
        ? {
          decision: room.review.decision,
          reviewedAt: room.review.reviewedAt,
          reviewerName: room.review.reviewer?.profile?.displayName ?? null,
          notes: room.review.notes,
        }
        : null,
      proofs: (room?.proofs ?? []).map((p) => ({
        id: p.id,
        playerId: p.playerId,
        playerName: p.player.profile?.displayName ?? p.playerId.slice(0, 8),
        proofType: p.proofType,
        validationStatus: p.validationStatus,
        isLate: p.isLate,
        submittedAt: p.submittedAt,
      })),
      streams: (room?.streams ?? []).map((s) => ({
        id: s.id,
        playerId: s.playerId,
        platform: s.platform,
        validationStatus: s.validationStatus,
        contentAnalysisStatus: s.contentAnalysisStatus,
        isLiveVerified: s.isLiveVerified,
        vodAvailable: s.vodAvailable,
      })),
      risk: room?.riskAssessment
        ? {
          action: room.riskAssessment.action,
          normalizedScore: room.riskAssessment.normalizedScore,
          totalScore: room.riskAssessment.totalScore,
          assessedAt: room.riskAssessment.assessedAt,
        }
        : null,
      vodJob: room?.vodAnalysisJobs[0]
        ? {
          status: room.vodAnalysisJobs[0].status,
          lastError: room.vodAnalysisJobs[0].lastError,
          updatedAt: room.vodAnalysisJobs[0].updatedAt,
        }
        : null,
    };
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
            false,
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

  /**
   * When both players joined, stream setup + post-deadline grace have passed, and
   * the match never started — forfeit 0-0, complete match, notify both players.
   */
  private async applyMutualKickoffDeadlineForfeit(
    room: {
      id: string;
      roomCode: string;
      match: {
        id: string;
        leagueId: string;
        seasonId: string;
        player1Id: string;
        player2Id: string;
        result: { id: string } | null;
      };
    },
    now: Date,
  ) {
    if (room.match.result) return;

    const player1Score = 0;
    const player2Score = 0;
    /** Set after `npx prisma generate` (migration adds enum value). */
    const forfeitType: RoomForfeitType =
      'MUTUAL_KICKOFF_DEADLINE' as unknown as RoomForfeitType;

    await this.prisma.$transaction(async (tx) => {
      await tx.matchRoom.update({
        where: { id: room.id },
        data: {
          status: MatchRoomStatus.EXPIRED,
          forfeitType,
          forfeitResolvedAt: now,
          forfeitWinnerId: null,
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
        data: { status: MatchStatus.COMPLETED, resultId: createdResult.id },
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
            reason: 'MUTUAL_KICKOFF_DEADLINE',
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
      forfeitWinnerId: null,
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
        { kind: 'mutual_kickoff_deadline' },
        false,
      ),
    );

    this.logger.warn(
      `Room ${room.roomCode} forfeit (mutual kickoff deadline) for match ${room.match.id} (0-0)`,
    );
  }

  @Cron('*/1 * * * *')
  async expireStaleRooms() {
    const now = new Date();
    const staleRooms = await this.prisma.matchRoom.findMany({
      where: {
        status: { in: [MatchRoomStatus.WAITING, MatchRoomStatus.ACTIVE] },
        expiresAt: { lte: now },
        NOT: {
          OR: [{ mobileEvidenceMode: { not: null } }, { mobileStreamEvidence: { not: Prisma.DbNull } }],
          matchEndedAt: { not: null },
        },
        forfeitType: RoomForfeitType.NONE,
      },
      select: {
        id: true,
        roomCode: true,
        status: true,
        expiresAt: true,
        createdAt: true,
        streamSetupDeadlineAt: true,
        mobileEvidenceMode: true,
        mobileStreamEvidence: true,
        matchStartedAt: true,
        matchEndedAt: true,
        playerAJoinedAt: true,
        playerBJoinedAt: true,
        match: {
          select: {
            id: true,
            status: true,
            leagueId: true,
            seasonId: true,
            player1Id: true,
            player2Id: true,
            result: { select: { id: true } },
          },
        },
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

      // Both joined but kickoff not started: initial expiresAt can be as short as kickoff+FORFEIT
      // window — extend through stream setup + post-deadline buffer so the room is not bare-expired
      // while players finish OBS / stream gate.
      if (
        room.status === MatchRoomStatus.ACTIVE &&
        !room.matchStartedAt
      ) {
        const setupDeadlineMs =
          room.streamSetupDeadlineAt?.getTime() ??
          room.createdAt.getTime() + STREAM_SETUP_MINUTES * 60 * 1000;
        const setupGraceEnd =
          setupDeadlineMs + POST_STREAM_SETUP_GRACE_MINUTES * 60 * 1000;

        if (now.getTime() < setupGraceEnd) {
          if (room.expiresAt.getTime() < setupGraceEnd) {
            await this.prisma.matchRoom.update({
              where: { id: room.id },
              data: { expiresAt: new Date(setupGraceEnd) },
            });
          }
          this.logger.debug(
            `Room ${room.roomCode} in stream-setup grace until ${new Date(setupGraceEnd).toISOString()}`,
          );
          continue;
        }

        if (
          room.streamSetupDeadlineAt &&
          room.playerAJoinedAt &&
          room.playerBJoinedAt
        ) {
          try {
            await this.applyMutualKickoffDeadlineForfeit(room, now);
          } catch (err) {
            this.logger.error(
              `Mutual kickoff forfeit failed for room ${room.roomCode}: ${(err as Error).message}`,
            );
          }
          continue;
        }
      }

      if (room.matchStartedAt && !room.matchEndedAt) {
        const playGraceEnd =
          room.matchStartedAt.getTime() +
          MATCH_IN_PROGRESS_ROOM_MINUTES * 60 * 1000;

        if (now.getTime() < playGraceEnd) {
          if (room.expiresAt.getTime() < playGraceEnd) {
            await this.prisma.matchRoom.update({
              where: { id: room.id },
              data: { expiresAt: new Date(playGraceEnd) },
            });
          }
          this.logger.debug(
            `Room ${room.roomCode} in-play grace until ${new Date(playGraceEnd).toISOString()}`,
          );
          continue;
        }
        if (room.mobileEvidenceMode || room.mobileStreamEvidence != null) {
          // Neither participant reported. Preserve the footage for a reviewer;
          // never infer a draw or discard the room on a timeout.
          const ended = await this.prisma.$transaction(async (tx) => {
            const { count } = await tx.matchRoom.updateMany({
              where: {
                id: room.id, status: MatchRoomStatus.ACTIVE, matchEndedAt: null,
                match: { status: MatchStatus.IN_PROGRESS, result: null },
              },
              data: { matchEndedAt: now, scoreAgreementStatus: ScoreAgreementStatus.DISPUTED },
            });
            if (!count) return false;
            await tx.match.update({
              where: { id: room.match.id, status: MatchStatus.IN_PROGRESS },
              data: { status: MatchStatus.PENDING_PROOF },
            });
            await holdMobileScore(tx, room.id, 'Neither player reported the final score');
            return true;
          });
          if (ended) {
            this.eventEmitter.emit('match.room.ended', new MatchRoomEndedEvent(room.match.id, room.roomCode, room.id));
          }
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

  /**
   * Admin lookup: room id, match id, 6-char room/verification code, or player display name (partial).
   * With {@link AdminMatchRoomSearchFilters}, you can narrow results or browse recent rooms (filters only, no `q`).
   * Name search is paginated and ordered by match `scheduledDate` descending (latest first).
   */
  async adminSearchMatchRooms(
    rawQ: string,
    pagination?: { page?: number; limit?: number },
    filters?: AdminMatchRoomSearchFilters,
  ): Promise<{
    items: Array<{
      matchRoomId: string;
      roomCode: string;
      verificationCode: string;
      matchId: string;
      scheduledDate: Date;
      matchStatus: MatchStatus;
      roomStatus: MatchRoomStatus;
      player1DisplayName: string | null;
      player2DisplayName: string | null;
      reviewDecision: string | null;
      leagueName: string | null;
      hasStream: boolean;
    }>;
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  }> {
    const page = Math.max(1, pagination?.page ?? 1);
    const limit = Math.min(50, Math.max(1, pagination?.limit ?? 20));
    const skip = (page - 1) * limit;

    type ItemRow = {
      matchRoomId: string;
      roomCode: string;
      verificationCode: string;
      matchId: string;
      scheduledDate: Date;
      matchStatus: MatchStatus;
      roomStatus: MatchRoomStatus;
      player1DisplayName: string | null;
      player2DisplayName: string | null;
      reviewDecision: string | null;
      leagueName: string | null;
      hasStream: boolean;
    };

    const empty = (p: number, l: number) => ({
      items: [] as ItemRow[],
      total: 0,
      page: p,
      limit: l,
      totalPages: 0,
    });

    const filterAnd = matchRoomAdminSearchFilterAnd(filters);
    const matchStatusClause = filters?.matchStatus
      ? ([{ status: filters.matchStatus }] satisfies Prisma.MatchWhereInput[])
      : [];

    const q = rawQ.trim();
    if (q.length < 2 && !hasAnyAdminMatchRoomSearchFilter(filters)) {
      return empty(page, limit);
    }

    const mapRows = (
      rows: Array<{
        id: string;
        roomCode: string;
        verificationCode: string;
        status: MatchRoomStatus;
        player1StreamActivatedAt: Date | null;
        player2StreamActivatedAt: Date | null;
        _count: { streams: number };
        match: {
          id: string;
          status: MatchStatus;
          scheduledDate: Date;
          league: { name: string } | null;
          player1: { profile: { displayName: string | null } | null };
          player2: { profile: { displayName: string | null } | null };
        };
        review: { decision: string } | null;
      }>,
    ): ItemRow[] =>
      rows.map((r) => ({
        matchRoomId: r.id,
        roomCode: r.roomCode,
        verificationCode: r.verificationCode,
        matchId: r.match.id,
        scheduledDate: r.match.scheduledDate,
        matchStatus: r.match.status,
        roomStatus: r.status,
        player1DisplayName: r.match.player1.profile?.displayName ?? null,
        player2DisplayName: r.match.player2.profile?.displayName ?? null,
        reviewDecision: r.review?.decision ?? null,
        leagueName: r.match.league?.name ?? null,
        hasStream: Boolean(
          r.player1StreamActivatedAt ||
          r.player2StreamActivatedAt ||
          r._count.streams > 0,
        ),
      }));

    const roomSelect = {
      id: true,
      roomCode: true,
      verificationCode: true,
      status: true,
      player1StreamActivatedAt: true,
      player2StreamActivatedAt: true,
      _count: { select: { streams: true } },
      match: {
        select: {
          id: true,
          status: true,
          scheduledDate: true,
          league: { select: { name: true } },
          player1: { select: { profile: { select: { displayName: true } } } },
          player2: { select: { profile: { select: { displayName: true } } } },
        },
      },
      review: { select: { decision: true } },
    } as const;

    const fetchByIds = async (ids: string[]) => {
      const dedup = [...new Set(ids)];
      if (dedup.length === 0) return [];
      const where: Prisma.MatchRoomWhereInput =
        filterAnd.length > 0
          ? { id: { in: dedup }, AND: filterAnd }
          : { id: { in: dedup } };
      return this.prisma.matchRoom.findMany({
        where,
        select: roomSelect,
        orderBy: [{ match: { scheduledDate: 'desc' } }, { createdAt: 'desc' }],
      });
    };

    /** Exact-hit lookups (CUID / code) return at most one row; pagination metadata is normalized. */
    const exactHitMeta = (itemCount: number) => ({
      total: itemCount,
      page: 1,
      limit,
      totalPages: itemCount > 0 ? 1 : 0,
    });

    if (q.length >= 2) {
      const isProbableCuid =
        /^c[a-z0-9]{20,}$/i.test(q) ||
        (q.length >= 20 && /^[a-z0-9]+$/i.test(q));

      if (isProbableCuid) {
        const byRoomWhere: Prisma.MatchRoomWhereInput =
          filterAnd.length > 0 ? { id: q, AND: filterAnd } : { id: q };
        const byRoom = await this.prisma.matchRoom.findFirst({
          where: byRoomWhere,
          select: { id: true },
        });
        if (byRoom) {
          const rows = await fetchByIds([byRoom.id]);
          const items = mapRows(rows);
          return { items, ...exactHitMeta(items.length) };
        }
        const m = await this.prisma.match.findFirst({
          where: {
            id: q,
            ...(filters?.matchStatus ? { status: filters.matchStatus } : {}),
            ...(filterAnd.length > 0
              ? { matchRoom: { is: { AND: filterAnd } } }
              : {}),
          },
          select: { matchRoom: { select: { id: true } } },
        });
        if (m?.matchRoom?.id) {
          const rows = await fetchByIds([m.matchRoom.id]);
          const items = mapRows(rows);
          return { items, ...exactHitMeta(items.length) };
        }
        return empty(page, limit);
      }

      const sixCharCode = /^[A-HJKMNP-Z2-9]{6}$/i;
      if (sixCharCode.test(q)) {
        const upper = q.toUpperCase();
        const room = await this.prisma.matchRoom.findFirst({
          where: {
            AND: [
              { OR: [{ roomCode: upper }, { verificationCode: upper }] },
              ...filterAnd,
            ],
          },
          select: { id: true },
        });
        if (room) {
          const rows = await fetchByIds([room.id]);
          const items = mapRows(rows);
          return { items, ...exactHitMeta(items.length) };
        }
        return empty(page, limit);
      }
    }

    const since = new Date(Date.now() - 180 * 24 * 60 * 60 * 1000);

    if (q.length >= 2) {
      const users = await this.prisma.user.findMany({
        where: {
          profile: {
            displayName: { contains: q, mode: 'insensitive' },
          },
        },
        select: { id: true },
        take: 80,
      });
      if (users.length === 0) {
        return empty(page, limit);
      }
      const userIds = users.map((u) => u.id);
      const nameWhere: Prisma.MatchRoomWhereInput = {
        AND: [
          ...filterAnd,
          {
            match: {
              AND: [
                { scheduledDate: { gte: since } },
                {
                  OR: [
                    { player1Id: { in: userIds } },
                    { player2Id: { in: userIds } },
                  ],
                },
                ...matchStatusClause,
              ],
            },
          },
        ],
      };

      const [total, rows] = await Promise.all([
        this.prisma.matchRoom.count({ where: nameWhere }),
        this.prisma.matchRoom.findMany({
          where: nameWhere,
          select: roomSelect,
          orderBy: [{ match: { scheduledDate: 'desc' } }, { createdAt: 'desc' }],
          skip,
          take: limit,
        }),
      ]);
      const totalPages = total > 0 ? Math.ceil(total / limit) : 0;
      return {
        items: mapRows(rows),
        total,
        page,
        limit,
        totalPages,
      };
    }

    // Filter-only browse (no text query): recent match rooms matching filters
    const listWhere: Prisma.MatchRoomWhereInput = {
      AND: [
        ...filterAnd,
        {
          match: {
            AND: [{ scheduledDate: { gte: since } }, ...matchStatusClause],
          },
        },
      ],
    };
    const [total, rows] = await Promise.all([
      this.prisma.matchRoom.count({ where: listWhere }),
      this.prisma.matchRoom.findMany({
        where: listWhere,
        select: roomSelect,
        orderBy: [{ match: { scheduledDate: 'desc' } }, { createdAt: 'desc' }],
        skip,
        take: limit,
      }),
    ]);
    const totalPages = total > 0 ? Math.ceil(total / limit) : 0;
    return {
      items: mapRows(rows),
      total,
      page,
      limit,
      totalPages,
    };
  }
}

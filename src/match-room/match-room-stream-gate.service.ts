import {
  Injectable,
  Logger,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { ConfigService } from '../config/config.service';
import { StreamValidationService } from '../match-proof/stream-validation.service';
import { MatchRoomStatus, MatchStatus, Prisma, StreamPlatform } from '@prisma/client';
import { Interval } from '@nestjs/schedule';
import { mobileEvidence } from '../match-proof/mobile-vod.util';

export type TrustLevel = 'NONE' | 'LOW' | 'MEDIUM' | 'HIGH' | 'VERY_HIGH';

export type RoomStreamPhase =
  | 'WAITING_FOR_ACTIVATION'
  | 'WAITING_FOR_STREAM'
  | 'STREAM_DETECTED'
  | 'READY_TO_START'
  | 'IN_PROGRESS'
  | 'COMPLETED';

export interface StreamGateSnapshot {
  verificationCode: string;
  /** Both players chose a platform (informational). */
  bothActivated: boolean;
  /** At least one player activated Twitch/YouTube — required to start. */
  atLeastOneActivated: boolean;
  atLeastOneLive: boolean;
  streamStable: boolean;
  liveCount: number;
  streamSetupExpired: boolean;
  streamSetupDeadlineAt: string | null;
  trustLevel: TrustLevel;
  confidence: number;
  roomStreamPhase: RoomStreamPhase;
  player1: {
    activated: boolean;
    platform: string | null;
    subject: string | null;
    isLive: boolean;
  };
  player2: {
    activated: boolean;
    platform: string | null;
    subject: string | null;
    isLive: boolean;
  };
  featuredEmbed: {
    type: 'twitch' | 'youtube' | null;
    twitchChannel: string | null;
    youtubeVideoId: string | null;
    /** Channel id (UC…) for `/embed/live_stream?channel=` when API lags behind Studio. */
    youtubeChannelId: string | null;
  };
  /** When title token is required, false means live title missing roomCode/verificationCode. */
  streamTitleTokenValid: boolean;
  /** True if any live player stream title contained roomCode or verificationCode (even when not required). */
  streamTitleContainsRoomOrVerificationToken: boolean;
}

const STABILITY_MS = 25_000;
const MIN_CONSECUTIVE = 2;
const MONITOR_INTERVAL_MS = 30_000;
const activePilot = {
  status: MatchRoomStatus.ACTIVE,
  matchStartedAt: { not: null },
  matchEndedAt: null,
  match: { status: MatchStatus.IN_PROGRESS },
  mobileStreamEvidence: { not: Prisma.AnyNull },
} satisfies Prisma.MatchRoomWhereInput;
type Binding = ReturnType<typeof mobileEvidence.parse>['streams'][number];

type RoomWithMatch = {
  id: string;
  roomCode: string;
  verificationCode: string;
  status: MatchRoomStatus;
  matchStartedAt: Date | null;
  matchEndedAt: Date | null;
  streamSetupDeadlineAt: Date | null;
  player1StreamPlatform: StreamPlatform | null;
  player1StreamSubject: string | null;
  player1StreamActivatedAt: Date | null;
  player2StreamPlatform: StreamPlatform | null;
  player2StreamSubject: string | null;
  player2StreamActivatedAt: Date | null;
  streamGateLiveSince: Date | null;
  streamGateConsecutiveLive: number;
  streamFeaturedTwitchLogin: string | null;
  streamFeaturedYoutubeVideoId: string | null;
  streamLastProbeAt: Date | null;
  mobileStreamEvidence: Prisma.JsonValue;
  match: { player1Id: string; player2Id: string; status: MatchStatus };
};

@Injectable()
export class MatchRoomStreamGateService {
  private readonly logger = new Logger(MatchRoomStreamGateService.name);
  private monitoring = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly streamValidation: StreamValidationService,
    private readonly configService: ConfigService,
  ) {}

  async activateStream(roomCode: string, userId: string, platform: 'TWITCH' | 'YOUTUBE') {
    const room = await this.prisma.matchRoom.findUnique({
      where: { roomCode },
      include: {
        match: { select: { player1Id: true, player2Id: true, status: true } },
      },
    });

    if (!room) throw new NotFoundException('Room not found');

    const { match } = room;
    if (match.player1Id !== userId && match.player2Id !== userId) {
      throw new ForbiddenException('You are not a participant in this match');
    }

    const reconnect = room.mobileStreamEvidence != null && !!room.matchStartedAt &&
      !room.matchEndedAt && room.status === MatchRoomStatus.ACTIVE &&
      match.status === MatchStatus.IN_PROGRESS;
    if (room.matchStartedAt && !reconnect) {
      throw new BadRequestException('Cannot change stream activation after the match has started');
    }

    if (
      !reconnect && room.streamSetupDeadlineAt &&
      Date.now() > room.streamSetupDeadlineAt.getTime()
    ) {
      throw new BadRequestException({
        code: 'STREAM_SETUP_DEADLINE',
        message: 'Stream setup time has expired for this room.',
      });
    }

    const isPlayer1 = match.player1Id === userId;
    const prismaPlatform =
      platform === 'TWITCH' ? StreamPlatform.TWITCH : StreamPlatform.YOUTUBE;

    let subject: string;

    if (platform === 'TWITCH') {
      const oauth = await this.prisma.oAuthAccount.findUnique({
        where: {
          userId_provider: { userId, provider: 'TWITCH' },
        },
      });
      if (!oauth?.username) {
        throw new BadRequestException(
          'Link your Twitch account in settings before choosing Twitch for this match.',
        );
      }
      subject = oauth.username.toLowerCase();
    } else {
      const yt = await this.prisma.oAuthAccount.findUnique({
        where: {
          userId_provider: { userId, provider: 'YOUTUBE' },
        },
      });
      if (!yt?.providerId) {
        throw new BadRequestException(
          'Link your YouTube channel under Profile → Linked Connections before choosing YouTube for this match.',
        );
      }
      subject = yt.providerId;
    }

    const data = isPlayer1
      ? {
          player1StreamPlatform: prismaPlatform,
          player1StreamSubject: subject,
          player1StreamActivatedAt: new Date(),
        }
      : {
          player2StreamPlatform: prismaPlatform,
          player2StreamSubject: subject,
          player2StreamActivatedAt: new Date(),
        };

    const updated = await this.prisma.matchRoom.updateMany({
      where: { id: room.id, ...(reconnect ? activePilot : { matchStartedAt: null }) },
      data,
    });
    if (!updated.count) throw new BadRequestException('Room is no longer open for stream activation.');

    return { activated: true, platform, subject };
  }

  /**
   * @param viewerUserId - `undefined`: internal/server callers keep full snapshot.
   * `null` or a non-participant id: `verificationCode` is stripped from the result.
   */
  async probeByRoomCode(
    roomCode: string,
    viewerUserId?: string | null,
  ): Promise<StreamGateSnapshot> {
    const room = await this.prisma.matchRoom.findUnique({
      where: { roomCode },
      include: {
        match: { select: { player1Id: true, player2Id: true, status: true } },
      },
    });

    if (!room) throw new NotFoundException('Room not found');

    const { snapshot } = await this.probeAndPersist(room);
    return this.maybeRedactVerification(
      snapshot,
      room.match,
      viewerUserId,
    );
  }

  private maybeRedactVerification(
    snapshot: StreamGateSnapshot,
    match: { player1Id: string; player2Id: string },
    viewerUserId?: string | null,
  ): StreamGateSnapshot {
    if (viewerUserId === undefined) {
      return snapshot;
    }
    if (
      viewerUserId === match.player1Id ||
      viewerUserId === match.player2Id
    ) {
      return snapshot;
    }
    return { ...snapshot, verificationCode: '' };
  }

  /**
   * Ensures stream gate rules pass for kickoff. Returns whether live titles contained room/verification
   * tokens (persisted on the room for post-match risk scoring when title rule is optional).
   */
  async assertKickoffAllowed(roomCode: string): Promise<{
    streamTitleHadRoomOrVerificationToken: boolean;
  }> {
    const snapshot = await this.probeByRoomCode(roomCode);

    if (snapshot.streamSetupExpired) {
      throw new BadRequestException({
        code: 'STREAM_SETUP_DEADLINE',
        message: 'Stream setup deadline passed. This room can no longer be started.',
      });
    }

    if (!snapshot.atLeastOneActivated) {
      throw new BadRequestException({
        code: 'STREAM_ACTIVATION_INCOMPLETE',
        message:
          'At least one player must activate Twitch or YouTube (linked account) for this match.',
      });
    }

    if (!snapshot.atLeastOneLive) {
      throw new BadRequestException({
        code: 'STREAM_NOT_LIVE',
        message:
          'An activated player must be live on Twitch or YouTube before kick off.',
      });
    }

    if (!snapshot.streamStable) {
      throw new BadRequestException({
        code: 'STREAM_NOT_STABLE',
        message:
          'Stream must be live for at least 25 seconds with consecutive confirmations before kick off.',
      });
    }

    if (
      this.configService.get('STREAM_GATE_REQUIRE_TITLE_TOKEN') === true &&
      !snapshot.streamTitleTokenValid
    ) {
      throw new BadRequestException({
        code: 'STREAM_TITLE_MISMATCH',
        message:
          'Live stream title must include your room code or verification code (set in OBS / stream settings).',
      });
    }

    return {
      streamTitleHadRoomOrVerificationToken:
        snapshot.streamTitleContainsRoomOrVerificationToken,
    };
  }

  private computeTitleTokenSignals(
    roomCode: string,
    verificationCode: string,
    requireTitleToken: boolean,
    liveTitles: (string | null)[],
  ): { gateAllowsKickoff: boolean; containsTokenInLiveTitle: boolean } {
    const titleTokens = [roomCode, verificationCode].filter(
      (t): t is string => !!t && t.length >= 4,
    );
    if (titleTokens.length === 0) {
      return { gateAllowsKickoff: true, containsTokenInLiveTitle: true };
    }
    let containsTokenInLiveTitle = false;
    for (const lt of liveTitles) {
      if (!lt) continue;
      const upper = lt.toUpperCase();
      if (titleTokens.some((tok) => upper.includes(tok.toUpperCase()))) {
        containsTokenInLiveTitle = true;
        break;
      }
    }
    const gateAllowsKickoff = !requireTitleToken || containsTokenInLiveTitle;
    return { gateAllowsKickoff, containsTokenInLiveTitle };
  }

  async assertMobileKickoffAllowed(roomCode: string): Promise<{
    streamTitleHadRoomOrVerificationToken: boolean;
    streams: Binding[];
  }> {
    const room = await this.prisma.matchRoom.findUnique({
      where: { roomCode },
      include: { match: { select: { player1Id: true, player2Id: true, status: true } } },
    });
    if (!room) throw new NotFoundException('Room not found');
    const { snapshot, streams } = await this.probeAndPersist(room, true);
    if (snapshot.streamSetupExpired) {
      throw new BadRequestException({
        code: 'STREAM_SETUP_DEADLINE',
        message: 'Stream setup deadline passed. This room can no longer be started.',
      });
    }
    if (!streams.length) {
      throw new BadRequestException({
        code: snapshot.atLeastOneActivated ? 'STREAM_NOT_LIVE' : 'STREAM_ACTIVATION_INCOMPLETE',
        message: 'An activated participant must be live on Twitch or YouTube before kickoff.',
      });
    }
    return {
      streamTitleHadRoomOrVerificationToken: snapshot.streamTitleContainsRoomOrVerificationToken,
      streams,
    };
  }

  @Interval(MONITOR_INTERVAL_MS)
  async monitorMobileStreams() {
    if (this.monitoring) return;
    this.monitoring = true;
    try {
      const rooms = await this.prisma.matchRoom.findMany({
        where: {
          ...activePilot,
          OR: [
            { streamLastProbeAt: null },
            { streamLastProbeAt: { lte: new Date(Date.now() - MONITOR_INTERVAL_MS) } },
          ],
        },
        orderBy: [{ streamLastProbeAt: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }],
        take: 8,
        include: { match: { select: { player1Id: true, player2Id: true, status: true } } },
      });
      await Promise.all(rooms.map(async (room) => {
        try {
          await this.probeAndPersist(room);
        } catch (error) {
          this.logger.warn(`Mobile stream check failed for ${room.id}: ${String(error)}`);
        }
      }));
    } finally {
      this.monitoring = false;
    }
  }

  private advanceEvidence(room: RoomWithMatch, live: Binding[], at: Date) {
    const parsed = mobileEvidence.safeParse(room.mobileStreamEvidence);
    if (!parsed.success) return undefined;
    const { streams, gaps } = parsed.data;
    const last = gaps[gaps.length - 1];
    const timestamp = at.toISOString();
    if (!live.length) {
      if (last?.to === null) return undefined;
      gaps.push({ from: timestamp, to: null });
      return parsed.data;
    }
    let changed = false;
    if (last?.to === null) {
      last.to = timestamp;
      changed = true;
    }
    // Review accepts one binding per participant. Keep offline players' IDs
    // and never weaken an existing binding on a missing provider ID.
    for (const binding of live) {
      const index = streams.findIndex((s) => s.playerId === binding.playerId);
      const old = streams[index];
      if (!old) {
        streams.push(binding);
      } else if (old.platform !== binding.platform || old.subject !== binding.subject ||
        (binding.videoId && old.videoId !== binding.videoId)) {
        streams[index] = binding;
      } else continue;
      changed = true;
    }
    return changed ? parsed.data : undefined;
  }

  private async probeAndPersist(room: RoomWithMatch, mobileKickoff = false): Promise<{
    snapshot: StreamGateSnapshot;
    streams: Binding[];
  }> {
    const pilot = room.mobileStreamEvidence != null;
    const streams: Binding[] = [];
    const p1Act =
      !!room.player1StreamPlatform &&
      !!room.player1StreamSubject &&
      !!room.player1StreamActivatedAt;
    const p2Act =
      !!room.player2StreamPlatform &&
      !!room.player2StreamSubject &&
      !!room.player2StreamActivatedAt;
    const bothActivated = p1Act && p2Act;
    const atLeastOneActivated = p1Act || p2Act;

    let p1Live = false;
    let p2Live = false;
    let featuredTwitch: string | null = null;
    let featuredYoutube: string | null = null;

    const probePlayer = async (
      playerId: string,
      platform: StreamPlatform | null,
      subject: string | null,
    ): Promise<{
      live: boolean;
      youtubeVideoId: string | null;
      title: string | null;
    }> => {
      if (!platform || !subject) {
        return { live: false, youtubeVideoId: null, title: null };
      }
      if (platform === StreamPlatform.TWITCH) {
        const r = await this.streamValidation.isTwitchUserLive(subject);
        if (r.isLive) streams.push({ playerId, platform, subject, videoId: r.streamId ?? null });
        return {
          live: r.isLive,
          youtubeVideoId: null,
          title: r.title,
        };
      }
      if (platform === StreamPlatform.YOUTUBE) {
        const r = pilot || mobileKickoff
          ? await this.streamValidation.isYouTubeChannelLive(subject, true)
          : await this.streamValidation.isYouTubeChannelLive(subject);
        if (r.isLive) streams.push({ playerId, platform, subject, videoId: r.videoId ?? null });
        return {
          live: r.isLive,
          youtubeVideoId: r.videoId,
          title: r.title,
        };
      }
      return { live: false, youtubeVideoId: null, title: null };
    };

    let p1YoutubeId: string | null = null;
    let p2YoutubeId: string | null = null;
    let p1Title: string | null = null;
    let p2Title: string | null = null;

    if (p1Act && room.player1StreamPlatform && room.player1StreamSubject) {
      const r1 = await probePlayer(
        room.match.player1Id,
        room.player1StreamPlatform,
        room.player1StreamSubject,
      );
      p1Live = r1.live;
      p1YoutubeId = r1.youtubeVideoId;
      p1Title = r1.title;
    }

    if (p2Act && room.player2StreamPlatform && room.player2StreamSubject) {
      const r2 = await probePlayer(
        room.match.player2Id,
        room.player2StreamPlatform,
        room.player2StreamSubject,
      );
      p2Live = r2.live;
      p2YoutubeId = r2.youtubeVideoId;
      p2Title = r2.title;
    }

    const requireTitleToken =
      this.configService.get('STREAM_GATE_REQUIRE_TITLE_TOKEN') === true;
    const liveTitlesForToken: (string | null)[] = [];
    if (p1Live) liveTitlesForToken.push(p1Title);
    if (p2Live) liveTitlesForToken.push(p2Title);
    const { gateAllowsKickoff, containsTokenInLiveTitle } =
      this.computeTitleTokenSignals(
        room.roomCode,
        room.verificationCode,
        requireTitleToken,
        liveTitlesForToken,
      );
    const streamTitleTokenValid = gateAllowsKickoff;
    const streamTitleContainsRoomOrVerificationToken =
      containsTokenInLiveTitle;

    if (p1Live) {
      if (room.player1StreamPlatform === StreamPlatform.TWITCH) {
        featuredTwitch = room.player1StreamSubject;
      } else {
        featuredYoutube = p1YoutubeId;
      }
    } else if (p2Live) {
      if (room.player2StreamPlatform === StreamPlatform.TWITCH) {
        featuredTwitch = room.player2StreamSubject;
      } else {
        featuredYoutube = p2YoutubeId;
      }
    }

    const liveCount = (p1Live ? 1 : 0) + (p2Live ? 1 : 0);
    const atLeastOneLive = liveCount >= 1;

    const now = Date.now();
    let nextLiveSince = room.streamGateLiveSince;
    let nextConsecutive = room.streamGateConsecutiveLive;

    if (atLeastOneLive) {
      if (!nextLiveSince) {
        nextLiveSince = new Date();
      }
      nextConsecutive = room.streamGateConsecutiveLive + 1;
    } else {
      nextLiveSince = null;
      nextConsecutive = 0;
    }

    const streamStable =
      atLeastOneLive &&
      nextLiveSince != null &&
      now - nextLiveSince.getTime() >= STABILITY_MS &&
      nextConsecutive >= MIN_CONSECUTIVE;

    const streamSetupExpired =
      !!room.streamSetupDeadlineAt &&
      now > room.streamSetupDeadlineAt.getTime() &&
      !room.matchStartedAt;

    const data = {
      streamGateLiveSince: nextLiveSince,
      streamGateConsecutiveLive: nextConsecutive,
      streamFeaturedTwitchLogin: featuredTwitch,
      streamFeaturedYoutubeVideoId: featuredYoutube,
      streamLastProbeAt: new Date(now),
    };
    if (pilot || mobileKickoff) {
      // Compare the exact observation inputs after provider I/O. Never replay
      // stale results over a reconnect, another probe, or full-time.
      const updated = await this.prisma.matchRoom.updateMany({
        where: {
          id: room.id,
          ...(pilot ? activePilot : { matchStartedAt: null, matchEndedAt: null }),
          mobileStreamEvidence: { equals: room.mobileStreamEvidence ?? Prisma.DbNull },
          streamLastProbeAt: room.streamLastProbeAt,
          player1StreamActivatedAt: room.player1StreamActivatedAt,
          player1StreamSubject: room.player1StreamSubject,
          player1StreamPlatform: room.player1StreamPlatform,
          player2StreamActivatedAt: room.player2StreamActivatedAt,
          player2StreamSubject: room.player2StreamSubject,
          player2StreamPlatform: room.player2StreamPlatform,
        },
        data: {
          ...data,
          mobileStreamEvidence: pilot ? this.advanceEvidence(room, streams, data.streamLastProbeAt) : undefined,
        },
      });
      if (mobileKickoff && !updated.count) {
        throw new BadRequestException('Stream state changed. Retry kickoff.');
      }
    } else {
      await this.prisma.matchRoom.updateMany({
        where: { id: room.id, mobileStreamEvidence: { equals: Prisma.DbNull } },
        data,
      });
    }

    const { trustLevel, confidence } = this.computeTrust(
      atLeastOneActivated,
      liveCount,
      streamStable,
    );

    const roomStreamPhase = this.resolvePhase(
      room,
      atLeastOneActivated,
      atLeastOneLive,
      streamStable,
    );

    const featuredEmbedType: 'twitch' | 'youtube' | null = featuredTwitch
      ? 'twitch'
      : featuredYoutube
        ? 'youtube'
        : null;

    const youtubeChannelIdForEmbed = ((): string | null => {
      if (
        p1Live &&
        room.player1StreamPlatform === StreamPlatform.YOUTUBE &&
        room.player1StreamSubject
      ) {
        return room.player1StreamSubject.trim();
      }
      if (
        p2Live &&
        room.player2StreamPlatform === StreamPlatform.YOUTUBE &&
        room.player2StreamSubject
      ) {
        return room.player2StreamSubject.trim();
      }
      if (
        p1Act &&
        room.player1StreamPlatform === StreamPlatform.YOUTUBE &&
        room.player1StreamSubject
      ) {
        return room.player1StreamSubject.trim();
      }
      if (
        p2Act &&
        room.player2StreamPlatform === StreamPlatform.YOUTUBE &&
        room.player2StreamSubject
      ) {
        return room.player2StreamSubject.trim();
      }
      return null;
    })();

    const snapshot: StreamGateSnapshot = {
      verificationCode: room.verificationCode,
      bothActivated,
      atLeastOneActivated,
      atLeastOneLive,
      streamStable,
      liveCount,
      streamSetupExpired,
      streamSetupDeadlineAt: room.streamSetupDeadlineAt
        ? room.streamSetupDeadlineAt.toISOString()
        : null,
      trustLevel,
      confidence,
      roomStreamPhase,
      player1: {
        activated: p1Act,
        platform: room.player1StreamPlatform,
        subject: room.player1StreamSubject,
        isLive: p1Live,
      },
      player2: {
        activated: p2Act,
        platform: room.player2StreamPlatform,
        subject: room.player2StreamSubject,
        isLive: p2Live,
      },
      featuredEmbed: {
        type: featuredEmbedType,
        twitchChannel: featuredTwitch,
        youtubeVideoId: featuredYoutube,
        youtubeChannelId: youtubeChannelIdForEmbed,
      },
      streamTitleTokenValid,
      streamTitleContainsRoomOrVerificationToken,
    };
    return { snapshot, streams };
  }

  private computeTrust(
    atLeastOneActivated: boolean,
    liveCount: number,
    streamStable: boolean,
  ): { trustLevel: TrustLevel; confidence: number } {
    if (!atLeastOneActivated) {
      return { trustLevel: 'NONE', confidence: 0 };
    }
    if (liveCount === 0) {
      return { trustLevel: 'LOW', confidence: 28 };
    }
    if (!streamStable) {
      return { trustLevel: 'MEDIUM', confidence: 58 };
    }
    if (liveCount === 1) {
      return { trustLevel: 'HIGH', confidence: 84 };
    }
    return { trustLevel: 'VERY_HIGH', confidence: 95 };
  }

  private resolvePhase(
    room: RoomWithMatch,
    atLeastOneActivated: boolean,
    atLeastOneLive: boolean,
    streamStable: boolean,
  ): RoomStreamPhase {
    if (
      room.match.status === MatchStatus.COMPLETED ||
      room.status === MatchRoomStatus.COMPLETED
    ) {
      return 'COMPLETED';
    }
    if (room.matchStartedAt) {
      return 'IN_PROGRESS';
    }
    if (!atLeastOneActivated) {
      return 'WAITING_FOR_ACTIVATION';
    }
    if (!atLeastOneLive) {
      return 'WAITING_FOR_STREAM';
    }
    if (!streamStable) {
      return 'STREAM_DETECTED';
    }
    return 'READY_TO_START';
  }
}

import {
  Injectable,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { ConfigService } from '../config/config.service';
import { StreamValidationService } from '../match-proof/stream-validation.service';
import { MatchRoomStatus, MatchStatus, StreamPlatform } from '@prisma/client';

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
  match: { player1Id: string; player2Id: string; status: MatchStatus };
};

@Injectable()
export class MatchRoomStreamGateService {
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

    if (room.matchStartedAt) {
      throw new BadRequestException('Cannot change stream activation after the match has started');
    }

    if (
      room.streamSetupDeadlineAt &&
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

    await this.prisma.matchRoom.update({
      where: { id: room.id },
      data,
    });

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

    const snapshot = await this.probeAndPersist(room as RoomWithMatch);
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

  private async probeAndPersist(room: RoomWithMatch): Promise<StreamGateSnapshot> {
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
        return {
          live: r.isLive,
          youtubeVideoId: null,
          title: r.title,
        };
      }
      if (platform === StreamPlatform.YOUTUBE) {
        const r = await this.streamValidation.isYouTubeChannelLive(subject);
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
        room.player1StreamPlatform,
        room.player1StreamSubject,
      );
      p1Live = r1.live;
      p1YoutubeId = r1.youtubeVideoId;
      p1Title = r1.title;
    }

    if (p2Act && room.player2StreamPlatform && room.player2StreamSubject) {
      const r2 = await probePlayer(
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

    await this.prisma.matchRoom.update({
      where: { id: room.id },
      data: {
        streamGateLiveSince: nextLiveSince,
        streamGateConsecutiveLive: nextConsecutive,
        streamFeaturedTwitchLogin: featuredTwitch,
        streamFeaturedYoutubeVideoId: featuredYoutube,
        streamLastProbeAt: new Date(),
      },
    });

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

    return {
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

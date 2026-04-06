import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import { PrismaService } from '../database/prisma.service';
import { ConfigService } from '../config/config.service';
import { StreamPlatform, ProofValidationStatus } from '@prisma/client';

interface StreamMetadata {
  isLive: boolean;
  startedAt: Date | null;
  endedAt: Date | null;
  vodAvailable: boolean;
  streamId: string | null;
  title: string | null;
}

const STREAM_CACHE_TTL_MS = 5 * 60 * 1000;

@Injectable()
export class StreamValidationService {
  private readonly logger = new Logger(StreamValidationService.name);
  private readonly metadataCache = new Map<string, { data: StreamMetadata; expiresAt: number }>();

  /** Cached app access token from client_credentials (when TWITCH_ACCESS_TOKEN is not set). */
  private twitchAppAccessToken: string | null = null;
  private twitchAppTokenExpiresAt = 0;
  private twitchAppTokenInFlight: Promise<string | null> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * Bearer token for Twitch Helix. Uses TWITCH_ACCESS_TOKEN if set; otherwise
   * obtains an app access token with client_id + client_secret (same creds as user OAuth).
   */
  private async getTwitchHelixAuth(): Promise<{
    clientId: string;
    accessToken: string;
  } | null> {
    const clientId = (this.configService.get('TWITCH_CLIENT_ID') as string | undefined)?.trim();
    if (!clientId) {
      this.logger.warn('TWITCH_CLIENT_ID is not configured');
      return null;
    }

    const staticToken = (
      this.configService.get('TWITCH_ACCESS_TOKEN') as string | undefined
    )?.trim();
    if (staticToken) {
      return { clientId, accessToken: staticToken };
    }

    const clientSecret = (
      this.configService.get('TWITCH_CLIENT_SECRET') as string | undefined
    )?.trim();
    if (!clientSecret) {
      this.logger.warn(
        'Twitch Helix: set TWITCH_ACCESS_TOKEN or TWITCH_CLIENT_SECRET (for automatic app token) to enable live checks',
      );
      return null;
    }

    const now = Date.now();
    if (
      this.twitchAppAccessToken &&
      this.twitchAppTokenExpiresAt > now + 60_000
    ) {
      return { clientId, accessToken: this.twitchAppAccessToken };
    }

    if (this.twitchAppTokenInFlight) {
      const token = await this.twitchAppTokenInFlight;
      return token ? { clientId, accessToken: token } : null;
    }

    this.twitchAppTokenInFlight = (async () => {
      try {
        const params = new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          grant_type: 'client_credentials',
        });
        const res = await axios.post<{
          access_token: string;
          expires_in: number;
        }>('https://id.twitch.tv/oauth2/token', params.toString(), {
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          timeout: 10_000,
        });
        const token = res.data?.access_token;
        const expiresIn = res.data?.expires_in ?? 3600;
        if (!token) {
          this.logger.error('Twitch client_credentials response missing access_token');
          return null;
        }
        this.twitchAppAccessToken = token;
        this.twitchAppTokenExpiresAt = Date.now() + expiresIn * 1000;
        return token;
      } catch (err) {
        this.logger.error(
          `Twitch client_credentials error: ${(err as Error).message}`,
        );
        this.twitchAppAccessToken = null;
        this.twitchAppTokenExpiresAt = 0;
        return null;
      } finally {
        this.twitchAppTokenInFlight = null;
      }
    })();

    const token = await this.twitchAppTokenInFlight;
    return token ? { clientId, accessToken: token } : null;
  }

  async validateStream(matchStreamId: string): Promise<{
    isValid: boolean;
    error?: string;
  }> {
    const stream = await this.prisma.matchStream.findUnique({
      where: { id: matchStreamId },
      include: {
        matchRoom: {
          select: { matchStartedAt: true, matchEndedAt: true },
        },
      },
    });

    if (!stream) return { isValid: false, error: 'Stream record not found' };

    let metadata: StreamMetadata | null = null;
    try {
      metadata = await this.fetchStreamMetadata(stream.platform, stream.streamUrl);
    } catch (err) {
      const error = `API error: ${(err as Error).message}`;
      await this.prisma.matchStream.update({
        where: { id: matchStreamId },
        data: {
          validationStatus: ProofValidationStatus.PENDING,
          validationError: error,
          validatedAt: new Date(),
        },
      });
      return { isValid: false, error };
    }

    if (!metadata) {
      await this.prisma.matchStream.update({
        where: { id: matchStreamId },
        data: {
          validationStatus: ProofValidationStatus.INVALID,
          validationError: 'Could not fetch stream metadata',
          validatedAt: new Date(),
        },
      });
      return { isValid: false, error: 'Could not fetch stream metadata' };
    }

    const validationError = this.performTemporalValidation(
      metadata,
      stream.matchRoom.matchStartedAt,
      stream.matchRoom.matchEndedAt,
    );

    const isValid = !validationError;

    await this.prisma.matchStream.update({
      where: { id: matchStreamId },
      data: {
        streamId: metadata.streamId,
        streamStartedAt: metadata.startedAt,
        streamEndedAt: metadata.endedAt,
        isLiveVerified: metadata.isLive,
        vodAvailable: metadata.vodAvailable,
        validationStatus: isValid
          ? ProofValidationStatus.VALID
          : ProofValidationStatus.INVALID,
        validationError: validationError || null,
        validatedAt: new Date(),
      },
    });

    return { isValid, error: validationError };
  }

  private performTemporalValidation(
    metadata: StreamMetadata,
    matchStartedAt: Date | null,
    matchEndedAt: Date | null,
  ): string | undefined {
    if (!matchStartedAt || !matchEndedAt) return 'Match timing unavailable';
    if (!metadata.startedAt) return 'Stream start time unknown';

    const graceMs = 5 * 60 * 1000;
    const earlyEndMs = 2 * 60 * 1000;

    if (metadata.startedAt.getTime() > matchStartedAt.getTime() + graceMs) {
      return 'Stream started too late (must start within 5 minutes of match start)';
    }

    if (metadata.endedAt) {
      if (metadata.endedAt.getTime() < matchEndedAt.getTime() - earlyEndMs) {
        return 'Stream ended too early (must continue until at least 2 minutes before match end)';
      }

      const matchDuration = matchEndedAt.getTime() - matchStartedAt.getTime();
      const overlapStart = Math.max(
        metadata.startedAt.getTime(),
        matchStartedAt.getTime(),
      );
      const overlapEnd = Math.min(
        metadata.endedAt.getTime(),
        matchEndedAt.getTime(),
      );
      const overlap = Math.max(0, overlapEnd - overlapStart);

      if (overlap / matchDuration < 0.8) {
        return 'Stream overlap with match duration is less than 80%';
      }
    }

    return undefined;
  }

  private async fetchStreamMetadata(
    platform: StreamPlatform,
    url: string,
  ): Promise<StreamMetadata | null> {
    const cached = this.metadataCache.get(url);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }

    let metadata: StreamMetadata | null = null;

    switch (platform) {
      case StreamPlatform.TWITCH:
        metadata = await this.fetchTwitchMetadata(url);
        break;
      case StreamPlatform.YOUTUBE:
        metadata = await this.fetchYouTubeMetadata(url);
        break;
      default:
        metadata = {
          isLive: false,
          startedAt: null,
          endedAt: null,
          vodAvailable: false,
          streamId: null,
          title: null,
        };
    }

    if (metadata) {
      this.metadataCache.set(url, {
        data: metadata,
        expiresAt: Date.now() + STREAM_CACHE_TTL_MS,
      });
    }

    return metadata;
  }

  private async fetchTwitchMetadata(url: string): Promise<StreamMetadata | null> {
    const channelMatch = url.match(/twitch\.tv\/(\w+)/);
    if (!channelMatch) return null;

    const channelName = channelMatch[1];
    const auth = await this.getTwitchHelixAuth();
    if (!auth) {
      return null;
    }

    try {
      const streamsRes = await axios.get('https://api.twitch.tv/helix/streams', {
        params: { user_login: channelName },
        headers: {
          'Client-ID': auth.clientId,
          Authorization: `Bearer ${auth.accessToken}`,
        },
        timeout: 5000,
      });

      const streamData = streamsRes.data?.data?.[0];
      if (streamData) {
        return {
          isLive: true,
          startedAt: new Date(streamData.started_at),
          endedAt: null,
          vodAvailable: false,
          streamId: streamData.id,
          title: streamData.title,
        };
      }

      const usersRes = await axios.get('https://api.twitch.tv/helix/users', {
        params: { login: channelName },
        headers: {
          'Client-ID': auth.clientId,
          Authorization: `Bearer ${auth.accessToken}`,
        },
        timeout: 5000,
      });
      const userId = usersRes.data?.data?.[0]?.id;
      if (userId) {
        const videosRes = await axios.get('https://api.twitch.tv/helix/videos', {
          params: { user_id: userId, first: 1, type: 'archive' },
          headers: {
            'Client-ID': auth.clientId,
            Authorization: `Bearer ${auth.accessToken}`,
          },
          timeout: 5000,
        });
        const vod = videosRes.data?.data?.[0];
        if (vod) {
          return {
            isLive: false,
            startedAt: new Date(vod.created_at),
            endedAt: null,
            vodAvailable: true,
            streamId: vod.id,
            title: vod.title,
          };
        }
      }

      return {
        isLive: false,
        startedAt: null,
        endedAt: null,
        vodAvailable: false,
        streamId: null,
        title: null,
      };
    } catch (err) {
      this.logger.error(`Twitch API error: ${(err as Error).message}`);
      throw err;
    }
  }

  private async fetchYouTubeMetadata(url: string): Promise<StreamMetadata | null> {
    const videoMatch = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/)([a-zA-Z0-9_-]+)/);
    if (!videoMatch) return null;

    const videoId = videoMatch[1];
    const apiKey = this.configService.get('YOUTUBE_API_KEY') as string | undefined;

    if (!apiKey) {
      this.logger.warn('YouTube API key not configured');
      return null;
    }

    try {
      const res = await axios.get('https://www.googleapis.com/youtube/v3/videos', {
        params: {
          id: videoId,
          part: 'snippet,liveStreamingDetails',
          key: apiKey,
        },
        timeout: 5000,
      });

      const video = res.data?.items?.[0];
      if (!video) return null;

      const liveDetails = video.liveStreamingDetails;
      const isLive = video.snippet?.liveBroadcastContent === 'live';

      return {
        isLive,
        startedAt: liveDetails?.actualStartTime
          ? new Date(liveDetails.actualStartTime)
          : null,
        endedAt: liveDetails?.actualEndTime
          ? new Date(liveDetails.actualEndTime)
          : null,
        vodAvailable: !isLive && !!video.snippet?.title,
        streamId: videoId,
        title: video.snippet?.title || null,
      };
    } catch (err) {
      this.logger.error(`YouTube API error: ${(err as Error).message}`);
      throw err;
    }
  }

  /**
   * Public watch URL for the stream as VOD (Twitch archive) or YouTube video.
   * Twitch: only when a VOD exists (not while live — live stream id is not a video id).
   * YouTube: same watch URL as the submitted broadcast (live or archive).
   */
  async resolveReplayWatchUrl(
    platform: StreamPlatform,
    streamUrl: string,
    bypassCache = false,
  ): Promise<string | null> {
    if (bypassCache) {
      this.metadataCache.delete(streamUrl);
    }
    try {
      const m = await this.fetchStreamMetadata(platform, streamUrl);
      if (!m?.streamId) return null;
      if (platform === StreamPlatform.YOUTUBE) {
        return `https://www.youtube.com/watch?v=${m.streamId}`;
      }
      if (platform === StreamPlatform.TWITCH && m.vodAvailable) {
        return `https://www.twitch.tv/videos/${m.streamId}`;
      }
      return null;
    } catch (err) {
      this.logger.warn(
        `resolveReplayWatchUrl failed (${platform}): ${(err as Error).message}`,
      );
      return null;
    }
  }

  /** Live check by Twitch login (lowercase) for match-room kickoff gate. */
  async isTwitchUserLive(login: string): Promise<{
    isLive: boolean;
    streamId: string | null;
    title: string | null;
    startedAt: Date | null;
  }> {
    const channelName = login.replace(/^#/, '').toLowerCase();
    const auth = await this.getTwitchHelixAuth();
    if (!auth) {
      return { isLive: false, streamId: null, title: null, startedAt: null };
    }

    try {
      const streamsRes = await axios.get('https://api.twitch.tv/helix/streams', {
        params: { user_login: channelName },
        headers: {
          'Client-ID': auth.clientId,
          Authorization: `Bearer ${auth.accessToken}`,
        },
        timeout: 5000,
      });

      const streamData = streamsRes.data?.data?.[0];
      if (streamData) {
        return {
          isLive: true,
          streamId: streamData.id,
          title: streamData.title ?? null,
          startedAt: new Date(streamData.started_at),
        };
      }
      return { isLive: false, streamId: null, title: null, startedAt: null };
    } catch (err) {
      this.logger.error(`Twitch live check error: ${(err as Error).message}`);
      return { isLive: false, streamId: null, title: null, startedAt: null };
    }
  }

  /** Live broadcast for a YouTube channel (channel id UC…). */
  async isYouTubeChannelLive(channelId: string): Promise<{
    isLive: boolean;
    videoId: string | null;
    title: string | null;
  }> {
    const apiKey = this.configService.get('YOUTUBE_API_KEY') as string | undefined;
    if (!apiKey) {
      this.logger.warn('YouTube API key not configured');
      return { isLive: false, videoId: null, title: null };
    }

    try {
      const res = await axios.get('https://www.googleapis.com/youtube/v3/search', {
        params: {
          part: 'snippet',
          channelId: channelId.trim(),
          eventType: 'live',
          type: 'video',
          maxResults: 1,
          key: apiKey,
        },
        timeout: 5000,
      });

      const item = res.data?.items?.[0];
      if (item?.id?.videoId) {
        return {
          isLive: true,
          videoId: item.id.videoId,
          title: item.snippet?.title ?? null,
        };
      }
      return { isLive: false, videoId: null, title: null };
    } catch (err) {
      this.logger.error(`YouTube live search error: ${(err as Error).message}`);
      return { isLive: false, videoId: null, title: null };
    }
  }

  async submitStream(
    matchRoomId: string,
    playerId: string,
    streamUrl: string,
  ) {
    const platform = this.detectPlatform(streamUrl);

    const stream = await this.prisma.matchStream.create({
      data: {
        matchRoomId,
        playerId,
        platform,
        streamUrl,
      },
    });

    const result = await this.validateStream(stream.id);
    return { streamId: stream.id, ...result };
  }

  private detectPlatform(url: string): StreamPlatform {
    if (url.includes('twitch.tv')) return StreamPlatform.TWITCH;
    if (url.includes('youtube.com') || url.includes('youtu.be'))
      return StreamPlatform.YOUTUBE;
    return StreamPlatform.OTHER;
  }
}

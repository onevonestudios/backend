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

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
  ) {}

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
    const clientId = this.configService.get('TWITCH_CLIENT_ID') as string | undefined;
    const accessToken = this.configService.get('TWITCH_ACCESS_TOKEN') as string | undefined;

    if (!clientId || !accessToken) {
      this.logger.warn('Twitch API credentials not configured');
      return null;
    }

    try {
      const streamsRes = await axios.get('https://api.twitch.tv/helix/streams', {
        params: { user_login: channelName },
        headers: {
          'Client-ID': clientId,
          Authorization: `Bearer ${accessToken}`,
        },
        timeout: 5000,
      });

      const streamData = streamsRes.data?.data?.[0];
      console.log('streamData', streamData);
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
          'Client-ID': clientId,
          Authorization: `Bearer ${accessToken}`,
        },
        timeout: 5000,
      });
      console.log('usersRes', usersRes);
      const userId = usersRes.data?.data?.[0]?.id;
      console.log('userId', userId);
      if (userId) {
        const videosRes = await axios.get('https://api.twitch.tv/helix/videos', {
          params: { user_id: userId, first: 1, type: 'archive' },
          headers: {
            'Client-ID': clientId,
            Authorization: `Bearer ${accessToken}`,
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

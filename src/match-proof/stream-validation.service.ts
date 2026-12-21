import { Injectable, Logger } from '@nestjs/common';
import axios, { type AxiosResponse } from 'axios';
import { PrismaService } from '../database/prisma.service';
import { ConfigService } from '../config/config.service';
import {
  StreamPlatform,
  ProofValidationStatus,
  ContentAnalysisStatus,
  OAuthProvider,
} from '@prisma/client';
import {
  textContainsRoomCode,
  textContainsVerificationCode,
} from './verification-code-text.util';
import {
  computeEffectiveStreamEndUtcMs,
  parseTwitchHelixDuration,
  parseYoutubeIso8601Duration,
  performMatchWindowTemporalValidation,
  streamMetadataOverlapsMatchWindow,
} from './stream-validation-temporal.util';
import { validateMobileWindow } from './mobile-vod-timing';

interface StreamMetadata {
  isLive: boolean;
  startedAt: Date | null;
  endedAt: Date | null;
  vodAvailable: boolean;
  streamId: string | null;
  title: string | null;
  /** Twitch Helix archive duration (seconds); used when `endedAt` is absent. */
  durationSec?: number | null;
}

const STREAM_CACHE_TTL_MS = 5 * 60 * 1000;

/** Same anonymous client id Twitch’s web player uses (see Streamlink `TwitchAPI.CLIENT_ID`). */
const TWITCH_WEB_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';

/**
 * Persisted GQL hash for `PlaybackAccessToken` (VOD). Update if Twitch changes persisted queries.
 * @see https://github.com/streamlink/streamlink/blob/master/src/streamlink/plugins/twitch.py
 */
const TWITCH_PLAYBACK_ACCESS_TOKEN_HASH =
  'ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9';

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

  /** keyless = scrape; data_api = YouTube Data API only; both = API then keyless if not live or API errors. */
  private youtubeStreamSource(): 'keyless' | 'data_api' | 'both' {
    const raw = (
      this.configService.get('YOUTUBE_STREAM_SOURCE') as string | undefined
    )
      ?.trim()
      .toLowerCase();
    if (raw === 'data_api' || raw === 'official' || raw === 'api') {
      return 'data_api';
    }
    if (raw === 'both' || raw === 'hybrid') {
      return 'both';
    }
    return 'keyless';
  }

  /**
   * Bearer token for Twitch Helix. Uses TWITCH_ACCESS_TOKEN if set; otherwise
   * obtains an app access token with client_id + client_secret (same creds as user OAuth).
   */
  /**
   * Exposed publicly so other services (e.g. `StreamCheckService`) can talk to
   * Twitch Helix without duplicating the app-token caching/refresh flow.
   */
  async getTwitchHelixAuth(): Promise<{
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

  /**
   * Re-resolve a Twitch channel URL to the latest VOD URL after a broadcast ends (Helix).
   * No-op for non-Twitch rows. Keeps channel URL while the stream is still live.
   */
  async syncTwitchStreamRecording(matchStreamId: string): Promise<void> {
    const stream = await this.prisma.matchStream.findUnique({
      where: { id: matchStreamId },
      include: {
        matchRoom: {
          select: { matchStartedAt: true, matchEndedAt: true },
        },
      },
    });
    if (!stream || stream.platform !== StreamPlatform.TWITCH) {
      return;
    }

    this.metadataCache.delete(stream.streamUrl);
    const metadata = await this.fetchTwitchMetadata(
      stream.streamUrl,
      stream.matchRoom.matchStartedAt && stream.matchRoom.matchEndedAt
        ? {
            matchStartedAt: stream.matchRoom.matchStartedAt,
            matchEndedAt: stream.matchRoom.matchEndedAt,
          }
        : undefined,
    );
    if (!metadata) {
      return;
    }

    let nextUrl = stream.streamUrl;
    if (
      !metadata.isLive &&
      metadata.vodAvailable &&
      metadata.streamId &&
      /^\d+$/.test(metadata.streamId)
    ) {
      nextUrl = `https://www.twitch.tv/videos/${metadata.streamId}`;
    }

    await this.prisma.matchStream.update({
      where: { id: matchStreamId },
      data: {
        streamUrl: nextUrl,
        streamId: metadata.streamId,
        streamStartedAt: metadata.startedAt,
        streamEndedAt: metadata.endedAt,
        isLiveVerified: metadata.isLive,
        vodAvailable: metadata.vodAvailable,
        validatedAt: new Date(),
      },
    });
  }

  /**
   * After a broadcast, resolve channel-style YouTube rows to a concrete `watch?v=` URL using feed + metadata.
   */
  async syncYouTubeStreamRecording(matchStreamId: string): Promise<void> {
    const stream = await this.prisma.matchStream.findUnique({
      where: { id: matchStreamId },
      include: {
        matchRoom: {
          select: { matchStartedAt: true, matchEndedAt: true },
        },
      },
    });
    if (!stream || stream.platform !== StreamPlatform.YOUTUBE) {
      return;
    }

    this.metadataCache.delete(stream.streamUrl);
    const metadata = await this.fetchYouTubeMetadata(
      stream.streamUrl,
      stream.matchRoom.matchStartedAt && stream.matchRoom.matchEndedAt
        ? {
            matchStartedAt: stream.matchRoom.matchStartedAt,
            matchEndedAt: stream.matchRoom.matchEndedAt,
          }
        : undefined,
    );
    if (!metadata?.streamId) {
      return;
    }

    const nextUrl = `https://www.youtube.com/watch?v=${metadata.streamId}`;
    await this.prisma.matchStream.update({
      where: { id: matchStreamId },
      data: {
        streamUrl: nextUrl,
        streamId: metadata.streamId,
        streamStartedAt: metadata.startedAt,
        streamEndedAt: metadata.endedAt,
        isLiveVerified: metadata.isLive,
        vodAvailable: metadata.vodAvailable,
        validatedAt: new Date(),
      },
    });
  }

  async validateStream(matchStreamId: string): Promise<{
    isValid: boolean;
    error?: string;
    archiveEnd?: Date;
  }> {
    const stream = await this.prisma.matchStream.findUnique({
      where: { id: matchStreamId },
      include: {
        matchRoom: {
          select: {
            matchStartedAt: true,
            matchEndedAt: true,
            roomCode: true,
            verificationCode: true,
            player1StreamSubject: true,
            player2StreamSubject: true,
            player1StreamPlatform: true,
            player2StreamPlatform: true,
            match: {
              select: {
                player1Id: true,
                player2Id: true,
                mobileDailyMatch: { select: { matchId: true } },
              },
            },
          },
        },
      },
    });

    if (!stream) return { isValid: false, error: 'Stream record not found' };

    const identityError = await this.validateBroadcasterIdentity(stream);
    if (identityError) {
      await this.prisma.matchStream.update({
        where: { id: matchStreamId },
        data: {
          validationStatus: ProofValidationStatus.INVALID,
          validationError: identityError,
          validatedAt: new Date(),
        },
      });
      return { isValid: false, error: identityError };
    }

    let metadata: StreamMetadata | null = null;
    try {
      metadata = await this.fetchStreamMetadata(
        stream.platform,
        stream.streamUrl,
        {
          matchStartedAt: stream.matchRoom.matchStartedAt,
          matchEndedAt: stream.matchRoom.matchEndedAt,
        },
      );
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

    const { match, matchStartedAt, matchEndedAt } = stream.matchRoom;
    const validateWindow = match.mobileDailyMatch
      ? validateMobileWindow
      : performMatchWindowTemporalValidation;
    const validationError = validateWindow(metadata, matchStartedAt, matchEndedAt);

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

    if (match.mobileDailyMatch && isValid && !metadata.isLive) {
      const end = computeEffectiveStreamEndUtcMs(metadata);
      if (end != null) return { isValid, archiveEnd: new Date(end) };
    }
    return { isValid, error: validationError };
  }

  private async fetchStreamMetadata(
    platform: StreamPlatform,
    url: string,
    matchWindow?: { matchStartedAt: Date | null; matchEndedAt: Date | null },
  ): Promise<StreamMetadata | null> {
    const useCache = !matchWindow;
    if (useCache) {
      const cached = this.metadataCache.get(url);
      if (cached && cached.expiresAt > Date.now()) {
        return cached.data;
      }
    }

    let metadata: StreamMetadata | null = null;

    switch (platform) {
      case StreamPlatform.TWITCH:
        metadata = await this.fetchTwitchMetadata(url, matchWindow);
        break;
      case StreamPlatform.YOUTUBE:
        metadata = await this.fetchYouTubeMetadata(url, matchWindow);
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

    if (metadata && useCache) {
      this.metadataCache.set(url, {
        data: metadata,
        expiresAt: Date.now() + STREAM_CACHE_TTL_MS,
      });
    }

    return metadata;
  }

  /**
   * Normalize twitch URLs: direct VOD ids vs channel login (first path segment).
   * `twitch.tv/videos/123` must not be parsed as login "videos" (breaks Helix user lookup).
   */
  private parseTwitchUrl(url: string): { vodId: string } | { login: string } | null {
    try {
      const u = new URL(url.trim().includes('://') ? url.trim() : `https://${url.trim()}`);
      if (!u.hostname.endsWith('twitch.tv')) return null;
      const parts = u.pathname.split('/').filter(Boolean);
      const videosIdx = parts.indexOf('videos');
      if (videosIdx >= 0 && parts[videosIdx + 1] && /^\d+$/.test(parts[videosIdx + 1])) {
        return { vodId: parts[videosIdx + 1] };
      }
      const first = parts[0];
      if (!first || !/^[a-zA-Z0-9_]{3,25}$/.test(first)) return null;
      const reserved = new Set(['videos', 'clips', 'directory', 'downloads', 'settings', 'p', 'products']);
      if (reserved.has(first.toLowerCase())) return null;
      return { login: first.toLowerCase() };
    } catch {
      return null;
    }
  }

  private helixVodRecordToStreamMetadata(vod: {
    id: string;
    created_at: string;
    title?: string;
    duration?: string;
  }): StreamMetadata {
    const durationSec = parseTwitchHelixDuration(vod.duration);
    return {
      isLive: false,
      startedAt: new Date(vod.created_at),
      endedAt: null,
      durationSec,
      vodAvailable: true,
      streamId: vod.id,
      title: vod.title ?? null,
    };
  }

  private pickFirstOverlappingStreamMetadata(
    metas: StreamMetadata[],
    matchWindow: { matchStartedAt: Date; matchEndedAt: Date },
  ): StreamMetadata | null {
    for (const m of metas) {
      if (
        streamMetadataOverlapsMatchWindow(
          {
            isLive: m.isLive,
            startedAt: m.startedAt,
            endedAt: m.endedAt ?? null,
            durationSec: m.durationSec,
          },
          matchWindow.matchStartedAt,
          matchWindow.matchEndedAt,
        )
      ) {
        return m;
      }
    }
    return null;
  }

  private async fetchTwitchVideoListForUser(
    auth: { clientId: string; accessToken: string },
    userId: string,
    type: 'archive' | 'highlight',
    first: number,
  ): Promise<StreamMetadata[]> {
    const videosRes = await axios.get('https://api.twitch.tv/helix/videos', {
      params: { user_id: userId, first, type },
      headers: {
        'Client-ID': auth.clientId,
        Authorization: `Bearer ${auth.accessToken}`,
      },
      timeout: 5000,
    });
    const rows = videosRes.data?.data ?? [];
    return rows.map((vod: { id: string; created_at: string; title?: string; duration?: string }) =>
      this.helixVodRecordToStreamMetadata(vod),
    );
  }

  /**
   * Offline channel: recent archives/highlights; when matchWindow is set, first VOD whose
   * [start, end] overlaps the buffered match window (not merely Helix `first: 1`).
   */
  private async fetchTwitchOfflineVodsForChannelUser(
    auth: { clientId: string; accessToken: string },
    userId: string,
    matchWindow?: { matchStartedAt: Date | null; matchEndedAt: Date | null },
  ): Promise<StreamMetadata | null> {
    const archives = await this.fetchTwitchVideoListForUser(
      auth,
      userId,
      'archive',
      20,
    );
    const mw =
      matchWindow?.matchStartedAt && matchWindow?.matchEndedAt
        ? {
            matchStartedAt: matchWindow.matchStartedAt,
            matchEndedAt: matchWindow.matchEndedAt,
          }
        : null;

    if (mw) {
      const fromArchives = this.pickFirstOverlappingStreamMetadata(archives, mw);
      if (fromArchives) return fromArchives;
      const highlights = await this.fetchTwitchVideoListForUser(
        auth,
        userId,
        'highlight',
        15,
      );
      return this.pickFirstOverlappingStreamMetadata(highlights, mw);
    }

    if (archives.length > 0) return archives[0]!;
    const highlights = await this.fetchTwitchVideoListForUser(
      auth,
      userId,
      'highlight',
      5,
    );
    return highlights[0] ?? null;
  }

  private async fetchTwitchMetadata(
    url: string,
    matchWindow?: { matchStartedAt: Date | null; matchEndedAt: Date | null },
  ): Promise<StreamMetadata | null> {
    const parsed = this.parseTwitchUrl(url);
    if (!parsed) return null;

    const auth = await this.getTwitchHelixAuth();
    if (!auth) {
      return null;
    }

    try {
      if ('vodId' in parsed) {
        const vodRes = await axios.get('https://api.twitch.tv/helix/videos', {
          params: { id: parsed.vodId },
          headers: {
            'Client-ID': auth.clientId,
            Authorization: `Bearer ${auth.accessToken}`,
          },
          timeout: 5000,
        });
        const vod = vodRes.data?.data?.[0];
        if (!vod) {
          return {
            isLive: false,
            startedAt: null,
            endedAt: null,
            vodAvailable: false,
            streamId: null,
            title: null,
          };
        }
        return this.helixVodRecordToStreamMetadata(vod);
      }

      const channelName = parsed.login;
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
        const fromList = await this.fetchTwitchOfflineVodsForChannelUser(
          auth,
          userId,
          matchWindow,
        );
        if (fromList) return fromList;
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

  /** Browser-like headers so YouTube serves the same public HTML as a normal visitor. */
  private static readonly youtubePublicFetchHeaders = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
    Accept:
      'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
  } as const;

  private decodeHtmlEntities(raw: string): string {
    return raw
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>');
  }

  /** GET with redirects (channel /live often 302 → watch). */
  private async youtubeFetchPublicResponse(
    url: string,
    timeoutMs: number,
    maxRedirects = 10,
    signal?: AbortSignal,
  ): Promise<AxiosResponse<string> | null> {
    try {
      const res = await axios.get<string>(url, {
        headers: StreamValidationService.youtubePublicFetchHeaders,
        signal,
        timeout: timeoutMs,
        maxRedirects,
        responseType: 'text',
        transformResponse: [(d) => d],
        validateStatus: (s) => s >= 200 && s < 400,
      });
      return res;
    } catch {
      return null;
    }
  }

  /** GET text body from YouTube (Atom feed or watch page). No API key. */
  private async youtubeFetchPublicText(
    url: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<string | null> {
    const res = await this.youtubeFetchPublicResponse(url, timeoutMs, 10, signal);
    if (!res || typeof res.data !== 'string') {
      return null;
    }
    return res.data;
  }

  private youtubeResponseFinalUrl(res: AxiosResponse): string {
    const req = res.request as {
      res?: { responseUrl?: string };
    };
    if (req?.res?.responseUrl) {
      return String(req.res.responseUrl);
    }
    const u = res.config?.url;
    return u ? String(u) : '';
  }

  private youtubeVideoIdFromUrl(url: string): string | null {
    if (!url) return null;
    let u = url;
    try {
      u = decodeURIComponent(url);
    } catch {
      /* ignore */
    }
    const m =
      u.match(/[?&]v=([a-zA-Z0-9_-]{11})(?:[&.#]|$)/) ||
      u.match(/youtu\.be\/([a-zA-Z0-9_-]{11})(?:[?#]|$)/);
    return m ? m[1] : null;
  }

  /**
   * Pull `ytInitialPlayerResponse = {...}` JSON and read videoDetails (reliable vs regex on whole HTML).
   */
  private extractYoutubeBalancedObject(html: string, openBraceIndex: number): string | null {
    if (html[openBraceIndex] !== '{') return null;
    let depth = 0;
    let inStr = false;
    let esc = false;
    let quote = '';
    for (let i = openBraceIndex; i < html.length; i++) {
      const c = html[i];
      if (inStr) {
        if (esc) {
          esc = false;
          continue;
        }
        if (c === '\\') {
          esc = true;
          continue;
        }
        if (c === quote) {
          inStr = false;
        }
        continue;
      }
      if (c === '"' || c === "'") {
        inStr = true;
        quote = c;
        continue;
      }
      if (c === '{') depth++;
      if (c === '}') {
        depth--;
        if (depth === 0) {
          return html.slice(openBraceIndex, i + 1);
        }
      }
    }
    return null;
  }

  private parseYtInitialPlayerResponse(html: string, liveChannel?: string): {
    isLive: boolean;
    title: string | null;
    videoId: string | null;
    startedAt: Date | null;
    endedAt: Date | null;
    lengthSeconds: number | null;
  } | null {
    const needles = [
      'var ytInitialPlayerResponse = ',
      'ytInitialPlayerResponse = ',
    ];
    for (const needle of needles) {
      const idx = html.indexOf(needle);
      if (idx === -1) continue;
      let pos = idx + needle.length;
      while (pos < html.length && /\s/.test(html[pos])) pos++;
      if (html[pos] !== '{') continue;
      const jsonStr = this.extractYoutubeBalancedObject(html, pos);
      if (!jsonStr) continue;
      try {
        const data = JSON.parse(jsonStr) as Record<string, unknown>;
        const details = data.videoDetails as
          | Record<string, unknown>
          | undefined;
        if (!details) continue;
        const videoId = (details.videoId as string) || null;
        const title = (details.title as string) || null;
        const isLive = details.isLiveContent === true;
        const micro = data['microformat'] as Record<string, unknown> | undefined;
        const ls = micro?.['playerMicroformatRenderer'] as
          | Record<string, unknown>
          | undefined;
        const liveBd = ls?.liveBroadcastDetails as
          | Record<string, unknown>
          | undefined;
        const isLiveNow = liveBd?.isLiveNow === true;
        const startRaw = liveBd?.startTimestamp as string | undefined;
        const endRaw = liveBd?.endTimestamp as string | undefined;
        const startedAt = startRaw
          ? (() => {
              const ms = Date.parse(startRaw);
              return Number.isNaN(ms) ? null : new Date(ms);
            })()
          : null;
        const endedAt = endRaw
          ? (() => {
              const ms = Date.parse(endRaw);
              return Number.isNaN(ms) ? null : new Date(ms);
            })()
          : null;
        const lenRaw = details.lengthSeconds;
        const lengthSeconds =
          typeof lenRaw === 'string'
            ? parseInt(lenRaw, 10)
            : typeof lenRaw === 'number'
              ? lenRaw
              : null;
        return {
          // Archives and premieres can also have isLiveContent set. A mobile
          // binding needs the current broadcaster, not a recommended video.
          isLive: liveChannel
            ? details.channelId === liveChannel && !endRaw &&
              (isLiveNow || (liveBd?.isLiveNow == null && details.isLive === true))
            : isLive || isLiveNow,
          title,
          videoId,
          startedAt,
          endedAt,
          lengthSeconds:
            lengthSeconds != null && !Number.isNaN(lengthSeconds)
              ? lengthSeconds
              : null,
        };
      } catch {
        continue;
      }
    }
    return null;
  }

  /** Candidate watch ids from channel /live HTML when there is no redirect to watch. */
  private youtubeCandidateVideoIdsFromLiveOrWatchHtml(html: string): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    const push = (id: string | null | undefined) => {
      if (!id || id.length !== 11) return;
      if (seen.has(id)) return;
      seen.add(id);
      out.push(id);
    };
    const canon = html.match(
      /<link[^>]+rel="canonical"[^>]+href="([^"]+)"/i,
    );
    if (canon?.[1]) push(this.youtubeVideoIdFromUrl(canon[1]));
    const ogUrl = html.match(/<meta\s+property="og:url"\s+content="([^"]*)"/i);
    if (ogUrl?.[1]) push(this.youtubeVideoIdFromUrl(ogUrl[1]));
    const vidQuoted = /"videoId"\s*:\s*"([a-zA-Z0-9_-]{11})"/g;
    let m: RegExpExecArray | null;
    while ((m = vidQuoted.exec(html)) !== null) {
      push(m[1]);
      if (out.length >= 24) break;
    }
    const watchRe =
      /https:\/\/www\.youtube\.com\/watch\?[^"'\s>]*v=([a-zA-Z0-9_-]{11})/g;
    while ((m = watchRe.exec(html)) !== null) {
      push(m[1]);
      if (out.length >= 24) break;
    }
    return out;
  }

  /** Ordered video ids from `feeds/videos.xml?channel_id=` (public Atom). */
  private youtubeVideoIdsFromChannelAtomFeedXml(
    xml: string,
    maxIds: number,
  ): string[] {
    const ids: string[] = [];
    const seen = new Set<string>();
    const ytVid =
      /<(?:[a-zA-Z]+:)?videoId>([a-zA-Z0-9_-]{11})<\/(?:[a-zA-Z]+:)?videoId>/g;
    let m: RegExpExecArray | null;
    while ((m = ytVid.exec(xml)) !== null) {
      const id = m[1];
      if (!seen.has(id)) {
        seen.add(id);
        ids.push(id);
        if (ids.length >= maxIds) return ids;
      }
    }
    const linkRe =
      /href="https:\/\/www\.youtube\.com\/watch\?v=([a-zA-Z0-9_-]{11})[^"]*"/g;
    while ((m = linkRe.exec(xml)) !== null) {
      const id = m[1];
      if (!seen.has(id)) {
        seen.add(id);
        ids.push(id);
        if (ids.length >= maxIds) return ids;
      }
    }
    return ids;
  }

  private async youtubeRecentVideoIdsFromChannelFeed(
    channelId: string,
    maxIds: number,
    signal?: AbortSignal,
  ): Promise<string[]> {
    const cid = channelId.trim();
    if (!cid.startsWith('UC') || cid.length < 3) {
      return [];
    }
    const url = `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(cid)}`;
    const xml = await this.youtubeFetchPublicText(url, 8000, signal);
    if (!xml) {
      return [];
    }
    return this.youtubeVideoIdsFromChannelAtomFeedXml(xml, maxIds);
  }

  /**
   * Parse public /watch (or post-redirect /live) HTML: ytInitialPlayerResponse first, then fallbacks.
   */
  private parseYouTubeWatchPage(html: string): {
    isLive: boolean;
    title: string | null;
    startedAt: Date | null;
    endedAt: Date | null;
    durationSec: number | null;
  } {
    const fromPlayer = this.parseYtInitialPlayerResponse(html);

    let title: string | null = fromPlayer?.title ?? null;
    if (!title) {
      const og = html.match(
        /<meta\s+property="og:title"\s+content="([^"]*)"/i,
      );
      const titleTag = html.match(/<title>([^<]*)<\/title>/i);
      const rawTitle = og?.[1] ?? titleTag?.[1];
      if (rawTitle) {
        let t = this.decodeHtmlEntities(rawTitle.trim());
        if (t.endsWith(' - YouTube')) {
          t = t.slice(0, -10).trim();
        }
        title = t || null;
      }
    }

    const regexLive =
      /"isLiveContent"\s*:\s*true/.test(html) ||
      /"isLiveNow"\s*:\s*true/.test(html) ||
      /"liveBroadcastContent"\s*:\s*"live"/.test(html) ||
      /"broadcastType"\s*:\s*"LIVE"/.test(html) ||
      /\bLIVE_STREAM_MODE\b/.test(html);

    const isLive =
      fromPlayer?.isLive === true || regexLive;

    const pickIso = (key: string): Date | null => {
      const re = new RegExp(`"${key}"\\s*:\\s*"([^"]+)"`);
      const match = html.match(re);
      if (!match?.[1]) return null;
      const ms = Date.parse(match[1]);
      return Number.isNaN(ms) ? null : new Date(ms);
    };

    const lenMatch = html.match(/"lengthSeconds"\s*:\s*"(\d+)"/);
    const durationSec =
      fromPlayer?.lengthSeconds ??
      (lenMatch?.[1] ? parseInt(lenMatch[1], 10) : null);
    return {
      isLive,
      title,
      startedAt:
        fromPlayer?.startedAt ?? pickIso('actualStartTime'),
      endedAt: fromPlayer?.endedAt ?? pickIso('actualEndTime'),
      durationSec:
        durationSec != null && !Number.isNaN(durationSec) ? durationSec : null,
    };
  }

  private formatYouTubeDataApiError(err: unknown): string {
    if (axios.isAxiosError(err) && err.response?.data) {
      const data = err.response.data as {
        error?: {
          message?: string;
          errors?: Array<{ reason?: string; domain?: string; message?: string }>;
        };
      };
      const status = err.response.status;
      const first = data?.error?.errors?.[0];
      const reason = first?.reason;
      const apiMsg = data?.error?.message ?? first?.message;
      if (reason || apiMsg) {
        return `HTTP ${status}${reason ? ` [${reason}]` : ''}${apiMsg ? `: ${apiMsg}` : ''}`;
      }
      try {
        return `HTTP ${status}: ${JSON.stringify(data)}`;
      } catch {
        return `HTTP ${status}`;
      }
    }
    return err instanceof Error ? err.message : String(err);
  }

  /**
   * Uploads playlist id for a standard channel id (UC… → UU…).
   * @see https://developers.google.com/youtube/v3/docs/channels#resource
   */
  private youtubeUploadsPlaylistId(channelId: string): string | null {
    const cid = channelId.trim();
    if (cid.startsWith('UC') && cid.length >= 3) {
      return `UU${cid.slice(2)}`;
    }
    return null;
  }

  private async youtubeResolveUploadsPlaylistId(
    apiKey: string,
    channelId: string,
    signal?: AbortSignal,
  ): Promise<string | null> {
    const cid = channelId.trim();
    const direct = this.youtubeUploadsPlaylistId(cid);
    if (direct) return direct;
    try {
      const res = await axios.get(
        'https://www.googleapis.com/youtube/v3/channels',
        {
          params: { part: 'contentDetails', id: cid, key: apiKey },
          signal,
          timeout: 8000,
        },
      );
      return (
        res.data?.items?.[0]?.contentDetails?.relatedPlaylists?.uploads ?? null
      );
    } catch {
      return null;
    }
  }

  private async youtubeFindLiveVideoFromUploads(
    apiKey: string,
    channelId: string,
    signal?: AbortSignal,
  ): Promise<{ videoId: string; title: string | null } | null> {
    const playlistId = await this.youtubeResolveUploadsPlaylistId(
      apiKey,
      channelId,
      signal,
    );
    if (!playlistId) return null;

    try {
      const plRes = await axios.get(
        'https://www.googleapis.com/youtube/v3/playlistItems',
        {
          signal,
          params: {
            part: 'contentDetails',
            playlistId,
            maxResults: 15,
            key: apiKey,
          },
          timeout: 8000,
        },
      );
      const ids = (plRes.data?.items ?? [])
        .map(
          (row: { contentDetails?: { videoId?: string } }) =>
            row?.contentDetails?.videoId,
        )
        .filter((id: string | undefined): id is string => !!id);
      if (ids.length === 0) return null;

      const vRes = await axios.get(
        'https://www.googleapis.com/youtube/v3/videos',
        {
          params: {
            part: 'snippet,liveStreamingDetails',
            id: ids.slice(0, 12).join(','),
            key: apiKey,
          },
          signal,
          timeout: 8000,
        },
      );
      for (const v of vRes.data?.items ?? []) {
        const content = v?.snippet?.liveBroadcastContent;
        if (content === 'live') {
          return {
            videoId: v.id,
            title: v?.snippet?.title ?? null,
          };
        }
      }
    } catch (err) {
      this.logger.warn(
        `YouTube Data API uploads/live probe: ${(err as Error).message}`,
      );
    }
    return null;
  }

  /**
   * YouTube Data API path for live on a channel. Returns null if the API call fails (quota, network);
   * otherwise returns a definitive result including not live.
   */
  private async isYouTubeChannelLiveDataApi(
    channelId: string,
    apiKey: string,
    signal?: AbortSignal,
  ): Promise<{ isLive: boolean; videoId: string | null; title: string | null } | null> {
    const cid = channelId.trim();
    if (!cid) {
      return { isLive: false, videoId: null, title: null };
    }

    try {
      const fromUploads = await this.youtubeFindLiveVideoFromUploads(
        apiKey,
        cid,
        signal,
      );
      if (fromUploads) {
        return {
          isLive: true,
          videoId: fromUploads.videoId,
          title: fromUploads.title,
        };
      }

      const liveSearch = await axios.get(
        'https://www.googleapis.com/youtube/v3/search',
        {
          signal,
          params: {
            part: 'snippet',
            channelId: cid,
            eventType: 'live',
            type: 'video',
            maxResults: 3,
            key: apiKey,
          },
          timeout: 8000,
        },
      );
      const liveItems = liveSearch.data?.items ?? [];
      if (liveItems.length > 0) {
        const videoIds = liveItems
          .map((i: { id?: { videoId?: string } }) => i?.id?.videoId)
          .filter(Boolean) as string[];
        if (videoIds.length > 0) {
          const vRes = await axios.get(
            'https://www.googleapis.com/youtube/v3/videos',
            {
              params: {
                part: 'snippet,liveStreamingDetails',
                id: videoIds.join(','),
                key: apiKey,
              },
              signal,
              timeout: 8000,
            },
          );
          for (const v of vRes.data?.items ?? []) {
            if (v?.snippet?.liveBroadcastContent === 'live') {
              return {
                isLive: true,
                videoId: v.id,
                title: v?.snippet?.title ?? null,
              };
            }
          }
        }
      }

      const recentSearch = await axios.get(
        'https://www.googleapis.com/youtube/v3/search',
        {
          signal,
          params: {
            part: 'snippet',
            channelId: cid,
            type: 'video',
            order: 'date',
            maxResults: 8,
            key: apiKey,
          },
          timeout: 8000,
        },
      );
      const recentIds = (recentSearch.data?.items ?? [])
        .map((i: { id?: { videoId?: string } }) => i?.id?.videoId)
        .filter(Boolean) as string[];
      if (recentIds.length > 0) {
        const vRes2 = await axios.get(
          'https://www.googleapis.com/youtube/v3/videos',
          {
            params: {
              part: 'snippet,liveStreamingDetails',
              id: recentIds.join(','),
              key: apiKey,
            },
            signal,
            timeout: 8000,
          },
        );
        for (const v of vRes2.data?.items ?? []) {
          if (v?.snippet?.liveBroadcastContent === 'live') {
            return {
              isLive: true,
              videoId: v.id,
              title: v?.snippet?.title ?? null,
            };
          }
        }
      }

      return { isLive: false, videoId: null, title: null };
    } catch (err) {
      this.logger.warn(
        `YouTube Data API live search: ${this.formatYouTubeDataApiError(err)}`,
      );
      return null;
    }
  }

  /** UC… from activation or `https://www.youtube.com/channel/UC…` stream rows. */
  private parseYoutubeChannelIdFromUrl(url: string): string | null {
    const t = url.trim();
    if (/^UC[a-zA-Z0-9_-]{10,}$/.test(t)) {
      return t;
    }
    try {
      const u = new URL(t.includes('://') ? t : `https://${t}`);
      if (!u.hostname.endsWith('youtube.com')) return null;
      const m = u.pathname.match(/^\/channel\/(UC[a-zA-Z0-9_-]+)/i);
      return m ? m[1] : null;
    } catch {
      return null;
    }
  }

  private async fetchYouTubeWatchVideoMetadata(
    videoId: string,
  ): Promise<StreamMetadata | null> {
    try {
      const html = await this.youtubeFetchPublicText(
        `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
        9000,
      );
      if (!html) {
        return null;
      }
      if (
        html.includes('Video unavailable') ||
        html.includes('This video is unavailable')
      ) {
        return null;
      }

      const parsed = this.parseYouTubeWatchPage(html);
      if (!parsed.title && !parsed.isLive) {
        return null;
      }

      return {
        isLive: parsed.isLive,
        startedAt: parsed.startedAt,
        endedAt: parsed.endedAt,
        durationSec: parsed.durationSec,
        vodAvailable: !parsed.isLive && !!parsed.title,
        streamId: videoId,
        title: parsed.title,
      };
    } catch (err) {
      this.logger.warn(
        `YouTube watch metadata (keyless) failed: ${(err as Error).message}`,
      );
      return null;
    }
  }

  private async fetchYouTubeMetadataForChannelIdKeyless(
    channelId: string,
    matchWindow?: { matchStartedAt: Date | null; matchEndedAt: Date | null },
  ): Promise<StreamMetadata | null> {
    const ids = await this.youtubeRecentVideoIdsFromChannelFeed(
      channelId.trim(),
      20,
    );
    const mw =
      matchWindow?.matchStartedAt && matchWindow?.matchEndedAt
        ? {
            matchStartedAt: matchWindow.matchStartedAt,
            matchEndedAt: matchWindow.matchEndedAt,
          }
        : null;

    if (mw) {
      for (const vid of ids) {
        const meta = await this.fetchYouTubeWatchVideoMetadata(vid);
        if (!meta?.title) continue;
        if (
          streamMetadataOverlapsMatchWindow(
            {
              isLive: meta.isLive,
              startedAt: meta.startedAt,
              endedAt: meta.endedAt,
              durationSec: meta.durationSec,
            },
            mw.matchStartedAt,
            mw.matchEndedAt,
          )
        ) {
          return {
            ...meta,
            vodAvailable: !meta.isLive && !!meta.title,
          };
        }
      }
      return null;
    }

    for (const vid of ids) {
      const meta = await this.fetchYouTubeWatchVideoMetadata(vid);
      if (!meta) continue;
      if (!meta.isLive && meta.title) {
        return {
          ...meta,
          vodAvailable: true,
        };
      }
    }
    for (const vid of ids) {
      const meta = await this.fetchYouTubeWatchVideoMetadata(vid);
      if (meta?.title) {
        return {
          ...meta,
          vodAvailable: !meta.isLive && !!meta.title,
        };
      }
    }
    return null;
  }

  private youTubeDataApiVideoToStreamMetadata(video: {
    id?: string;
    snippet?: {
      title?: string;
      liveBroadcastContent?: string;
      publishedAt?: string;
    };
    liveStreamingDetails?: {
      actualStartTime?: string;
      actualEndTime?: string;
    };
    contentDetails?: { duration?: string };
  }): StreamMetadata | null {
    if (!video?.id || !video.snippet) return null;
    const isLive = video.snippet.liveBroadcastContent === 'live';
    const liveDetails = video.liveStreamingDetails;
    const durationSec = parseYoutubeIso8601Duration(
      video.contentDetails?.duration,
    );
    const startedAt = liveDetails?.actualStartTime
      ? new Date(liveDetails.actualStartTime)
      : video.snippet.publishedAt
        ? new Date(video.snippet.publishedAt)
        : null;
    return {
      isLive,
      startedAt,
      endedAt: liveDetails?.actualEndTime
        ? new Date(liveDetails.actualEndTime)
        : null,
      durationSec: durationSec ?? null,
      vodAvailable: !isLive && !!video.snippet.title,
      streamId: video.id,
      title: video.snippet.title || null,
    };
  }

  private async fetchYouTubeChannelLatestDataApi(
    channelId: string,
    apiKey: string,
    matchWindow?: { matchStartedAt: Date | null; matchEndedAt: Date | null },
  ): Promise<StreamMetadata | null> {
    try {
      const search = await axios.get(
        'https://www.googleapis.com/youtube/v3/search',
        {
          params: {
            part: 'snippet',
            channelId: channelId.trim(),
            order: 'date',
            type: 'video',
            maxResults: 15,
            key: apiKey,
          },
          timeout: 8000,
        },
      );
      const videoIds = (search.data?.items ?? [])
        .map((i: { id?: { videoId?: string } }) => i?.id?.videoId)
        .filter((id: string | undefined): id is string => !!id);
      if (videoIds.length === 0) return null;

      const res = await axios.get('https://www.googleapis.com/youtube/v3/videos', {
        params: {
          id: videoIds.join(','),
          part: 'snippet,liveStreamingDetails,contentDetails',
          key: apiKey,
        },
        timeout: 8000,
      });
      const items = res.data?.items ?? [];
      const metas: StreamMetadata[] = [];
      for (const video of items) {
        const m = this.youTubeDataApiVideoToStreamMetadata(video);
        if (m) metas.push(m);
      }

      const mw =
        matchWindow?.matchStartedAt && matchWindow?.matchEndedAt
          ? {
              matchStartedAt: matchWindow.matchStartedAt,
              matchEndedAt: matchWindow.matchEndedAt,
            }
          : null;

      if (mw) {
        const picked = this.pickFirstOverlappingStreamMetadata(metas, mw);
        if (picked) {
          return {
            ...picked,
            vodAvailable: !picked.isLive && !!picked.title,
          };
        }
        return null;
      }

      for (const video of items) {
        const isLive = video?.snippet?.liveBroadcastContent === 'live';
        if (!isLive && video?.snippet?.title) {
          const m = this.youTubeDataApiVideoToStreamMetadata(video);
          if (m)
            return {
              ...m,
              vodAvailable: true,
            };
        }
      }
      const v = res.data?.items?.[0];
      if (v?.id && v?.snippet?.title) {
        const m = this.youTubeDataApiVideoToStreamMetadata(v);
        if (m)
          return {
            ...m,
            vodAvailable: !m.isLive,
          };
      }
    } catch (err) {
      this.logger.warn(
        `YouTube Data API channel latest: ${this.formatYouTubeDataApiError(err)}`,
      );
    }
    return null;
  }

  private async fetchYouTubeMetadataForChannel(
    channelId: string,
    matchWindow?: { matchStartedAt: Date | null; matchEndedAt: Date | null },
  ): Promise<StreamMetadata | null> {
    const mode = this.youtubeStreamSource();
    const apiKey = (
      this.configService.get('YOUTUBE_API_KEY') as string | undefined
    )?.trim();

    if ((mode === 'data_api' || mode === 'both') && apiKey) {
      const fromApi = await this.fetchYouTubeChannelLatestDataApi(
        channelId,
        apiKey,
        matchWindow,
      );
      if (fromApi) return fromApi;
      if (mode === 'data_api') return null;
    }

    if (mode === 'keyless' || mode === 'both') {
      return this.fetchYouTubeMetadataForChannelIdKeyless(
        channelId,
        matchWindow,
      );
    }
    return null;
  }

  private async fetchYouTubeMetadataDataApi(
    url: string,
    apiKey: string,
  ): Promise<StreamMetadata | null> {
    const videoMatch = url.match(
      /(?:youtube\.com\/watch\?v=|youtu\.be\/)([a-zA-Z0-9_-]+)/,
    );
    if (!videoMatch) return null;

    const videoId = videoMatch[1];

    try {
      const res = await axios.get('https://www.googleapis.com/youtube/v3/videos', {
        params: {
          id: videoId,
          part: 'snippet,liveStreamingDetails,contentDetails',
          key: apiKey,
        },
        timeout: 5000,
      });

      const video = res.data?.items?.[0];
      if (!video) return null;

      const m = this.youTubeDataApiVideoToStreamMetadata(video);
      if (!m) return null;
      return {
        ...m,
        streamId: videoId,
        vodAvailable: !m.isLive && !!video.snippet?.title,
      };
    } catch (err) {
      this.logger.warn(
        `YouTube Data API metadata: ${this.formatYouTubeDataApiError(err)}`,
      );
      return null;
    }
  }

  private async fetchYouTubeMetadataKeyless(
    url: string,
  ): Promise<StreamMetadata | null> {
    const videoMatch = url.match(
      /(?:youtube\.com\/watch\?v=|youtu\.be\/)([a-zA-Z0-9_-]+)/,
    );
    if (!videoMatch) return null;
    return this.fetchYouTubeWatchVideoMetadata(videoMatch[1]);
  }

  private async fetchYouTubeMetadata(
    url: string,
    matchWindow?: { matchStartedAt: Date | null; matchEndedAt: Date | null },
  ): Promise<StreamMetadata | null> {
    const channelId = this.parseYoutubeChannelIdFromUrl(url);
    if (channelId) {
      const mode = this.youtubeStreamSource();
      const apiKey = (
        this.configService.get('YOUTUBE_API_KEY') as string | undefined
      )?.trim();
      if (mode === 'data_api' && !apiKey) {
        this.logger.warn(
          'YOUTUBE_STREAM_SOURCE=data_api requires YOUTUBE_API_KEY',
        );
        return null;
      }
      return this.fetchYouTubeMetadataForChannel(channelId, matchWindow);
    }

    const mode = this.youtubeStreamSource();
    const apiKey = (
      this.configService.get('YOUTUBE_API_KEY') as string | undefined
    )?.trim();

    if (mode === 'data_api' && !apiKey) {
      this.logger.warn(
        'YOUTUBE_STREAM_SOURCE=data_api requires YOUTUBE_API_KEY',
      );
      return null;
    }

    if ((mode === 'data_api' || mode === 'both') && apiKey) {
      const fromApi = await this.fetchYouTubeMetadataDataApi(url, apiKey);
      if (fromApi) return fromApi;
      if (mode === 'data_api') return null;
    }

    if (mode === 'keyless' || mode === 'both') {
      return this.fetchYouTubeMetadataKeyless(url);
    }

    return null;
  }

  /**
   * Whether the stream/video title contains the verification code and/or room code
   * (Twitch Helix / YouTube Data API or keyless watch page). Most players only put tokens in the title.
   */
  async getStreamTitleRoomVerificationMatch(
    platform: StreamPlatform,
    streamUrl: string,
    roomCode: string | null | undefined,
    verificationCode: string,
  ): Promise<{ matchedVerification: boolean; matchedRoomCode: boolean }> {
    const v = verificationCode.trim();
    const rc = (roomCode ?? '').trim();
    const none = { matchedVerification: false, matchedRoomCode: false };
    if (
      platform !== StreamPlatform.TWITCH &&
      platform !== StreamPlatform.YOUTUBE
    ) {
      return none;
    }
    try {
      const meta =
        platform === StreamPlatform.TWITCH
          ? await this.fetchTwitchMetadata(streamUrl)
          : await this.fetchYouTubeMetadata(streamUrl);
      const title = meta?.title?.trim();
      if (!title) return none;
      return {
        matchedVerification:
          v.length >= 4 && textContainsVerificationCode(title, v),
        matchedRoomCode:
          rc.length >= 4 && textContainsRoomCode(title, rc),
      };
    } catch (err) {
      this.logger.warn(
        `getStreamTitleRoomVerificationMatch: ${err instanceof Error ? err.message : String(err)}`,
      );
      return none;
    }
  }

  /**
   * Whether the platform reports a title/metadata string containing the verification code
   * (Twitch Helix / YouTube Data API or keyless watch page). Complements VOD frame OCR.
   */
  async streamMetadataContainsVerificationCode(
    platform: StreamPlatform,
    streamUrl: string,
    verificationCode: string,
  ): Promise<boolean> {
    const { matchedVerification } = await this.getStreamTitleRoomVerificationMatch(
      platform,
      streamUrl,
      null,
      verificationCode,
    );
    return matchedVerification;
  }

  /**
   * Public watch URL for the stream as VOD (Twitch archive) or YouTube video.
   * Twitch: only when a VOD exists (not while live — live stream id is not a video id).
   * YouTube: same watch URL as the submitted broadcast (live or archive).
   *
   * When {@link matchWindow} is set (post-match), channel-style URLs resolve using the same
   * overlap rules as sync/validation — without it, Twitch would pick the channel’s latest archive
   * and mis-attribute replays to players who did not broadcast this match.
   */
  async resolveReplayWatchUrl(
    platform: StreamPlatform,
    streamUrl: string,
    bypassCache = false,
    matchWindow?: { matchStartedAt: Date | null; matchEndedAt: Date | null },
  ): Promise<string | null> {
    if (bypassCache) {
      this.metadataCache.delete(streamUrl);
    }
    const raw = streamUrl.trim();
    const normalized = raw.startsWith('http') ? raw : `https://${raw}`;
    if (
      platform === StreamPlatform.TWITCH &&
      /twitch\.tv\/videos\/\d+/.test(normalized)
    ) {
      return normalized;
    }
    if (platform === StreamPlatform.YOUTUBE) {
      const vm = normalized.match(
        /(?:youtube\.com\/watch\?v=|youtu\.be\/)([a-zA-Z0-9_-]{11})/,
      );
      if (vm) {
        return `https://www.youtube.com/watch?v=${vm[1]}`;
      }
    }
    try {
      const m = await this.fetchStreamMetadata(platform, streamUrl, matchWindow);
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

  /**
   * Resolves a Twitch **watch page** (`twitch.tv/videos/{id}`) to an **HLS master playlist** URL
   * (`usher.ttvnw.net/vod/v2/...`) so ffmpeg can decode video. The returned URL includes short-lived
   * signed query params; use immediately for one analysis pass. Returns null if GQL fails or the VOD
   * is unavailable (e.g. subscriber-only without auth).
   */
  async resolveTwitchVodPlaylistUrlForFfmpeg(
    twitchWatchPageUrl: string,
  ): Promise<string | null> {
    const trimmed = twitchWatchPageUrl.trim();
    const idMatch = trimmed.match(/twitch\.tv\/videos\/(\d+)/i);
    if (!idMatch) {
      return null;
    }
    const vodId = idMatch[1];

    try {
      const res = await axios.post<{
        data?: {
          videoPlaybackAccessToken?: {
            value?: string;
            signature?: string;
          };
        };
        errors?: Array<{ message?: string }>;
      }>(
        'https://gql.twitch.tv/gql',
        {
          operationName: 'PlaybackAccessToken',
          extensions: {
            persistedQuery: {
              version: 1,
              sha256Hash: TWITCH_PLAYBACK_ACCESS_TOKEN_HASH,
            },
          },
          variables: {
            isLive: false,
            login: '',
            isVod: true,
            vodID: vodId,
            playerType: 'embed',
            platform: 'site',
          },
        },
        {
          headers: {
            'Client-ID': TWITCH_WEB_CLIENT_ID,
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'User-Agent':
              'Mozilla/5.0 (compatible; onevone-vod/1.0; +https://onevone.gg)',
          },
          timeout: 15_000,
        },
      );

      const gqlErr = res.data?.errors?.[0]?.message;
      if (gqlErr) {
        this.logger.warn(`Twitch VOD ${vodId} GQL error: ${gqlErr}`);
        return null;
      }

      const tokenBlock = res.data?.data?.videoPlaybackAccessToken;
      const value = tokenBlock?.value;
      const signature = tokenBlock?.signature;
      if (!value || !signature) {
        this.logger.warn(
          `Twitch VOD ${vodId}: playback token missing (vod may be deleted or restricted)`,
        );
        return null;
      }

      const params = new URLSearchParams({
        platform: 'web',
        p: String(Math.floor(Math.random() * 1_000_000)),
        allow_source: 'true',
        allow_audio_only: 'true',
        playlist_include_framerate: 'true',
        supported_codecs: 'h264',
        nauthsig: signature,
        nauth: value,
      });

      return `https://usher.ttvnw.net/vod/v2/${vodId}.m3u8?${params.toString()}`;
    } catch (err) {
      this.logger.warn(
        `resolveTwitchVodPlaylistUrlForFfmpeg(${vodId}): ${(err as Error).message}`,
      );
      return null;
    }
  }

  /** Live check by Twitch login (lowercase) for match-room kickoff gate. */
  async isTwitchUserLive(login: string, signal?: AbortSignal): Promise<{
    providerError?: boolean;
    isLive: boolean;
    streamId: string | null;
    title: string | null;
    startedAt: Date | null;
  }> {
    const channelName = login.replace(/^#/, '').toLowerCase();
    const auth = await this.getTwitchHelixAuth();
    if (!auth) {
      return { isLive: false, streamId: null, title: null, startedAt: null, providerError: true };
    }

    try {
      const streamsRes = await axios.get('https://api.twitch.tv/helix/streams', {
        signal,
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
      return { isLive: false, streamId: null, title: null, startedAt: null, providerError: true };
    }
  }

  /** Fetch /watch?v=… and return only when the page parses as live. */
  private async youtubeKeylessProbeLiveByVideoId(
    videoId: string,
    liveChannel?: string,
    signal?: AbortSignal,
  ): Promise<{
    isLive: boolean;
    videoId: string;
    title: string | null;
  } | null> {
    const html = await this.youtubeFetchPublicText(
      `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
      9000,
      signal,
    );
    if (!html) return null;
    const parsed = this.parseYouTubeWatchPage(html);
    const player = this.parseYtInitialPlayerResponse(html, liveChannel);
    if (liveChannel ? !player?.isLive : !parsed.isLive) return null;
    return {
      isLive: true,
      videoId: player?.videoId ?? videoId,
      title: liveChannel ? player?.title ?? null : parsed.title,
    };
  }

  /**
   * Keyless live: channel `/live` (redirects to the current broadcast for many channels), then
   * candidate video ids from that HTML, then Atom feed. Uses ytInitialPlayerResponse when present.
   */
  private async isYouTubeChannelLiveKeyless(channelId: string, strict = false, signal?: AbortSignal): Promise<{
    providerError?: boolean;
    isLive: boolean;
    videoId: string | null;
    title: string | null;
  }> {
    const cid = channelId.trim();
    if (!cid) {
      return { isLive: false, videoId: null, title: null };
    }

    try {
      const liveRes = await this.youtubeFetchPublicResponse(
        `https://www.youtube.com/channel/${encodeURIComponent(cid)}/live`,
        12000,
        10,
        signal,
      );
      const tried = new Set<string>();
      if (liveRes && typeof liveRes.data === 'string') {
        const html = liveRes.data;
        const idRedirect = this.youtubeVideoIdFromUrl(
          this.youtubeResponseFinalUrl(liveRes),
        );
        const parsed = this.parseYouTubeWatchPage(html);
        const player = this.parseYtInitialPlayerResponse(html, strict ? cid : undefined);
        const vidInline = player?.videoId ?? idRedirect;
        if ((strict ? player?.isLive : parsed.isLive) && vidInline) {
          return {
            isLive: true,
            videoId: vidInline,
            title: strict ? player?.title ?? null : parsed.title,
          };
        }

        const tryIds: string[] = [];
        if (idRedirect) tryIds.push(idRedirect);
        for (const id of this.youtubeCandidateVideoIdsFromLiveOrWatchHtml(html)) {
          if (!tryIds.includes(id)) tryIds.push(id);
          if (tryIds.length >= (strict ? 2 : 14)) break;
        }
        for (const videoId of tryIds) {
          tried.add(videoId);
          const hit = await this.youtubeKeylessProbeLiveByVideoId(videoId, strict ? cid : undefined, signal);
          if (hit) {
            return {
              isLive: true,
              videoId: hit.videoId,
              title: hit.title,
            };
          }
        }
      }

      const ids = await this.youtubeRecentVideoIdsFromChannelFeed(cid, strict ? 2 : 20, signal);
      for (const videoId of ids) {
        if (strict && tried.has(videoId)) continue;
        const hit = await this.youtubeKeylessProbeLiveByVideoId(videoId, strict ? cid : undefined, signal);
        if (hit) {
          return {
            isLive: true,
            videoId: hit.videoId,
            title: hit.title,
          };
        }
      }
      return { isLive: false, videoId: null, title: null, ...(!liveRes?.data && { providerError: true }) };
    } catch (err) {
      this.logger.warn(
        `YouTube live probe (keyless) failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { isLive: false, videoId: null, title: null, providerError: true };
    }
  }

  /**
   * Live on a YouTube channel (UC…). Source from {@link YOUTUBE_STREAM_SOURCE}:
   * keyless, data_api, or both (API first, then keyless if not live or API fails).
   */
  async isYouTubeChannelLive(channelId: string, strict = false, signal?: AbortSignal): Promise<{
    providerError?: boolean;
    isLive: boolean;
    videoId: string | null;
    title: string | null;
  }> {
    const cid = channelId.trim();
    if (!cid) {
      return { isLive: false, videoId: null, title: null };
    }

    const mode = this.youtubeStreamSource();
    const apiKey = (
      this.configService.get('YOUTUBE_API_KEY') as string | undefined
    )?.trim();

    if (mode === 'data_api' && !apiKey) {
      this.logger.warn(
        'YOUTUBE_STREAM_SOURCE=data_api requires YOUTUBE_API_KEY',
      );
      return { isLive: false, videoId: null, title: null, providerError: true };
    }

    if ((mode === 'data_api' || mode === 'both') && apiKey) {
      const apiResult = await this.isYouTubeChannelLiveDataApi(cid, apiKey, signal);
      if (apiResult !== null) {
        if (apiResult.isLive) {
          return apiResult;
        }
        if (mode === 'data_api') {
          return apiResult;
        }
      } else if (mode === 'data_api') {
        return { isLive: false, videoId: null, title: null, providerError: true };
      }
    }

    return this.isYouTubeChannelLiveKeyless(cid, strict, signal);
  }

  async matchesMobileBroadcast(
    platform: StreamPlatform, archiveId: string, subject: string, videoId?: string | null,
  ) {
    if (platform === StreamPlatform.YOUTUBE) {
      return (!videoId || archiveId === videoId) &&
        await this.fetchYoutubeVideoOwnerChannelId(archiveId) === subject;
    }
    const vod = await this.fetchTwitchVodBroadcaster(archiveId);
    // Twitch's live stream_id and the archive video id are distinct.
    return !!vod && vod.userLogin === subject.replace(/^#/, '').toLowerCase() &&
      (!videoId || vod.streamId === videoId);
  }

  private async fetchTwitchVodBroadcaster(
    vodId: string,
  ): Promise<{ userId: string; userLogin: string; streamId?: string } | null> {
    const auth = await this.getTwitchHelixAuth();
    if (!auth) return null;
    try {
      const vodRes = await axios.get<{
        data: Array<{ user_id?: string; user_login?: string; stream_id?: string }>;
      }>('https://api.twitch.tv/helix/videos', {
        params: { id: vodId },
        headers: {
          'Client-ID': auth.clientId,
          Authorization: `Bearer ${auth.accessToken}`,
        },
        timeout: 5000,
      });
      const vod = vodRes.data?.data?.[0];
      if (!vod?.user_id) return null;
      return {
        userId: String(vod.user_id),
        userLogin: (vod.user_login ?? '').toLowerCase(),
        streamId: vod.stream_id,
      };
    } catch {
      return null;
    }
  }

  private extractYoutubeChannelIdFromWatchHtml(html: string): string | null {
    const m = html.match(/"channelId":"(UC[a-zA-Z0-9_-]{20,})"/);
    return m ? m[1] : null;
  }

  async fetchYoutubeVideoOwnerChannelId(
    videoId: string,
  ): Promise<string | null> {
    const apiKey = (
      this.configService.get('YOUTUBE_API_KEY') as string | undefined
    )?.trim();
    if (apiKey) {
      try {
        const res = await axios.get<{
          items?: Array<{ snippet?: { channelId?: string } }>;
        }>('https://www.googleapis.com/youtube/v3/videos', {
          params: { part: 'snippet', id: videoId, key: apiKey },
          timeout: 8000,
        });
        const cid = res.data?.items?.[0]?.snippet?.channelId;
        return cid ?? null;
      } catch {
        /* fall through to keyless */
      }
    }
    const html = await this.youtubeFetchPublicText(
      `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
      10000,
    );
    if (!html) return null;
    return this.extractYoutubeChannelIdFromWatchHtml(html);
  }

  private async validateBroadcasterIdentity(stream: {
    playerId: string;
    platform: StreamPlatform;
    streamUrl: string;
    matchRoom: {
      player1StreamSubject: string | null;
      player2StreamSubject: string | null;
      player1StreamPlatform: StreamPlatform | null;
      player2StreamPlatform: StreamPlatform | null;
      match: { player1Id: string; player2Id: string };
    };
  }): Promise<string | undefined> {
    const { playerId, platform, streamUrl, matchRoom } = stream;
    const { player1Id, player2Id } = matchRoom.match;

    if (platform === StreamPlatform.OTHER) {
      return undefined;
    }

    const twitchOAuth = await this.prisma.oAuthAccount.findUnique({
      where: {
        userId_provider: { userId: playerId, provider: OAuthProvider.TWITCH },
      },
    });
    const youtubeOAuth = await this.prisma.oAuthAccount.findUnique({
      where: {
        userId_provider: { userId: playerId, provider: OAuthProvider.YOUTUBE },
      },
    });

    if (platform === StreamPlatform.TWITCH) {
      if (!twitchOAuth) {
        return 'Link your Twitch account before submitting a Twitch stream URL';
      }
      const parsed = this.parseTwitchUrl(streamUrl);
      if (!parsed) {
        return 'Could not parse Twitch URL';
      }
      if ('vodId' in parsed) {
        const b = await this.fetchTwitchVodBroadcaster(parsed.vodId);
        if (!b) {
          return 'Could not verify Twitch VOD owner';
        }
        const idMatch = twitchOAuth.providerId === b.userId;
        const loginMatch =
          twitchOAuth.username?.toLowerCase() === b.userLogin ||
          b.userLogin === twitchOAuth.username?.replace(/^#/, '').toLowerCase();
        if (!idMatch && !loginMatch) {
          return 'Twitch VOD is not from your linked Twitch account';
        }
      } else {
        const login = parsed.login.toLowerCase();
        const expected = twitchOAuth.username?.replace(/^#/, '').toLowerCase();
        if (login !== expected) {
          return 'Twitch channel does not match your linked Twitch username';
        }
      }
    }

    if (platform === StreamPlatform.YOUTUBE) {
      if (!youtubeOAuth?.providerId) {
        return 'Link your YouTube channel before submitting a YouTube URL';
      }
      const vid = this.youtubeVideoIdFromUrl(streamUrl);
      if (!vid) {
        return 'Could not parse YouTube video URL';
      }
      const ownerCid = await this.fetchYoutubeVideoOwnerChannelId(vid);
      if (!ownerCid) {
        return 'Could not verify YouTube video owner';
      }
      if (ownerCid !== youtubeOAuth.providerId.trim()) {
        return 'YouTube video is not from your linked channel';
      }
    }

    const requireSubject =
      this.configService.get('STREAM_MATCH_ROOM_SUBJECT') === true;
    if (requireSubject) {
      const isP1 = player1Id === playerId;
      const subject = isP1
        ? matchRoom.player1StreamSubject
        : matchRoom.player2StreamSubject;
      const subPlat = isP1
        ? matchRoom.player1StreamPlatform
        : matchRoom.player2StreamPlatform;
      if (subject && subPlat === platform) {
        if (platform === StreamPlatform.TWITCH) {
          const parsed = this.parseTwitchUrl(streamUrl);
          const urlLogin =
            parsed && 'login' in parsed
              ? parsed.login.toLowerCase()
              : null;
          const vodLogin =
            parsed && 'vodId' in parsed
              ? (await this.fetchTwitchVodBroadcaster(parsed.vodId))
                  ?.userLogin ?? null
              : null;
          const effective = urlLogin ?? vodLogin;
          if (
            effective &&
            effective !== subject.replace(/^#/, '').toLowerCase()
          ) {
            return 'Stream URL does not match the channel you activated for this match';
          }
        }
        if (platform === StreamPlatform.YOUTUBE) {
          const vid = this.youtubeVideoIdFromUrl(streamUrl);
          if (vid) {
            const cid = await this.fetchYoutubeVideoOwnerChannelId(vid);
            if (cid && cid !== subject.trim()) {
              return 'Stream URL does not match the YouTube channel you activated for this match';
            }
          }
        }
      }
    }

    return undefined;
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
    if (result.isValid) {
      await this.supersedeOlderMatchStreamsForPlayer(
        matchRoomId,
        playerId,
        stream.id,
      );
    }
    return { streamId: stream.id, ...result };
  }

  /**
   * Marks older Twitch/YouTube rows for this player+room invalid so replay proof,
   * VOD analysis, and UI use a single canonical stream URL.
   */
  private async supersedeOlderMatchStreamsForPlayer(
    matchRoomId: string,
    playerId: string,
    keepStreamId: string,
  ): Promise<void> {
    const res = await this.prisma.matchStream.updateMany({
      where: {
        matchRoomId,
        playerId,
        platform: { in: [StreamPlatform.TWITCH, StreamPlatform.YOUTUBE] },
        id: { not: keepStreamId },
      },
      data: {
        validationStatus: ProofValidationStatus.INVALID,
        validationError: 'Superseded by a newer stream submission for this match.',
        contentAnalysisStatus: ContentAnalysisStatus.SKIPPED,
        contentAnalysisError: 'Superseded by newer stream URL',
        contentAnalysisAt: new Date(),
      },
    });
    if (res.count > 0) {
      this.logger.log(
        `Superseded ${res.count} prior stream row(s) for player ${playerId} in room ${matchRoomId}`,
      );
    }
  }

  private detectPlatform(url: string): StreamPlatform {
    if (url.includes('twitch.tv')) return StreamPlatform.TWITCH;
    if (url.includes('youtube.com') || url.includes('youtu.be'))
      return StreamPlatform.YOUTUBE;
    return StreamPlatform.OTHER;
  }
}

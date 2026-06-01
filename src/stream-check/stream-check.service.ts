import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import { OAuthProvider } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { StreamValidationService } from '../match-proof/stream-validation.service';

/**
 * Result shape returned by `GET /users/me/stream-check`. The frontend uses
 * this to render the pre-match streaming readiness checklist on the profile
 * page so players can verify their setup *before* it costs them a match.
 */
export interface StreamCheckResult {
  twitch: {
    linked: boolean;
    /** Lowercase login (i.e. the channel handle). */
    login: string | null;
    displayName: string | null;
    /** True when Twitch Helix `/streams` shows the channel currently live. */
    currentlyLive: boolean;
    /**
     * Whether we could find any archived broadcast (VOD) for the channel.
     * Twitch does **not** expose a "Store past broadcasts" flag, so this is
     * the closest proxy we can produce: if no VODs exist for a channel that's
     * been live before, the setting is almost certainly off.
     *
     * `null` when we have not detected any past broadcast at all (e.g. brand
     * new channel) — the UI should treat that as "unknown" rather than "off".
     */
    hasArchivedVods: boolean | null;
    /** ISO timestamp of the most recent VOD found, if any. */
    latestVodAt: string | null;
    /**
     * If our check failed (Helix unreachable / app token not configured) the
     * UI shows a soft warning instead of a hard "off" indicator. The string
     * is operator-facing, not localized — surface it in a tooltip / dev-tool.
     */
    error: string | null;
  };
  youtube: {
    linked: boolean;
    channelId: string | null;
    displayName: string | null;
    /**
     * Live check for YouTube is not implemented in v1 — the `search.list`
     * endpoint costs 100 quota units per call, which would burn the daily
     * budget if every player presses the button. Frontend keeps the field
     * present for future expansion.
     */
    currentlyLive: null;
  };
  /** Server-side timestamp so the UI can show "last checked X seconds ago". */
  checkedAt: string;
}

@Injectable()
export class StreamCheckService {
  private readonly logger = new Logger(StreamCheckService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly streamValidation: StreamValidationService,
  ) {}

  async checkForUser(userId: string): Promise<StreamCheckResult> {
    const accounts = await this.prisma.oAuthAccount.findMany({
      where: {
        userId,
        provider: { in: [OAuthProvider.TWITCH, OAuthProvider.YOUTUBE] },
      },
      select: {
        provider: true,
        username: true,
        displayName: true,
        providerId: true,
      },
    });

    const twitch = accounts.find((a) => a.provider === OAuthProvider.TWITCH);
    const youtube = accounts.find((a) => a.provider === OAuthProvider.YOUTUBE);

    const twitchResult = await this.checkTwitch(twitch);
    const youtubeResult: StreamCheckResult['youtube'] = {
      linked: !!youtube,
      channelId: youtube?.providerId ?? null,
      displayName: youtube?.displayName ?? youtube?.username ?? null,
      currentlyLive: null,
    };

    return {
      twitch: twitchResult,
      youtube: youtubeResult,
      checkedAt: new Date().toISOString(),
    };
  }

  private async checkTwitch(
    account:
      | { username: string | null; displayName: string | null; providerId: string }
      | undefined,
  ): Promise<StreamCheckResult['twitch']> {
    if (!account) {
      return {
        linked: false,
        login: null,
        displayName: null,
        currentlyLive: false,
        hasArchivedVods: null,
        latestVodAt: null,
        error: null,
      };
    }

    const login = account.username?.toLowerCase() ?? null;
    const displayName = account.displayName ?? account.username ?? null;

    const auth = await this.streamValidation.getTwitchHelixAuth();
    if (!auth) {
      return {
        linked: true,
        login,
        displayName,
        currentlyLive: false,
        hasArchivedVods: null,
        latestVodAt: null,
        error:
          'Twitch Helix credentials are not configured on the server — set TWITCH_CLIENT_ID + (TWITCH_CLIENT_SECRET or TWITCH_ACCESS_TOKEN) to enable live checks.',
      };
    }

    if (!login) {
      return {
        linked: true,
        login: null,
        displayName,
        currentlyLive: false,
        hasArchivedVods: null,
        latestVodAt: null,
        error: 'Linked Twitch account is missing a login handle.',
      };
    }

    try {
      const [streamsRes, videosRes] = await Promise.all([
        axios.get<{ data: Array<{ id: string; started_at: string }> }>(
          'https://api.twitch.tv/helix/streams',
          {
            params: { user_login: login },
            headers: {
              'Client-ID': auth.clientId,
              Authorization: `Bearer ${auth.accessToken}`,
            },
            timeout: 5_000,
          },
        ),
        axios.get<{
          data: Array<{ id: string; created_at: string; type: string }>;
        }>('https://api.twitch.tv/helix/videos', {
          params: { user_id: account.providerId, type: 'archive', first: 5 },
          headers: {
            'Client-ID': auth.clientId,
            Authorization: `Bearer ${auth.accessToken}`,
          },
          timeout: 5_000,
        }),
      ]);

      const currentlyLive = (streamsRes.data?.data?.length ?? 0) > 0;
      const vods = videosRes.data?.data ?? [];
      // Some channels have *processing* VODs that aren't yet "archive" type.
      // For the stream-readiness check we treat any archive entry as proof
      // that VOD storage has produced at least one publishable recording.
      const archiveVods = vods.filter((v) => v.type === 'archive');
      const hasArchivedVods = archiveVods.length > 0
        ? true
        : vods.length > 0
          ? false
          : null;
      const latestVodAt =
        archiveVods[0]?.created_at ?? vods[0]?.created_at ?? null;

      return {
        linked: true,
        login,
        displayName,
        currentlyLive,
        hasArchivedVods,
        latestVodAt,
        error: null,
      };
    } catch (err) {
      this.logger.warn(
        `Twitch stream check failed for login=${login}: ${(err as Error).message}`,
      );
      return {
        linked: true,
        login,
        displayName,
        currentlyLive: false,
        hasArchivedVods: null,
        latestVodAt: null,
        error: 'Twitch Helix request failed — try again in a moment.',
      };
    }
  }
}

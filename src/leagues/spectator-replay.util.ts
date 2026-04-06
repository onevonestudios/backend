import { MatchStatus } from '@prisma/client';

export type PublicSpectatorLiveStreamPayload = {
  type: 'twitch' | 'youtube';
  twitchChannel: string | null;
  youtubeVideoId: string | null;
  /** Twitch VOD numeric id for player embed; null when using live channel. */
  twitchVideoId: string | null;
};

/**
 * Season scores list: no external API calls.
 * MatchStream rows are often missing when players only use the stream gate (no pasted URL);
 * featured ids may be cleared after the broadcast. Any ended match with stream activation
 * still gets the icon; the watch page resolves VOD/channel fallbacks.
 */
export function publicReplayWatchEligibleHeuristic(
  status: MatchStatus,
  room: {
    matchEndedAt: Date | null;
    player1StreamActivatedAt: Date | null;
    player2StreamActivatedAt: Date | null;
  } | null,
): boolean {
  if (!room?.matchEndedAt) return false;
  if (
    status !== MatchStatus.COMPLETED &&
    status !== MatchStatus.PENDING_PROOF
  ) {
    return false;
  }
  return (
    !!room.player1StreamActivatedAt || !!room.player2StreamActivatedAt
  );
}

/**
 * Parse URLs from resolveReplayWatchUrl (YouTube watch or Twitch VOD).
 */
export function parseReplayWatchUrlToEmbed(
  url: string | null,
): PublicSpectatorLiveStreamPayload | null {
  if (!url?.trim()) return null;
  const u = url.trim();
  const yt =
    u.match(/[?&]v=([a-zA-Z0-9_-]{11})/) ||
    u.match(/youtu\.be\/([a-zA-Z0-9_-]{11})/);
  if (yt) {
    return {
      type: 'youtube',
      twitchChannel: null,
      youtubeVideoId: yt[1],
      twitchVideoId: null,
    };
  }
  const tw = u.match(/twitch\.tv\/videos\/(\d+)/i);
  if (tw) {
    return {
      type: 'twitch',
      twitchChannel: null,
      youtubeVideoId: null,
      twitchVideoId: tw[1],
    };
  }
  return null;
}

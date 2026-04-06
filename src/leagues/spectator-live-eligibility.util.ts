import { MatchStatus, StreamPlatform } from '@prisma/client';

/** Max age of stream gate probe for public scores / spectator embed (avoids stale iframes). */
export const SCORES_LIVE_STREAM_PROBE_MAX_AGE_MS = 5 * 60 * 1000;

export type PublicLiveStreamRoomSnapshot = {
  player1StreamPlatform: StreamPlatform | null;
  player1StreamSubject: string | null;
  player1StreamActivatedAt: Date | null;
  player2StreamPlatform: StreamPlatform | null;
  player2StreamSubject: string | null;
  player2StreamActivatedAt: Date | null;
  streamFeaturedTwitchLogin: string | null;
  streamFeaturedYoutubeVideoId: string | null;
  streamLastProbeAt: Date | null;
};

/**
 * Spectator embed + chat/poll window: match in a live phase, streams activated,
 * gate probe fresh, and a featured Twitch/YouTube destination is set.
 */
export function buildPublicLiveStreamForScores(
  matchStatus: MatchStatus,
  room: PublicLiveStreamRoomSnapshot | null,
): {
  type: 'twitch' | 'youtube';
  twitchChannel: string | null;
  youtubeVideoId: string | null;
} | null {
  const isLiveForScores =
    matchStatus === MatchStatus.IN_PROGRESS || matchStatus === MatchStatus.ROOM_ACTIVE;
  if (!isLiveForScores || !room) {
    return null;
  }

  const p1Act =
    !!room.player1StreamPlatform &&
    !!room.player1StreamSubject &&
    !!room.player1StreamActivatedAt;
  const p2Act =
    !!room.player2StreamPlatform &&
    !!room.player2StreamSubject &&
    !!room.player2StreamActivatedAt;
  if (!p1Act && !p2Act) {
    return null;
  }

  if (
    !room.streamLastProbeAt ||
    Date.now() - room.streamLastProbeAt.getTime() > SCORES_LIVE_STREAM_PROBE_MAX_AGE_MS
  ) {
    return null;
  }

  const twitch = room.streamFeaturedTwitchLogin;
  const youtubeId = room.streamFeaturedYoutubeVideoId;
  if (!twitch && !youtubeId) {
    return null;
  }

  if (twitch) {
    return {
      type: 'twitch',
      twitchChannel: twitch,
      youtubeVideoId: null,
    };
  }
  return {
    type: 'youtube',
    twitchChannel: null,
    youtubeVideoId: youtubeId,
  };
}

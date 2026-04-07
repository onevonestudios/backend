import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { MatchRoomStreamGateService } from './match-room-stream-gate.service';
import { MatchRoomStatus, MatchStatus, StreamPlatform } from '@prisma/client';

function slugifySegment(value: string | null | undefined): string {
  if (!value) return '';
  return value
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-]/g, '');
}

export type PublicLiveStreamItem = {
  matchId: string;
  matchStatus: string;
  roomStatus: string;
  roomStreamPhase: string;
  scheduledDate: string;
  league: { id: string; name: string; slug: string };
  seasonName: string | null;
  player1: { id: string; displayName: string };
  player2: { id: string; displayName: string };
  player1Live: boolean;
  player2Live: boolean;
  featuredEmbed: {
    type: 'twitch' | 'youtube' | null;
    twitchChannel: string | null;
    youtubeVideoId: string | null;
    youtubeChannelId: string | null;
  };
};

export type PublicVodItem = {
  id: string;
  streamUrl: string;
  platform: string;
  streamStartedAt: string | null;
  streamEndedAt: string | null;
  broadcasterDisplayName: string | null;
  matchId: string;
  league: { id: string; name: string; slug: string };
  seasonName: string | null;
  player1: { displayName: string };
  player2: { displayName: string };
};

@Injectable()
export class PublicStreamsService {
  private readonly logger = new Logger(PublicStreamsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly streamGate: MatchRoomStreamGateService,
  ) {}

  private leagueSlug(leagueName: string, seasonName: string | null): string {
    const parts = [slugifySegment(seasonName), slugifySegment(leagueName)].filter(
      Boolean,
    );
    return parts.join('-') || 'league';
  }

  /**
   * Probes candidate match rooms and returns those with at least one live stream
   * (Twitch or YouTube) right now. Bounded to limit external API calls.
   */
  async listLiveMatchStreams(maxCandidates = 24): Promise<PublicLiveStreamItem[]> {
    const candidates = await this.prisma.matchRoom.findMany({
      where: {
        status: { in: [MatchRoomStatus.WAITING, MatchRoomStatus.ACTIVE] },
        match: {
          status: {
            in: [
              MatchStatus.SCHEDULED,
              MatchStatus.ROOM_ACTIVE,
              MatchStatus.IN_PROGRESS,
            ],
          },
        },
        OR: [
          { player1StreamActivatedAt: { not: null } },
          { player2StreamActivatedAt: { not: null } },
        ],
      },
      take: maxCandidates,
      orderBy: { updatedAt: 'desc' },
      include: {
        match: {
          select: {
            id: true,
            scheduledDate: true,
            status: true,
            league: { select: { id: true, name: true } },
            season: { select: { name: true } },
            player1: {
              select: { id: true, profile: { select: { displayName: true } } },
            },
            player2: {
              select: { id: true, profile: { select: { displayName: true } } },
            },
          },
        },
      },
    });

    const out: PublicLiveStreamItem[] = [];
    const chunkSize = 6;

    for (let i = 0; i < candidates.length; i += chunkSize) {
      const chunk = candidates.slice(i, i + chunkSize);
      const rows = await Promise.all(
        chunk.map(async (room) => {
          try {
            const snap = await this.streamGate.probeByRoomCode(room.roomCode);
            return { room, snap };
          } catch (e) {
            this.logger.warn(
              `Live stream probe failed for room ${room.roomCode}: ${(e as Error).message}`,
            );
            return null;
          }
        }),
      );

      for (const row of rows) {
        if (!row) continue;
        const { room, snap } = row;
        const m = room.match;

        if (!snap.atLeastOneLive) {
          const inPlay =
            m.status === MatchStatus.ROOM_ACTIVE ||
            m.status === MatchStatus.IN_PROGRESS;
          const twitchFromActivation = (() => {
            if (!inPlay) return null;
            if (
              room.player1StreamPlatform === StreamPlatform.TWITCH &&
              room.player1StreamSubject &&
              room.player1StreamActivatedAt
            ) {
              return room.player1StreamSubject.replace(/^#/, '').toLowerCase();
            }
            if (
              room.player2StreamPlatform === StreamPlatform.TWITCH &&
              room.player2StreamSubject &&
              room.player2StreamActivatedAt
            ) {
              return room.player2StreamSubject.replace(/^#/, '').toLowerCase();
            }
            return null;
          })();
          const ytChannelFromActivation = (() => {
            if (!inPlay) return null;
            if (
              room.player1StreamPlatform === StreamPlatform.YOUTUBE &&
              room.player1StreamSubject &&
              room.player1StreamActivatedAt
            ) {
              return room.player1StreamSubject.trim();
            }
            if (
              room.player2StreamPlatform === StreamPlatform.YOUTUBE &&
              room.player2StreamSubject &&
              room.player2StreamActivatedAt
            ) {
              return room.player2StreamSubject.trim();
            }
            return null;
          })();

          if (!twitchFromActivation && !ytChannelFromActivation) continue;

          if (twitchFromActivation) {
          const leagueName = m.league.name;
          const seasonName = m.season?.name ?? null;
          out.push({
            matchId: m.id,
            matchStatus: m.status,
            roomStatus: room.status,
            roomStreamPhase: snap.roomStreamPhase,
            scheduledDate: m.scheduledDate.toISOString(),
            league: {
              id: m.league.id,
              name: leagueName,
              slug: this.leagueSlug(leagueName, seasonName),
            },
            seasonName,
            player1: {
              id: m.player1.id,
              displayName:
                m.player1.profile?.displayName ?? `Player ${m.player1.id.slice(0, 6)}`,
            },
            player2: {
              id: m.player2.id,
              displayName:
                m.player2.profile?.displayName ?? `Player ${m.player2.id.slice(0, 6)}`,
            },
            player1Live: snap.player1.isLive,
            player2Live: snap.player2.isLive,
            featuredEmbed: {
              type: 'twitch',
              twitchChannel: twitchFromActivation,
              youtubeVideoId: null,
              youtubeChannelId: null,
            },
          });
          continue;
          }

          const leagueNameYt = m.league.name;
          const seasonNameYt = m.season?.name ?? null;
          out.push({
            matchId: m.id,
            matchStatus: m.status,
            roomStatus: room.status,
            roomStreamPhase: snap.roomStreamPhase,
            scheduledDate: m.scheduledDate.toISOString(),
            league: {
              id: m.league.id,
              name: leagueNameYt,
              slug: this.leagueSlug(leagueNameYt, seasonNameYt),
            },
            seasonName: seasonNameYt,
            player1: {
              id: m.player1.id,
              displayName:
                m.player1.profile?.displayName ?? `Player ${m.player1.id.slice(0, 6)}`,
            },
            player2: {
              id: m.player2.id,
              displayName:
                m.player2.profile?.displayName ?? `Player ${m.player2.id.slice(0, 6)}`,
            },
            player1Live: snap.player1.isLive,
            player2Live: snap.player2.isLive,
            featuredEmbed: {
              type: 'youtube',
              twitchChannel: null,
              youtubeVideoId: null,
              youtubeChannelId: ytChannelFromActivation,
            },
          });
          continue;
        }

        if (
          !snap.featuredEmbed.twitchChannel &&
          !snap.featuredEmbed.youtubeVideoId &&
          !snap.featuredEmbed.youtubeChannelId
        ) {
          continue;
        }
        const leagueName = m.league.name;
        const seasonName = m.season?.name ?? null;

        out.push({
          matchId: m.id,
          matchStatus: m.status,
          roomStatus: room.status,
          roomStreamPhase: snap.roomStreamPhase,
          scheduledDate: m.scheduledDate.toISOString(),
          league: {
            id: m.league.id,
            name: leagueName,
            slug: this.leagueSlug(leagueName, seasonName),
          },
          seasonName,
          player1: {
            id: m.player1.id,
            displayName:
              m.player1.profile?.displayName ?? `Player ${m.player1.id.slice(0, 6)}`,
          },
          player2: {
            id: m.player2.id,
            displayName:
              m.player2.profile?.displayName ?? `Player ${m.player2.id.slice(0, 6)}`,
          },
          player1Live: snap.player1.isLive,
          player2Live: snap.player2.isLive,
          featuredEmbed: {
            type: snap.featuredEmbed.type,
            twitchChannel: snap.featuredEmbed.twitchChannel,
            youtubeVideoId: snap.featuredEmbed.youtubeVideoId,
            youtubeChannelId: snap.featuredEmbed.youtubeChannelId,
          },
        });
      }
    }

    return out;
  }

  /**
   * Archived / recorded streams tied to match rooms (anti-cheat stream records).
   */
  async listVodStreams(limit = 40): Promise<PublicVodItem[]> {
    const take = Math.min(Math.max(limit, 1), 100);
    const rows = await this.prisma.matchStream.findMany({
      where: {
        platform: { in: ['TWITCH', 'YOUTUBE'] },
        OR: [{ vodAvailable: true }, { streamEndedAt: { not: null } }],
      },
      take,
      orderBy: [{ streamEndedAt: 'desc' }, { createdAt: 'desc' }],
      include: {
        player: {
          select: { profile: { select: { displayName: true } } },
        },
        matchRoom: {
          include: {
            match: {
              select: {
                id: true,
                player1Id: true,
                player2Id: true,
                league: { select: { id: true, name: true } },
                season: { select: { name: true } },
                player1: {
                  select: { profile: { select: { displayName: true } } },
                },
                player2: {
                  select: { profile: { select: { displayName: true } } },
                },
              },
            },
          },
        },
      },
    });

    return rows.map((r) => {
      const match = r.matchRoom.match;
      const leagueName = match.league.name;
      const seasonName = match.season?.name ?? null;
      return {
        id: r.id,
        streamUrl: r.streamUrl,
        platform: r.platform,
        streamStartedAt: r.streamStartedAt?.toISOString() ?? null,
        streamEndedAt: r.streamEndedAt?.toISOString() ?? null,
        broadcasterDisplayName: r.player.profile?.displayName ?? null,
        matchId: match.id,
        league: {
          id: match.league.id,
          name: leagueName,
          slug: this.leagueSlug(leagueName, seasonName),
        },
        seasonName,
        player1: {
          displayName:
            match.player1.profile?.displayName ??
            `Player ${match.player1Id.slice(0, 6)}`,
        },
        player2: {
          displayName:
            match.player2.profile?.displayName ??
            `Player ${match.player2Id.slice(0, 6)}`,
        },
      };
    });
  }
}

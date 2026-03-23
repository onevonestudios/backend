import { Injectable } from '@nestjs/common';
import { AnnouncementScope, MatchStatus } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { FollowsService } from '../follows/follows.service';

type FeedItem =
  | {
      id: string;
      type: 'PLAYER_MATCH';
      title: string;
      body: string;
      linkUrl: string;
      createdAt: Date;
      metadata: Record<string, unknown>;
    }
  | {
      id: string;
      type: 'LEAGUE_UPDATE';
      title: string;
      body: string;
      linkUrl: string;
      createdAt: Date;
      metadata: Record<string, unknown>;
    };

@Injectable()
export class FeedService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly followsService: FollowsService,
  ) {}

  async getFeed(userId: string, limit = 25) {
    const [followedPlayerIds, followedLeagueIds] = await Promise.all([
      this.followsService.getFollowedPlayerIds(userId),
      this.followsService.getFollowedLeagueIds(userId),
    ]);

    const safeLimit = Math.min(Math.max(limit, 1), 50);

    const [matches, announcements] = await Promise.all([
      followedPlayerIds.length
        ? this.prisma.match.findMany({
            where: {
              status: {
                in: [
                  MatchStatus.SCHEDULED,
                  MatchStatus.IN_PROGRESS,
                  MatchStatus.COMPLETED,
                ],
              },
              OR: [
                { player1Id: { in: followedPlayerIds } },
                { player2Id: { in: followedPlayerIds } },
              ],
            },
            include: {
              league: {
                select: {
                  id: true,
                  name: true,
                },
              },
              player1: {
                include: {
                  profile: true,
                },
              },
              player2: {
                include: {
                  profile: true,
                },
              },
              result: true,
            },
            orderBy: {
              scheduledDate: 'desc',
            },
            take: safeLimit * 3,
          })
        : Promise.resolve([]),
      followedLeagueIds.length
        ? this.prisma.announcement.findMany({
            where: {
              scope: AnnouncementScope.LEAGUE,
              leagueId: {
                in: followedLeagueIds,
              },
            },
            include: {
              league: {
                select: {
                  id: true,
                  name: true,
                },
              },
            },
            orderBy: {
              createdAt: 'desc',
            },
            take: safeLimit,
          })
        : Promise.resolve([]),
    ]);

    const matchItems: FeedItem[] = matches.map((match) => {
      const followedPlayers = [match.player1, match.player2].filter((player) =>
        followedPlayerIds.includes(player.id),
      );
      const primaryPlayer = followedPlayers[0] ?? match.player1;
      const opponent = primaryPlayer.id === match.player1Id ? match.player2 : match.player1;
      const primaryName =
        primaryPlayer.profile?.displayName || primaryPlayer.email || 'Unknown';
      const opponentName =
        opponent.profile?.displayName || opponent.email || 'Unknown';

      let body = `${primaryName} has an upcoming match against ${opponentName}.`;
      if (match.status === MatchStatus.IN_PROGRESS) {
        body = `${primaryName} is live against ${opponentName}.`;
      } else if (match.result) {
        const primaryScore =
          primaryPlayer.id === match.player1Id
            ? match.result.player1Score
            : match.result.player2Score;
        const opponentScore =
          primaryPlayer.id === match.player1Id
            ? match.result.player2Score
            : match.result.player1Score;
        const outcome =
          primaryScore > opponentScore
            ? 'won'
            : primaryScore < opponentScore
            ? 'lost'
            : 'drew';
        body = `${primaryName} ${outcome} ${primaryScore}-${opponentScore} against ${opponentName}.`;
      }

      return {
        id: `match-${match.id}`,
        type: 'PLAYER_MATCH' as const,
        title: match.league.name,
        body,
        linkUrl: `/league/${match.league.id}`,
        createdAt: match.scheduledDate,
        metadata: {
          matchId: match.id,
          leagueId: match.league.id,
          leagueName: match.league.name,
          player1Id: match.player1Id,
          player2Id: match.player2Id,
          status: match.status,
        },
      };
    });

    const announcementItems: FeedItem[] = announcements.map((announcement) => ({
      id: `announcement-${announcement.id}`,
      type: 'LEAGUE_UPDATE' as const,
      title: announcement.title,
      body: announcement.body,
      linkUrl: announcement.leagueId ? `/league/${announcement.leagueId}` : '/leagues',
      createdAt: announcement.createdAt,
      metadata: {
        announcementId: announcement.id,
        leagueId: announcement.leagueId,
        leagueName: announcement.league?.name ?? null,
      },
    }));

    return [...matchItems, ...announcementItems]
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, safeLimit);
  }
}

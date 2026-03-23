import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { NotificationType } from '@prisma/client';
import { ConfigService } from '../../config/config.service';
import { PrismaService } from '../../database/prisma.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { FollowsService } from '../../follows/follows.service';
import {
  MatchDisputeResolvedEvent,
  MatchResultConfirmedEvent,
} from '../events';

@Injectable()
export class FollowNotificationListener {
  private readonly logger = new Logger(FollowNotificationListener.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
    private readonly followsService: FollowsService,
    private readonly configService: ConfigService,
  ) {}

  @OnEvent('match.result.confirmed')
  async handleMatchResultConfirmed(event: MatchResultConfirmedEvent) {
    await this.notifyFollowersForMatch(event.matchId);
  }

  @OnEvent('match.dispute.resolved')
  async handleMatchDisputeResolved(event: MatchDisputeResolvedEvent) {
    await this.notifyFollowersForMatch(event.matchId);
  }

  private async notifyFollowersForMatch(matchId: string) {
    try {
      const match = await this.prisma.match.findUnique({
        where: { id: matchId },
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
      });

      if (!match || !match.result) {
        return;
      }

      const frontendUrl = this.configService.app?.frontendUrl ?? '';
      const linkUrl = `${frontendUrl}/league/${match.leagueId}`;

      await Promise.all([
        this.notifyFollowersForPlayer({
          playerId: match.player1Id,
          playerName: match.player1.profile?.displayName || match.player1.email || 'Unknown',
          opponentName: match.player2.profile?.displayName || match.player2.email || 'Unknown',
          goalsFor: match.result.player1Score,
          goalsAgainst: match.result.player2Score,
          leagueName: match.league.name,
          linkUrl,
        }),
        this.notifyFollowersForPlayer({
          playerId: match.player2Id,
          playerName: match.player2.profile?.displayName || match.player2.email || 'Unknown',
          opponentName: match.player1.profile?.displayName || match.player1.email || 'Unknown',
          goalsFor: match.result.player2Score,
          goalsAgainst: match.result.player1Score,
          leagueName: match.league.name,
          linkUrl,
        }),
      ]);
    } catch (err: unknown) {
      this.logger.error(
        `Failed to create follow notifications: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private async notifyFollowersForPlayer(args: {
    playerId: string;
    playerName: string;
    opponentName: string;
    goalsFor: number;
    goalsAgainst: number;
    leagueName: string;
    linkUrl: string;
  }) {
    const followerIds = (await this.followsService.getFollowerIdsForPlayer(args.playerId)).filter(
      (userId) => userId !== args.playerId,
    );

    if (followerIds.length === 0) {
      return;
    }

    const outcome =
      args.goalsFor > args.goalsAgainst
        ? 'won'
        : args.goalsFor < args.goalsAgainst
        ? 'lost'
        : 'drew';

    await Promise.all(
      followerIds.map(async (userId) => {
        await this.notificationsService.create({
          userId,
          type: NotificationType.FOLLOWED_PLAYER_MATCH,
          title: `${args.playerName} played a match`,
          body: `${args.playerName} played ${args.opponentName} in ${args.leagueName}.`,
          linkUrl: args.linkUrl,
          metadata: {
            playerId: args.playerId,
            opponentName: args.opponentName,
            leagueName: args.leagueName,
          },
        });

        await this.notificationsService.create({
          userId,
          type: NotificationType.FOLLOWED_PLAYER_RESULT,
          title: `${args.playerName} ${outcome}`,
          body: `${args.playerName} ${outcome} ${args.goalsFor}-${args.goalsAgainst} against ${args.opponentName}.`,
          linkUrl: args.linkUrl,
          metadata: {
            playerId: args.playerId,
            goalsFor: args.goalsFor,
            goalsAgainst: args.goalsAgainst,
            leagueName: args.leagueName,
          },
        });
      }),
    );
  }
}

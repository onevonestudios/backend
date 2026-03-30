import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { ConfigService } from '../../config/config.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { MatchGateway } from '../../gateway/match.gateway';
import { PrismaService } from '../../database/prisma.service';
import {
  MatchResultSubmittedEvent,
  MatchResultConfirmedEvent,
  MatchDisputeResolvedEvent,
  PromotionRelegationProcessedEvent,
  MatchRoomCreatedEvent,
  MatchReviewDecisionEvent,
} from '../events';
import { NotificationType, ReviewDecision } from '@prisma/client';
import { formatEligibilityLabel } from '../../promotion-relegation/season-eligibility-messages';

@Injectable()
export class NotificationListener {
  private readonly logger = new Logger(NotificationListener.name);

  constructor(
    private readonly notificationsService: NotificationsService,
    private readonly configService: ConfigService,
    private readonly matchGateway: MatchGateway,
    private readonly prisma: PrismaService,
  ) {}

  @OnEvent('match.result.submitted')
  async handleMatchResultSubmitted(event: MatchResultSubmittedEvent) {
    try {
      const { matchId, player1Id, player2Id, player1Score, player2Score } = event;
      const opponentId = event.submittedBy === player1Id ? player2Id : player1Id;
      const score = `${player1Score}-${player2Score}`;
      const frontendUrl = this.configService.app?.frontendUrl ?? '';
      const linkUrl = `${frontendUrl}/league/${event.leagueId}`;

      await this.notificationsService.create({
        userId: opponentId,
        type: NotificationType.MATCH_RESULT_SUBMITTED,
        title: 'Match result submitted',
        body: `Your opponent reported the score ${score}. Please confirm or dispute.`,
        linkUrl,
        metadata: { matchId, score },
      });
    } catch (err: unknown) {
      this.logger.error(
        `Failed to create notification for match.result.submitted: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  @OnEvent('match.result.confirmed')
  async handleMatchResultConfirmed(event: MatchResultConfirmedEvent) {
    try {
      const { matchId, player1Id, player2Id, confirmedBy } = event;
      const recipientId = confirmedBy === player1Id ? player2Id : player1Id;
      const frontendUrl = this.configService.app?.frontendUrl ?? '';
      const linkUrl = `${frontendUrl}/league/${event.leagueId}`;
      const title = event.autoConfirmedByOcr
        ? 'Match result auto-confirmed'
        : 'Match result confirmed';
      const body = event.autoConfirmedByOcr
        ? 'The uploaded screenshot matched the reported score, so the result was auto-confirmed and standings have been updated.'
        : 'Your opponent confirmed the match result. Standings have been updated.';

      await this.notificationsService.create({
        userId: recipientId,
        type: NotificationType.MATCH_RESULT_CONFIRMED,
        title,
        body,
        linkUrl,
        metadata: { matchId, autoConfirmedByOcr: event.autoConfirmedByOcr },
      });

      this.matchGateway.broadcastToScoresFeed('scores:result-confirmed', {
        matchId,
        player1Score: event.player1Score,
        player2Score: event.player2Score,
        status: 'CONFIRMED',
      });
    } catch (err: unknown) {
      this.logger.error(
        `Failed to create notification for match.result.confirmed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  @OnEvent('match.dispute.resolved')
  async handleMatchDisputeResolved(event: MatchDisputeResolvedEvent) {
    try {
      const frontendUrl = this.configService.app?.frontendUrl ?? '';
      const linkUrl = `${frontendUrl}/league/${event.leagueId}`;

      await this.notificationsService.create({
        userId: event.filedBy,
        type: NotificationType.DISPUTE_RESOLVED,
        title: event.status === 'RESOLVED' ? 'Dispute resolved by admin' : 'Dispute dismissed by admin',
        body:
          event.status === 'RESOLVED'
            ? `An admin finalized the match as ${event.player1Score}-${event.player2Score}. This result is now final.`
            : `An admin dismissed your dispute and the score ${event.player1Score}-${event.player2Score} remains final.`,
        linkUrl,
        metadata: {
          disputeId: event.disputeId,
          matchId: event.matchId,
          finalResultStatus: event.finalResultStatus,
          player1Score: event.player1Score,
          player2Score: event.player2Score,
        },
      });

      this.matchGateway.broadcastToScoresFeed('scores:result-confirmed', {
        matchId: event.matchId,
        player1Score: event.player1Score,
        player2Score: event.player2Score,
        status: event.finalResultStatus,
      });
    } catch (err: unknown) {
      this.logger.error(
        `Failed to create notification for match.dispute.resolved: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  @OnEvent('promotion.relegation.processed')
  async handlePromotionRelegationProcessed(event: PromotionRelegationProcessedEvent) {
    const nextLabel = event.nextPlacementLabel ?? (event.eligibility
      ? formatEligibilityLabel(
          event.eligibility.skillTier,
          event.eligibility.allowedTierTypes,
        )
      : null);
    if (!nextLabel) {
      return;
    }
    try {
      const currentLabel = event.currentPlacementLabel ?? event.leagueName;
      const frontendUrl = this.configService.app?.frontendUrl ?? '';
      const linkUrl = `${frontendUrl}/leagues`;
      await this.notificationsService.create({
        userId: event.userId,
        type: NotificationType.SEASON_ELIGIBILITY_UPDATED,
        title:
          event.type === 'promotion'
            ? 'Promotion — next season registration'
            : 'Relegation — next season registration',
        body: `Previous Placement: ${currentLabel}. New Placement${event.eligibility?.forSeasonName ? ` (${event.eligibility.forSeasonName})` : ''}: ${nextLabel}`,
        linkUrl,
        metadata: {
          promotionRelegationType: event.type,
          currentPlacementLabel: currentLabel,
          forSeasonId: event.eligibility?.forSeasonId,
          forSeasonName: event.eligibility?.forSeasonName,
          skillTier: event.eligibility?.skillTier,
          allowedTierTypes: event.eligibility?.allowedTierTypes,
          nextPlacementLabel: nextLabel,
        },
      });
    } catch (err: unknown) {
      this.logger.error(
        `Failed to create season eligibility notification: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  @OnEvent('match.room.created')
  async handleMatchRoomCreated(event: MatchRoomCreatedEvent) {
    try {
      const { matchId, roomCode, player1Id, player2Id } = event;
      const frontendUrl = this.configService.app?.frontendUrl ?? '';
      const linkUrl = `${frontendUrl}/dashboard/match-room?code=${roomCode}`;

      for (const playerId of [player1Id, player2Id]) {
        await this.notificationsService.create({
          userId: playerId,
          type: NotificationType.MATCH_ROOM_READY,
          title: 'Match room is ready',
          body: `Your match room ${roomCode} is ready. Join now to start the match.`,
          linkUrl,
          metadata: { matchId, roomCode },
        });

        this.matchGateway.emitToUser(playerId, 'room:assigned', {
          matchId,
          roomCode,
          linkUrl,
        });
      }

      this.logger.log(`Match room notification sent for room ${roomCode}`);
    } catch (err: unknown) {
      this.logger.error(
        `Failed to create notification for match.room.created: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  @OnEvent('match.review.decision')
  async handleMatchReviewDecision(event: MatchReviewDecisionEvent) {
    try {
      const match = await this.prisma.match.findUnique({
        where: { id: event.matchId },
        select: {
          player1Id: true,
          player2Id: true,
          leagueId: true,
          matchRoom: { select: { roomCode: true } },
        },
      });
      if (!match) return;

      const frontendUrl = this.configService.app?.frontendUrl ?? '';
      const leagueLink = match.leagueId
        ? `${frontendUrl}/league/${match.leagueId}`
        : `${frontendUrl}/my-leagues`;
      const roomLink = match.matchRoom?.roomCode
        ? `${frontendUrl}/dashboard/match-room?code=${match.matchRoom.roomCode}`
        : leagueLink;

      const messages: Record<string, { title: string; body: string; link: string }> = {
        [ReviewDecision.APPROVED]: {
          title: 'Match verified',
          body: 'Your match has been reviewed and approved by an admin. Scores are now confirmed.',
          link: leagueLink,
        },
        [ReviewDecision.REJECTED]: {
          title: 'Match voided',
          body: 'Your match has been flagged as invalid by an admin. You may submit results manually.',
          link: leagueLink,
        },
        [ReviewDecision.ESCALATED]: {
          title: 'Match under review',
          body: 'Your match has been escalated for further review by a senior admin.',
          link: leagueLink,
        },
        [ReviewDecision.INFO_REQUESTED]: {
          title: 'Additional proof needed',
          body: 'An admin has requested additional proof for your match. Please open the match room and upload more evidence within 24 hours.',
          link: roomLink,
        },
      };

      const msg = messages[event.decision];
      if (!msg) return;

      for (const playerId of [match.player1Id, match.player2Id]) {
        await this.notificationsService.create({
          userId: playerId,
          type: NotificationType.MATCH_REVIEW_COMPLETED,
          title: msg.title,
          body: msg.body,
          linkUrl: msg.link,
          metadata: {
            matchId: event.matchId,
            decision: event.decision,
            matchRoomId: event.matchRoomId,
          },
        });
      }

      this.logger.log(
        `Review decision notifications sent for match ${event.matchId}: ${event.decision}`,
      );
    } catch (err: unknown) {
      this.logger.error(
        `Failed to create notification for match.review.decision: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}

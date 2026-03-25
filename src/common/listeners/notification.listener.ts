import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { ConfigService } from '../../config/config.service';
import { NotificationsService } from '../../notifications/notifications.service';
import {
  MatchResultSubmittedEvent,
  MatchResultConfirmedEvent,
  MatchDisputeResolvedEvent,
  PromotionRelegationProcessedEvent,
} from '../events';
import { NotificationType } from '@prisma/client';
import { formatEligibilityLabel } from '../../promotion-relegation/season-eligibility-messages';

@Injectable()
export class NotificationListener {
  private readonly logger = new Logger(NotificationListener.name);

  constructor(
    private readonly notificationsService: NotificationsService,
    private readonly configService: ConfigService,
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
}

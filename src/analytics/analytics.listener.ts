import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { MatchResultConfirmedEvent } from '../common/events';
import { AnalyticsService } from './analytics.service';

/**
 * Maps domain events to PostHog events (single place for outcome analytics).
 */
@Injectable()
export class AnalyticsListener {
  constructor(private readonly analytics: AnalyticsService) {}

  @OnEvent('match.result.confirmed')
  handleMatchResultConfirmed(event: MatchResultConfirmedEvent): void {
    let winnerId = event.player1Id;
    if (event.player1Score < event.player2Score) {
      winnerId = event.player2Id;
    } else if (event.player1Score === event.player2Score) {
      winnerId = event.player1Id;
    }

    this.analytics.capture(winnerId, 'Match Completed', {
      matchId: event.matchId,
      leagueId: event.leagueId,
      seasonId: event.seasonId,
      player1Id: event.player1Id,
      player2Id: event.player2Id,
      player1Score: event.player1Score,
      player2Score: event.player2Score,
      winnerId,
      confirmedBy: event.confirmedBy,
      confirmedBySystem: event.confirmedBySystem,
      autoConfirmedByOcr: event.autoConfirmedByOcr,
    });
  }
}

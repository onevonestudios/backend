import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { RiskAssessmentOutcomeService } from '../../match-review/risk-assessment-outcome.service';
import { MatchVodNoResultEvent } from '../events';

@Injectable()
export class VodEscalationListener {
  private readonly logger = new Logger(VodEscalationListener.name);

  constructor(
    private readonly riskAssessmentOutcome: RiskAssessmentOutcomeService,
  ) {}

  @OnEvent('match.vod.no-result')
  async handleVodNoResult(event: MatchVodNoResultEvent): Promise<void> {
    const { matchRoomId, matchId } = event;
    try {
      await this.riskAssessmentOutcome.ensureVodEscalationReview(matchRoomId, matchId);
    } catch (err) {
      this.logger.error(
        `Failed to process VOD no-result escalation for room ${matchRoomId}: ${(err as Error).message}`,
      );
    }
  }
}

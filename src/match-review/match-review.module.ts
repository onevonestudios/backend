import { Module } from '@nestjs/common';
import { MatchReviewService } from './match-review.service';
import { MatchReviewController } from './match-review.controller';
import { RiskAssessmentOutcomeService } from './risk-assessment-outcome.service';
import { DatabaseModule } from '../database/database.module';
import { GatewayModule } from '../gateway/gateway.module';
import { MatchRoomModule } from '../match-room/match-room.module';
import { MatchProofModule } from '../match-proof/match-proof.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { RiskScoringModule } from '../risk-scoring/risk-scoring.module';

@Module({
  imports: [
    DatabaseModule,
    GatewayModule,
    MatchRoomModule,
    MatchProofModule,
    NotificationsModule,
    RiskScoringModule,
  ],
  controllers: [MatchReviewController],
  providers: [MatchReviewService, RiskAssessmentOutcomeService],
  exports: [MatchReviewService, RiskAssessmentOutcomeService],
})
export class MatchReviewModule {}

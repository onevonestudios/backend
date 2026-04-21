import { Module } from '@nestjs/common';
import { EmailListener } from './email.listener';
import { MatchListener } from './match.listener';
import { SkillVerificationListener } from './skill-verification.listener';
import { MatchDisputeListener } from './match-dispute.listener';
import { NotificationListener } from './notification.listener';
import { FollowNotificationListener } from './follow-notification.listener';
import { ProofPipelineListener } from './proof-pipeline.listener';
import { VodEscalationListener } from './vod-escalation.listener';
import { DatabaseModule } from '../../database/database.module';
import { EmailModule } from '../email/email.module';
import { NotificationsModule } from '../../notifications/notifications.module';
import { RankingModule } from '../../ranking/ranking.module';
import { FollowsModule } from '../../follows/follows.module';
import { AchievementsModule } from '../../achievements/achievements.module';
import { ConfigModule } from '../../config/config.module';
import { GatewayModule } from '../../gateway/gateway.module';
import { RiskScoringModule } from '../../risk-scoring/risk-scoring.module';
import { MatchReviewModule } from '../../match-review/match-review.module';
import { MatchProofModule } from '../../match-proof/match-proof.module';
import { StatisticsModule } from '../../statistics/statistics.module';
import { AnalyticsListener } from '../../analytics/analytics.listener';

@Module({
  imports: [
    DatabaseModule,
    EmailModule,
    NotificationsModule,
    RankingModule,
    FollowsModule,
    AchievementsModule,
    ConfigModule,
    GatewayModule,
    RiskScoringModule,
    MatchReviewModule,
    MatchProofModule,
    StatisticsModule,
  ],
  providers: [
    EmailListener,
    MatchListener,
    SkillVerificationListener,
    MatchDisputeListener,
    NotificationListener,
    FollowNotificationListener,
    ProofPipelineListener,
    VodEscalationListener,
    AnalyticsListener,
  ],
})
export class ListenersModule {}


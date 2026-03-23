import { Module } from '@nestjs/common';
import { EmailListener } from './email.listener';
import { MatchListener } from './match.listener';
import { SkillVerificationListener } from './skill-verification.listener';
import { MatchDisputeListener } from './match-dispute.listener';
import { NotificationListener } from './notification.listener';
import { FollowNotificationListener } from './follow-notification.listener';
import { DatabaseModule } from '../../database/database.module';
import { EmailModule } from '../email/email.module';
import { NotificationsModule } from '../../notifications/notifications.module';
import { RankingModule } from '../../ranking/ranking.module';
import { FollowsModule } from '../../follows/follows.module';
import { AchievementsModule } from '../../achievements/achievements.module';
import { ConfigModule } from '../../config/config.module';

@Module({
  imports: [
    DatabaseModule,
    EmailModule,
    NotificationsModule,
    RankingModule,
    FollowsModule,
    AchievementsModule,
    ConfigModule,
  ],
  providers: [
    EmailListener,
    MatchListener,
    SkillVerificationListener,
    MatchDisputeListener,
    NotificationListener,
    FollowNotificationListener,
  ],
})
export class ListenersModule {}


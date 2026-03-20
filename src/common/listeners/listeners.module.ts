import { Module } from '@nestjs/common';
import { EmailListener } from './email.listener';
import { MatchListener } from './match.listener';
import { SkillVerificationListener } from './skill-verification.listener';
import { MatchDisputeListener } from './match-dispute.listener';
import { NotificationListener } from './notification.listener';
import { DatabaseModule } from '../../database/database.module';
import { EmailModule } from '../email/email.module';
import { NotificationsModule } from '../../notifications/notifications.module';
import { RankingModule } from '../../ranking/ranking.module';

@Module({
  imports: [DatabaseModule, EmailModule, NotificationsModule, RankingModule],
  providers: [
    EmailListener,
    MatchListener,
    SkillVerificationListener,
    MatchDisputeListener,
    NotificationListener,
  ],
})
export class ListenersModule {}


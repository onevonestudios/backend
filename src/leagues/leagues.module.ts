import { Module, forwardRef } from '@nestjs/common';
import { PromotionalCardsModule } from '../promotional-cards/promotional-cards.module';
import { LeaguesService } from './leagues.service';
import { LeaguesController } from './leagues.controller';
import { LeagueLifecycleService } from './league-lifecycle.service';
import { DatabaseModule } from '../database/database.module';
import { SkillVerificationModule } from '../skill-verification/skill-verification.module';
import { PaymentModule } from '../payment/payment.module';
import { AuditModule } from '../audit/audit.module';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [
    DatabaseModule,
    SkillVerificationModule,
    PaymentModule,
    AuditModule,
    NotificationsModule,
    forwardRef(() => PromotionalCardsModule),
  ],
  controllers: [LeaguesController],
  providers: [LeaguesService, LeagueLifecycleService],
  exports: [LeaguesService],
})
export class LeaguesModule {}


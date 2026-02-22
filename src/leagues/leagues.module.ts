import { Module } from '@nestjs/common';
import { LeaguesService } from './leagues.service';
import { LeaguesController } from './leagues.controller';
import { LeagueLifecycleService } from './league-lifecycle.service';
import { DatabaseModule } from '../database/database.module';
import { SkillVerificationModule } from '../skill-verification/skill-verification.module';
import { PaymentModule } from '../payment/payment.module';
import { AuditModule } from '../audit/audit.module';

@Module({
  imports: [DatabaseModule, SkillVerificationModule, PaymentModule, AuditModule],
  controllers: [LeaguesController],
  providers: [LeaguesService, LeagueLifecycleService],
  exports: [LeaguesService],
})
export class LeaguesModule {}


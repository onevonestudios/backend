import { Module } from '@nestjs/common';
import { EmailListener } from './email.listener';
import { MatchListener } from './match.listener';
import { SkillVerificationListener } from './skill-verification.listener';
import { MatchDisputeListener } from './match-dispute.listener';
import { DatabaseModule } from '../../database/database.module';
import { EmailModule } from '../email/email.module';

@Module({
  imports: [DatabaseModule, EmailModule],
  providers: [
    EmailListener,
    MatchListener,
    SkillVerificationListener,
    MatchDisputeListener,
  ],
})
export class ListenersModule {}


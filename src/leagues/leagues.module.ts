import { Module, forwardRef } from '@nestjs/common';
import { PromotionalCardsModule } from '../promotional-cards/promotional-cards.module';
import { GatewayModule } from '../gateway/gateway.module';
import { LeaguesService } from './leagues.service';
import { LeaguesController } from './leagues.controller';
import { SpectatorLiveService } from './spectator-live.service';
import { SpectatorLiveController } from './spectator-live.controller';
import { LeagueLifecycleService } from './league-lifecycle.service';
import { DatabaseModule } from '../database/database.module';
import { MatchProofModule } from '../match-proof/match-proof.module';
import { SkillVerificationModule } from '../skill-verification/skill-verification.module';
import { PaymentModule } from '../payment/payment.module';
import { AuditModule } from '../audit/audit.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { MatchRoomModule } from '../match-room/match-room.module';

@Module({
  imports: [
    DatabaseModule,
    MatchProofModule,
    SkillVerificationModule,
    PaymentModule,
    AuditModule,
    NotificationsModule,
    GatewayModule,
    MatchRoomModule,
    forwardRef(() => PromotionalCardsModule),
  ],
  controllers: [SpectatorLiveController, LeaguesController],
  providers: [LeaguesService, LeagueLifecycleService, SpectatorLiveService],
  exports: [LeaguesService],
})
export class LeaguesModule {}


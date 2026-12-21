import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MatchRoomService } from './match-room.service';
import { MobileLobbyModule } from './mobile-lobby.module';
import { MobileLobbyController } from './mobile-lobby.controller';
import { MatchRoomNudgeService } from './match-room-nudge.service';
import { MatchRoomDisconnectService } from './match-room-disconnect.service';
import { MatchRoomController } from './match-room.controller';
import { MatchRoomOverlayController } from './match-room-overlay.controller';
import { MatchRoomOverlayService } from './match-room-overlay.service';
import { StreamsPublicController } from './streams-public.controller';
import { PublicStreamsService } from './public-streams.service';
import { MatchRoomStreamGateService } from './match-room-stream-gate.service';
import { OptionalJwtAuthGuard } from '../common/guards/optional-jwt-auth.guard';
import { DatabaseModule } from '../database/database.module';
import { GatewayModule } from '../gateway/gateway.module';
import { MatchProofModule } from '../match-proof/match-proof.module';
import { ConfigModule } from '../config/config.module';
import { ConfigService } from '../config/config.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { MatchRoomFeedbackModule } from '../match-room-feedback/match-room-feedback.module';

@Module({
  imports: [
    MobileLobbyModule,
    DatabaseModule,
    GatewayModule,
    MatchProofModule,
    MatchRoomFeedbackModule,
    ConfigModule,
    NotificationsModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.get('JWT_SECRET'),
        signOptions: { expiresIn: '2h' },
      }),
    }),
  ],
  controllers: [
    MobileLobbyController,
    MatchRoomController,
    MatchRoomOverlayController,
    StreamsPublicController,
  ],
  providers: [
    MatchRoomService,
    MatchRoomNudgeService,
    MatchRoomDisconnectService,
    MatchRoomStreamGateService,
    MatchRoomOverlayService,
    PublicStreamsService,
    OptionalJwtAuthGuard,
  ],
  exports: [
    MatchRoomService,
    MatchRoomNudgeService,
    MatchRoomDisconnectService,
    MatchRoomStreamGateService,
    PublicStreamsService,
  ],
})
export class MatchRoomModule {}

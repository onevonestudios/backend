import { Module } from '@nestjs/common';
import { MatchRoomService } from './match-room.service';
import { MatchRoomController } from './match-room.controller';
import { StreamsPublicController } from './streams-public.controller';
import { PublicStreamsService } from './public-streams.service';
import { MatchRoomStreamGateService } from './match-room-stream-gate.service';
import { OptionalJwtAuthGuard } from '../common/guards/optional-jwt-auth.guard';
import { DatabaseModule } from '../database/database.module';
import { GatewayModule } from '../gateway/gateway.module';
import { MatchProofModule } from '../match-proof/match-proof.module';

@Module({
  imports: [DatabaseModule, GatewayModule, MatchProofModule],
  controllers: [MatchRoomController, StreamsPublicController],
  providers: [
    MatchRoomService,
    MatchRoomStreamGateService,
    PublicStreamsService,
    OptionalJwtAuthGuard,
  ],
  exports: [MatchRoomService, MatchRoomStreamGateService, PublicStreamsService],
})
export class MatchRoomModule {}

import { Module } from '@nestjs/common';
import { MatchRoomService } from './match-room.service';
import { MatchRoomController } from './match-room.controller';
import { MatchRoomStreamGateService } from './match-room-stream-gate.service';
import { DatabaseModule } from '../database/database.module';
import { GatewayModule } from '../gateway/gateway.module';
import { MatchProofModule } from '../match-proof/match-proof.module';

@Module({
  imports: [DatabaseModule, GatewayModule, MatchProofModule],
  controllers: [MatchRoomController],
  providers: [MatchRoomService, MatchRoomStreamGateService],
  exports: [MatchRoomService, MatchRoomStreamGateService],
})
export class MatchRoomModule {}

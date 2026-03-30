import { Module } from '@nestjs/common';
import { MatchRoomService } from './match-room.service';
import { MatchRoomController } from './match-room.controller';
import { DatabaseModule } from '../database/database.module';
import { GatewayModule } from '../gateway/gateway.module';

@Module({
  imports: [DatabaseModule, GatewayModule],
  controllers: [MatchRoomController],
  providers: [MatchRoomService],
  exports: [MatchRoomService],
})
export class MatchRoomModule {}

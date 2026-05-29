import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { GatewayModule } from '../gateway/gateway.module';
import { MatchRoomChatController } from './match-room-chat.controller';
import { MatchRoomChatService } from './match-room-chat.service';

@Module({
  imports: [DatabaseModule, GatewayModule],
  controllers: [MatchRoomChatController],
  providers: [MatchRoomChatService],
  exports: [MatchRoomChatService],
})
export class MatchRoomChatModule {}

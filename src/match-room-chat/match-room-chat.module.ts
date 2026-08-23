import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { GatewayModule } from '../gateway/gateway.module';
import { EmailModule } from '../common/email/email.module';
import { FileUploadModule } from '../common/file-upload/file-upload.module';
import { MatchRoomChatController } from './match-room-chat.controller';
import { MatchRoomChatService } from './match-room-chat.service';
import { MatchChatNotificationService } from './match-chat-notification.service';

@Module({
  imports: [DatabaseModule, GatewayModule, EmailModule, FileUploadModule],
  controllers: [MatchRoomChatController],
  providers: [MatchRoomChatService, MatchChatNotificationService],
  exports: [MatchRoomChatService],
})
export class MatchRoomChatModule {}

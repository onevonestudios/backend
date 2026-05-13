import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { ConfigModule } from '../config/config.module';
import { MatchRoomFeedbackController } from './match-room-feedback.controller';
import { MatchRoomFeedbackService } from './match-room-feedback.service';

@Module({
  imports: [DatabaseModule, ConfigModule],
  controllers: [MatchRoomFeedbackController],
  providers: [MatchRoomFeedbackService],
  exports: [MatchRoomFeedbackService],
})
export class MatchRoomFeedbackModule {}

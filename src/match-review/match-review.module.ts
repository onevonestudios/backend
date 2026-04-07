import { Module } from '@nestjs/common';
import { MatchReviewService } from './match-review.service';
import { MatchReviewController } from './match-review.controller';
import { DatabaseModule } from '../database/database.module';
import { GatewayModule } from '../gateway/gateway.module';
import { MatchRoomModule } from '../match-room/match-room.module';

@Module({
  imports: [DatabaseModule, GatewayModule, MatchRoomModule],
  controllers: [MatchReviewController],
  providers: [MatchReviewService],
  exports: [MatchReviewService],
})
export class MatchReviewModule {}

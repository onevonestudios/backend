import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { MatchProofModule } from '../match-proof/match-proof.module';
import { MatchRoomModule } from '../match-room/match-room.module';
import { MatchReviewModule } from '../match-review/match-review.module';
import { AdminActionQueueController } from './admin-action-queue.controller';
import { AdminActionQueueService } from './admin-action-queue.service';
import { AdminMatchRoomsController } from './admin-match-rooms.controller';

@Module({
  imports: [DatabaseModule, MatchProofModule, MatchRoomModule, MatchReviewModule],
  controllers: [AdminActionQueueController, AdminMatchRoomsController],
  providers: [AdminActionQueueService],
})
export class AdminModule {}

import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { AdminActionQueueController } from './admin-action-queue.controller';
import { AdminActionQueueService } from './admin-action-queue.service';

@Module({
  imports: [DatabaseModule],
  controllers: [AdminActionQueueController],
  providers: [AdminActionQueueService],
})
export class AdminModule {}

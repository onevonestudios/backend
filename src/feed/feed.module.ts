import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { FollowsModule } from '../follows/follows.module';
import { FeedController } from './feed.controller';
import { FeedService } from './feed.service';

@Module({
  imports: [DatabaseModule, FollowsModule],
  controllers: [FeedController],
  providers: [FeedService],
  exports: [FeedService],
})
export class FeedModule {}

import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { MatchRoomModule } from '../match-room/match-room.module';
import { FcMobileController } from './fc-mobile.controller';
import { FcMobileAdminController } from './fc-mobile.admin.controller';
import { FcMobileConfigService } from './fc-mobile-config.service';
import { FcMobileSystemLeagueService } from './fc-mobile-system-league.service';
import { FcMobileAccessService } from './fc-mobile-access.service';
import { FcMobileQueueService } from './fc-mobile-queue.service';
import { FcMobilePointsService } from './fc-mobile-points.service';
import { FcMobilePrizeService } from './fc-mobile-prize.service';

@Module({
  imports: [DatabaseModule, MatchRoomModule],
  controllers: [FcMobileController, FcMobileAdminController],
  providers: [
    FcMobileConfigService,
    FcMobileSystemLeagueService,
    FcMobileAccessService,
    FcMobileQueueService,
    FcMobilePointsService,
    FcMobilePrizeService,
  ],
})
export class FcMobileModule {}

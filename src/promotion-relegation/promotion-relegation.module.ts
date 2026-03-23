import { Module } from '@nestjs/common';
import { PromotionRelegationService } from './promotion-relegation.service';
import { PromotionRelegationController } from './promotion-relegation.controller';
import { DatabaseModule } from '../database/database.module';
import { EmailModule } from '../common/email/email.module';
import { AchievementsModule } from '../achievements/achievements.module';

@Module({
  imports: [DatabaseModule, EmailModule, AchievementsModule],
  controllers: [PromotionRelegationController],
  providers: [PromotionRelegationService],
  exports: [PromotionRelegationService],
})
export class PromotionRelegationModule {}


import { Module, forwardRef } from '@nestjs/common';
import { PromotionalCardsModule } from '../promotional-cards/promotional-cards.module';
import { PromotionRelegationService } from './promotion-relegation.service';
import { PromotionRelegationController } from './promotion-relegation.controller';
import { DatabaseModule } from '../database/database.module';
import { EmailModule } from '../common/email/email.module';
import { AchievementsModule } from '../achievements/achievements.module';
import { StatisticsModule } from '../statistics/statistics.module';
import { RankingModule } from '../ranking/ranking.module';

@Module({
  imports: [DatabaseModule, EmailModule, AchievementsModule, forwardRef(() => PromotionalCardsModule), StatisticsModule, RankingModule],
  controllers: [PromotionRelegationController],
  providers: [PromotionRelegationService],
  exports: [PromotionRelegationService],
})
export class PromotionRelegationModule {}
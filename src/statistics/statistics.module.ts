import { Module } from '@nestjs/common';
import { StatisticsService } from './statistics.service';
import { StatisticsRecalculationService } from './statistics-recalculation.service';
import { StatisticsController } from './statistics.controller';
import { DatabaseModule } from '../database/database.module';
import { AchievementsModule } from '../achievements/achievements.module';

@Module({
  imports: [DatabaseModule, AchievementsModule],
  controllers: [StatisticsController],
  providers: [StatisticsService, StatisticsRecalculationService],
  exports: [StatisticsService, StatisticsRecalculationService],
})
export class StatisticsModule {}


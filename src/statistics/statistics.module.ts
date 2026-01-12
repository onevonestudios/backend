import { Module } from '@nestjs/common';
import { StatisticsService } from './statistics.service';
import { StatisticsRecalculationService } from './statistics-recalculation.service';
import { StatisticsController } from './statistics.controller';
import { DatabaseModule } from '../database/database.module';

@Module({
  imports: [DatabaseModule],
  controllers: [StatisticsController],
  providers: [StatisticsService, StatisticsRecalculationService],
  exports: [StatisticsService, StatisticsRecalculationService],
})
export class StatisticsModule {}


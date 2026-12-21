import { Module } from '@nestjs/common';
import { AnalyticsModule } from '../analytics/analytics.module';
import { DatabaseModule } from '../database/database.module';
import { MatchdayMetricsController } from './matchday-metrics.controller';
import { MatchdayMetricsService } from './matchday-metrics.service';

@Module({
  imports: [AnalyticsModule, DatabaseModule],
  controllers: [MatchdayMetricsController],
  providers: [MatchdayMetricsService],
})
export class MatchdayMetricsModule {}

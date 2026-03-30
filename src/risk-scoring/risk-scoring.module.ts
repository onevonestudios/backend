import { Module } from '@nestjs/common';
import { RiskScoringService } from './risk-scoring.service';
import { RiskThresholdService } from './risk-threshold.service';
import { FraudPatternService } from './fraud-pattern.service';
import { RiskMetricsService } from './risk-metrics.service';
import { RiskMetricsController } from './risk-metrics.controller';
import { DatabaseModule } from '../database/database.module';

@Module({
  imports: [DatabaseModule],
  controllers: [RiskMetricsController],
  providers: [RiskScoringService, RiskThresholdService, FraudPatternService, RiskMetricsService],
  exports: [RiskScoringService, RiskThresholdService, FraudPatternService, RiskMetricsService],
})
export class RiskScoringModule {}

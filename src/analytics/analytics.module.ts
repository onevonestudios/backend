import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '../config/config.module';
import { AnalyticsService } from './analytics.service';

@Global()
@Module({
  imports: [ConfigModule],
  providers: [AnalyticsService],
  exports: [AnalyticsService],
})
export class AnalyticsModule {}

import { Module } from '@nestjs/common';
import { ScoreScannerService } from './score-scanner.service';

@Module({
  providers: [ScoreScannerService],
  exports: [ScoreScannerService],
})
export class ScoreScannerModule {}

import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { MatchProofModule } from '../match-proof/match-proof.module';
import { MobilePracticeAnalysisService } from './mobile-practice-analysis.service';
import {
  MobilePracticeController,
  MobilePracticeReviewController,
} from './mobile-practice.controller';
import { MobilePracticeStorageService } from './mobile-practice-storage.service';
import { MobilePracticeService } from './mobile-practice.service';

@Module({
  imports: [DatabaseModule, MatchProofModule],
  controllers: [MobilePracticeController, MobilePracticeReviewController],
  providers: [
    MobilePracticeService,
    MobilePracticeStorageService,
    MobilePracticeAnalysisService,
  ],
  exports: [MobilePracticeStorageService],
})
export class MobilePracticeModule {}

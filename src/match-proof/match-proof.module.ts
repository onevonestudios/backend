import { Module } from '@nestjs/common';
import { MatchProofService } from './match-proof.service';
import { MatchProofController } from './match-proof.controller';
import { StreamValidationService } from './stream-validation.service';
import { ProofTierService } from './proof-tier.service';
import { DuplicateDetectionService } from './duplicate-detection.service';
import { ProofChallengeService } from './proof-challenge.service';
import { CrossValidationService } from './cross-validation.service';
import { StreamContentAnalysisService } from './stream-content-analysis.service';
import { DualStreamFusionService } from './dual-stream-fusion.service';
import { VodAnalysisQueueService } from './vod-analysis-queue.service';
import { VodAnalysisProcessor } from './vod-analysis.processor';
import { MobileVodReviewService } from './mobile-vod-review.service';
import { VodAuthoritativeScoresService } from './vod-authoritative-scores.service';
import { VodPipelineGateService } from './vod-pipeline-gate.service';
import { VodScoreAgentService } from './vod-score-agent.service';
import { VodScoreVisionService } from './vod-score-vision.service';
import { OllamaVisionService } from './ollama-vision.service';
import { TeamColorAgentService } from './team-color-agent.service';
import { TeamCrestDetectionService } from './team-crest-detection.service';
import { VodEscalationService } from './vod-escalation.service';
import { DatabaseModule } from '../database/database.module';
import { FileUploadModule } from '../common/file-upload/file-upload.module';
import { ConfigModule } from '../config/config.module';
import { GatewayModule } from '../gateway/gateway.module';
import { ScoreScannerModule } from '../score-scanner/score-scanner.module';
import { RiskScoringModule } from '../risk-scoring/risk-scoring.module';

@Module({
  imports: [
    DatabaseModule,
    FileUploadModule,
    ConfigModule,
    GatewayModule,
    ScoreScannerModule,
    RiskScoringModule,
  ],
  controllers: [MatchProofController],
  providers: [
    MatchProofService,
    StreamValidationService,
    ProofTierService,
    DuplicateDetectionService,
    ProofChallengeService,
    CrossValidationService,
    StreamContentAnalysisService,
    DualStreamFusionService,
    TeamCrestDetectionService,
    TeamColorAgentService,
    VodAnalysisQueueService,
    VodAnalysisProcessor,
    MobileVodReviewService,
    VodAuthoritativeScoresService,
    VodPipelineGateService,
    VodEscalationService,
    OllamaVisionService,
    VodScoreAgentService,
    VodScoreVisionService,
  ],
  exports: [
    OllamaVisionService,
    MatchProofService,
    StreamValidationService,
    ProofTierService,
    DuplicateDetectionService,
    ProofChallengeService,
    CrossValidationService,
    VodAnalysisQueueService,
    VodAuthoritativeScoresService,
    VodPipelineGateService,
  ],
})
export class MatchProofModule {}

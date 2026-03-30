import { Module } from '@nestjs/common';
import { MatchProofService } from './match-proof.service';
import { MatchProofController } from './match-proof.controller';
import { StreamValidationService } from './stream-validation.service';
import { ProofTierService } from './proof-tier.service';
import { DuplicateDetectionService } from './duplicate-detection.service';
import { ProofChallengeService } from './proof-challenge.service';
import { CrossValidationService } from './cross-validation.service';
import { DatabaseModule } from '../database/database.module';
import { FileUploadModule } from '../common/file-upload/file-upload.module';
import { ConfigModule } from '../config/config.module';
import { GatewayModule } from '../gateway/gateway.module';

@Module({
  imports: [DatabaseModule, FileUploadModule, ConfigModule, GatewayModule],
  controllers: [MatchProofController],
  providers: [
    MatchProofService,
    StreamValidationService,
    ProofTierService,
    DuplicateDetectionService,
    ProofChallengeService,
    CrossValidationService,
  ],
  exports: [
    MatchProofService,
    StreamValidationService,
    ProofTierService,
    DuplicateDetectionService,
    ProofChallengeService,
    CrossValidationService,
  ],
})
export class MatchProofModule {}

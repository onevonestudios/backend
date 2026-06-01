import { Module } from '@nestjs/common';
import { StreamCheckController } from './stream-check.controller';
import { StreamCheckService } from './stream-check.service';
import { DatabaseModule } from '../database/database.module';
import { MatchProofModule } from '../match-proof/match-proof.module';

/**
 * Lightweight "is my stream set up correctly" check exposed on the profile
 * page so players can verify their Twitch / YouTube wiring outside of an
 * actual match. Re-uses `StreamValidationService` for the cached Helix app
 * token so we don't duplicate the OAuth client-credentials refresh dance.
 */
@Module({
  imports: [DatabaseModule, MatchProofModule],
  controllers: [StreamCheckController],
  providers: [StreamCheckService],
  exports: [StreamCheckService],
})
export class StreamCheckModule {}

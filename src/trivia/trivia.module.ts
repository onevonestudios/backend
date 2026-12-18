import { Module } from '@nestjs/common';
import { TriviaService } from './trivia.service';
import { TriviaController } from './trivia.controller';
import { TriviaAdminController } from './trivia.admin.controller';
import { TriviaQuestionGenerator } from './trivia-question-generator.service';
import { TriviaGenerationCron } from './trivia-generation.cron';
import { DatabaseModule } from '../database/database.module';
import { ConfigModule } from '../config/config.module';
import { VasModule } from '../vas/vas.module';

@Module({
  imports: [DatabaseModule, ConfigModule, VasModule],
  controllers: [TriviaController, TriviaAdminController],
  providers: [TriviaService, TriviaQuestionGenerator, TriviaGenerationCron],
  exports: [TriviaService],
})
export class TriviaModule {}

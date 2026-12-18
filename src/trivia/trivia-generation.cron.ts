import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { TriviaQuestionGenerator } from './trivia-question-generator.service';
import { WAT_TZ } from './trivia.helpers';

@Injectable()
export class TriviaGenerationCron {
  private readonly logger = new Logger(TriviaGenerationCron.name);

  constructor(private readonly generator: TriviaQuestionGenerator) {}

  /** 00:30 Africa/Lagos, before the day's quiz is played. */
  @Cron('30 0 * * *', { timeZone: WAT_TZ })
  async generateDailyQuestions(): Promise<void> {
    this.logger.log('Trivia generation cron: starting');
    try {
      const result = await this.generator.generateForDay();
      this.logger.log(`Trivia generation cron: created ${result.created}`);
    } catch (err) {
      this.logger.error(`Trivia generation cron failed: ${(err as Error).message}`);
    }
  }
}

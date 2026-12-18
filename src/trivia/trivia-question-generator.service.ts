import { Injectable, Logger } from '@nestjs/common';
import { TriviaPack } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { ConfigService } from '../config/config.service';
import {
  GeneratedTriviaQuestion,
  parseGeneratedQuestions,
  watDayUtc,
} from './trivia.helpers';

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const DEFAULT_MODEL = 'openai/gpt-4o-mini';
const DEFAULT_COUNT = 10;

const PACKS = [TriviaPack.OPEN, TriviaPack.FC] as const;

@Injectable()
export class TriviaQuestionGenerator {
  private readonly logger = new Logger(TriviaQuestionGenerator.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async generateForDay(now = new Date(), opts?: { force?: boolean; count?: number }) {
    const apiKey = this.config.get('OPENROUTER_API_KEY');
    if (!apiKey) {
      this.logger.warn('OPENROUTER_API_KEY is unset; skipping trivia generation');
      return { skipped: true as const, reason: 'missing-key' as const, created: 0, packs: [] };
    }
    const model = this.config.get('OPENROUTER_MODEL') || DEFAULT_MODEL;
    const count = opts?.count ?? this.dailyCount();
    const day = watDayUtc(now);
    const packs: Array<{ pack: TriviaPack; created: number }> = [];
    let created = 0;

    for (const pack of PACKS) {
      const already = await this.prisma.triviaGenerationRun.findUnique({
        where: { day_pack: { day, pack } },
      });
      if (already && !opts?.force) {
        packs.push({ pack, created: 0 });
        continue;
      }
      const known = await this.prisma.triviaQuestion.findMany({
        where: { pack },
        select: { stem: true },
      });
      const knownStems = new Set(known.map((q) => q.stem.trim().toLowerCase()));
      let fresh: GeneratedTriviaQuestion[] = [];
      try {
        const payload = await this.complete(apiKey, model, pack, count, [...knownStems].slice(-40));
        fresh = parseGeneratedQuestions(payload).filter((q) => !knownStems.has(q.stem.toLowerCase()));
      } catch (err) {
        this.logger.error(`Trivia generation failed for ${pack}: ${(err as Error).message}`);
        packs.push({ pack, created: 0 });
        continue;
      }
      if (fresh.length === 0) {
        this.logger.warn(`OpenRouter returned no usable ${pack} questions`);
        packs.push({ pack, created: 0 });
        continue;
      }
      await this.prisma.$transaction(async (tx) => {
        await tx.triviaQuestion.createMany({
          data: fresh.map((q) => ({
            pack,
            stem: q.stem,
            options: q.options,
            correctIndex: q.correctIndex,
            explanation: q.explanation,
            difficulty: pack === TriviaPack.FC ? 3 : 1,
            timesSelected: 0,
          })),
        });
        await tx.triviaGenerationRun.upsert({
          where: { day_pack: { day, pack } },
          create: { day, pack, created: fresh.length, model },
          update: { created: { increment: fresh.length }, model },
        });
      });
      created += fresh.length;
      packs.push({ pack, created: fresh.length });
      this.logger.log(`Generated ${fresh.length} ${pack} trivia questions for ${day.toISOString().slice(0, 10)}`);
    }

    return { skipped: false as const, created, model, packs };
  }

  private dailyCount(): number {
    const n = Number(this.config.get('TRIVIA_DAILY_GENERATE_COUNT') ?? DEFAULT_COUNT);
    if (!Number.isFinite(n) || n < 1) return DEFAULT_COUNT;
    return Math.min(20, Math.floor(n));
  }

  private async complete(
    apiKey: string,
    model: string,
    pack: TriviaPack,
    count: number,
    avoidStems: string[],
  ): Promise<unknown> {
    const voice = pack === TriviaPack.OPEN
      ? 'Plain English for a general football fan in Nigeria. Expand jargon in the stem (for example "offside (when a player is nearer the goal than the ball and the second-last opponent)").'
      : 'Harder questions for people who play EA Sports FC. Game modes, controls, and football knowledge are fine. Still one clear correct option.';
    const avoid = avoidStems.length ? `Do not repeat these stems: ${avoidStems.join(' | ')}` : '';
    const response = await fetch(OPENROUTER_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': this.config.get('FRONTEND_URL'),
        'X-Title': 'oneVone Trivia',
      },
      body: JSON.stringify({
        model,
        temperature: 0.7,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content: [
              'You write multiple-choice football trivia.',
              'Reply with JSON only: {"questions":[{"stem":"...","options":["","","",""],"correctIndex":0,"explanation":"..."}]}',
              'Each question has exactly one correct option. correctIndex is 0, 1, 2, or 3.',
              'Options are short, distinct, and not "all of the above".',
              'No images, no timers, no trick wording.',
              voice,
            ].join(' '),
          },
          {
            role: 'user',
            content: `Write ${count} ${pack === TriviaPack.OPEN ? 'open quiz' : 'FC player'} questions. ${avoid}`.trim(),
          },
        ],
      }),
      signal: AbortSignal.timeout(45_000),
    });
    if (!response.ok) {
      const body = await response.text();
      throw new Error(`OpenRouter ${response.status}: ${body.slice(0, 240)}`);
    }
    return response.json() as Promise<unknown>;
  }
}

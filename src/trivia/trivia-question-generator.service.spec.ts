import { TriviaPack } from '@prisma/client';
import { TriviaQuestionGenerator } from './trivia-question-generator.service';

function modelPayload(questions: unknown[]) {
  return {
    ok: true,
    json: async () => ({
      choices: [{ message: { content: JSON.stringify({ questions }) } }],
    }),
  };
}

const valid = {
  stem: 'How many players start for one team?',
  options: ['9', '10', '11', '12'],
  correctIndex: 2,
  explanation: 'A team starts with 11.',
};

describe('TriviaQuestionGenerator', () => {
  const now = new Date('2026-12-15T10:00:00Z');
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  function harness(apiKey?: string) {
    const questions: Array<Record<string, unknown>> = [];
    const runs = new Map<string, { created: number; model: string }>();
    const prisma: any = {
      triviaQuestion: {
        findMany: jest.fn(async ({ where }: { where?: { pack?: string } }) =>
          questions.filter((q) => !where?.pack || q.pack === where.pack).map((q) => ({ stem: q.stem })),
        ),
        createMany: jest.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => {
          questions.push(...data);
          return { count: data.length };
        }),
      },
      triviaGenerationRun: {
        findUnique: jest.fn(async ({ where }: any) => runs.get(`${where.day_pack.pack}`) ?? null),
        upsert: jest.fn(async ({ where, create, update }: any) => {
          const key = where.day_pack.pack;
          const existing = runs.get(key);
          if (!existing) {
            runs.set(key, { created: create.created, model: create.model });
            return create;
          }
          existing.created += update.created.increment;
          existing.model = update.model;
          return existing;
        }),
      },
      $transaction: jest.fn(async (fn: (tx: any) => Promise<unknown>) => fn(prisma)),
    };
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'OPENROUTER_API_KEY') return apiKey;
        if (key === 'OPENROUTER_MODEL') return 'openai/gpt-4o-mini';
        if (key === 'TRIVIA_DAILY_GENERATE_COUNT') return '2';
        if (key === 'FRONTEND_URL') return 'http://localhost:3001';
        return undefined;
      }),
    };
    return {
      service: new TriviaQuestionGenerator(prisma, config as any),
      prisma,
      questions,
      runs,
    };
  }

  it('does nothing when the OpenRouter key is unset', async () => {
    const h = harness();
    global.fetch = jest.fn();
    const result = await h.service.generateForDay(now);
    expect(result.skipped).toBe(true);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('stores the question and the answer from OpenRouter, once per day', async () => {
    const h = harness('sk-test');
    global.fetch = jest.fn(async () => modelPayload([valid, { stem: 'no', options: ['a'], correctIndex: 0 }])) as any;
    const first = await h.service.generateForDay(now);
    expect(first.created).toBe(2);
    expect(h.questions).toHaveLength(2);
    const open = h.questions.filter((q) => q.pack === TriviaPack.OPEN);
    expect(open[0].correctIndex).toBe(2);
    expect(open[0].timesSelected).toBe(0);
    const calls = (global.fetch as jest.Mock).mock.calls.length;
    const second = await h.service.generateForDay(now);
    expect(second.created).toBe(0);
    expect(global.fetch).toHaveBeenCalledTimes(calls);
  });
});

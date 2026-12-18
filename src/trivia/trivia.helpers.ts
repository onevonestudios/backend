import { TriviaPack } from '@prisma/client';

export const WAT_TZ = 'Africa/Lagos';
export const QUESTIONS_PER_OPEN_ROUND = 5;
export const QUESTIONS_PER_FC_ROUND = 5;
export const QUESTIONS_PER_KNOCKOUT = 7;
export const KNOCKOUT_FIELD = 16;
export const KNOCKOUT_WINDOW_START_HOUR = 18;
export const SMS_CHAR_LIMIT = 160;
export const OPTION_LABELS = ['A', 'B', 'C', 'D'] as const;

export type TriviaAnswerSlot = {
  questionId: string;
  optionOrder: number[];
  selectedOriginal: number | null;
  lockedAt: string | null;
  correct: boolean | null;
};

export type SmsCommand =
  | { type: 'PLAY'; pack: TriviaPack }
  | { type: 'YES' }
  | { type: 'ANSWER'; displayIndex: number }
  | { type: 'SCORE' }
  | { type: 'HELP' }
  | { type: 'STOP' }
  | { type: 'UNKNOWN' };

export function watCalendarKey(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: WAT_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/** UTC midnight of the WAT calendar date (stored as @db.Date). */
export function watDayUtc(now: Date = new Date()): Date {
  const key = watCalendarKey(now);
  return utcDateFromKey(key);
}

/** Monday–Sunday of the WAT calendar week that contains `now`, as `@db.Date` bounds. */
export function watWeekBounds(now: Date = new Date()): { start: Date; end: Date } {
  const day = watDayUtc(now);
  const weekday = day.getUTCDay();
  const fromMonday = weekday === 0 ? 6 : weekday - 1;
  const start = new Date(day);
  start.setUTCDate(start.getUTCDate() - fromMonday);
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 6);
  return { start, end };
}

export function pickRandomQuestionIds(params: {
  pool: Array<{ id: string }>;
  count: number;
  blockedIds: Set<string>;
  random?: () => number;
}): string[] {
  const available = params.pool.filter((q) => !params.blockedIds.has(q.id));
  if (available.length < params.count) {
    throw new Error('Not enough questions left this week');
  }
  const rand = params.random ?? Math.random;
  const copy = [...available];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, params.count).map((q) => q.id);
}

export type GeneratedTriviaQuestion = {
  stem: string;
  options: [string, string, string, string];
  correctIndex: number;
  explanation: string | null;
};

export function parseGeneratedQuestions(payload: unknown): GeneratedTriviaQuestion[] {
  const content = extractModelContent(payload);
  const parsed = JSON.parse(stripJsonFence(content)) as unknown;
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { questions?: unknown }).questions)
      ? (parsed as { questions: unknown[] }).questions
      : [];
  const out: GeneratedTriviaQuestion[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const question = normalizeGeneratedQuestion(item);
    if (!question) continue;
    const key = question.stem.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(question);
  }
  return out;
}

function extractModelContent(payload: unknown): string {
  const content = (payload as { choices?: Array<{ message?: { content?: unknown } }> })?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new Error('Model returned no question text');
  }
  return content;
}

function stripJsonFence(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

function normalizeGeneratedQuestion(item: unknown): GeneratedTriviaQuestion | null {
  if (!item || typeof item !== 'object') return null;
  const row = item as { stem?: unknown; options?: unknown; correctIndex?: unknown; answer?: unknown; explanation?: unknown };
  const stem = typeof row.stem === 'string' ? row.stem.trim() : '';
  if (stem.length < 12 || stem.length > 280) return null;
  if (!Array.isArray(row.options) || row.options.length !== 4) return null;
  const options = row.options.map((opt) => (typeof opt === 'string' ? opt.trim() : ''));
  if (options.some((opt) => opt.length < 1 || opt.length > 80)) return null;
  if (new Set(options.map((opt) => opt.toLowerCase())).size !== 4) return null;
  let correctIndex = typeof row.correctIndex === 'number' ? row.correctIndex : -1;
  if (correctIndex < 0 || correctIndex > 3 || !Number.isInteger(correctIndex)) {
    const answer = typeof row.answer === 'string' ? row.answer.trim().toLowerCase() : '';
    correctIndex = options.findIndex((opt) => opt.toLowerCase() === answer);
  }
  if (correctIndex < 0 || correctIndex > 3) return null;
  const explanation = typeof row.explanation === 'string' && row.explanation.trim() ? row.explanation.trim().slice(0, 280) : null;
  return { stem, options: options as [string, string, string, string], correctIndex, explanation };
}

export function utcDateFromKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function watHour(now: Date = new Date()): number {
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: WAT_TZ,
      hour: '2-digit',
      hourCycle: 'h23',
    }).format(now),
  );
  return hour;
}

/** Freeze 1 hour before WAT midnight (23:00 WAT). */
export function freezeDeadlineUtc(day: Date): Date {
  const key = day.toISOString().slice(0, 10);
  const [y, m, d] = key.split('-').map(Number);
  // 23:00 WAT = 22:00 UTC (WAT is UTC+1, no DST)
  return new Date(Date.UTC(y, m - 1, d, 22, 0, 0));
}

export function knockoutWindowForDay(day: Date): { start: Date; end: Date } {
  const key = day.toISOString().slice(0, 10);
  const [y, m, d] = key.split('-').map(Number);
  // 18:00 WAT = 17:00 UTC; 23:59:59 WAT = 22:59:59 UTC
  return {
    start: new Date(Date.UTC(y, m - 1, d, 17, 0, 0)),
    end: new Date(Date.UTC(y, m - 1, d, 22, 59, 59, 999)),
  };
}

export function isInKnockoutWindow(now: Date, window: { start: Date; end: Date }): boolean {
  return now.getTime() >= window.start.getTime() && now.getTime() <= window.end.getTime();
}

export function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffleIndices(length: number, seed: string): number[] {
  const indices = Array.from({ length }, (_, i) => i);
  const rand = mulberry32(hashSeed(seed));
  for (let i = indices.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [indices[i], indices[j]] = [indices[j], indices[i]];
  }
  return indices;
}

export function buildAnswerSlots(
  questionIds: string[],
  userId: string,
  roundKey: string,
): TriviaAnswerSlot[] {
  return questionIds.map((questionId) => ({
    questionId,
    optionOrder: shuffleIndices(4, `${userId}:${roundKey}:${questionId}`),
    selectedOriginal: null,
    lockedAt: null,
    correct: null,
  }));
}

export function gradeDisplayChoice(
  slot: TriviaAnswerSlot,
  displayIndex: number,
  correctIndex: number,
  lockedAt: Date,
): TriviaAnswerSlot {
  if (slot.lockedAt) {
    return slot;
  }
  const original = slot.optionOrder[displayIndex];
  const correct = original === correctIndex;
  return {
    ...slot,
    selectedOriginal: original,
    lockedAt: lockedAt.toISOString(),
    correct,
  };
}

export function scoreSlots(slots: TriviaAnswerSlot[]): { score: number; wrongCount: number } {
  let score = 0;
  let wrongCount = 0;
  for (const slot of slots) {
    if (slot.correct === true) score += 1;
    else if (slot.correct === false) wrongCount += 1;
  }
  return { score, wrongCount };
}

export function openQuizPrizes(season: {
  grandPrizeCoins: number;
  prizeFirstCoins: number;
  prizeSecondCoins: number;
  prizeThirdCoins: number;
}): [number, number, number] {
  if (
    season.prizeFirstCoins > 0 ||
    season.prizeSecondCoins > 0 ||
    season.prizeThirdCoins > 0
  ) {
    return [season.prizeFirstCoins, season.prizeSecondCoins, season.prizeThirdCoins];
  }
  const g = Math.max(0, season.grandPrizeCoins);
  const first = Math.floor(g * 0.5);
  const second = Math.floor(g * 0.3);
  const third = g - first - second;
  return [first, second, third];
}

export function compareStandings(
  a: { points: number; wrongCount: number; lastCompletedAt: Date | string | null },
  b: { points: number; wrongCount: number; lastCompletedAt: Date | string | null },
): number {
  if (b.points !== a.points) return b.points - a.points;
  if (a.wrongCount !== b.wrongCount) return a.wrongCount - b.wrongCount;
  const at = a.lastCompletedAt ? new Date(a.lastCompletedAt).getTime() : Number.POSITIVE_INFINITY;
  const bt = b.lastCompletedAt ? new Date(b.lastCompletedAt).getTime() : Number.POSITIVE_INFINITY;
  return at - bt;
}

/** Standard 16-seed pairing: 1v16, 8v9, 4v13, 5v12, 2v15, 7v10, 3v14, 6v11 */
export function r16Pairings(fieldSize = KNOCKOUT_FIELD): Array<[number, number]> {
  const map: Record<number, Array<[number, number]>> = {
    8: [
      [1, 8],
      [4, 5],
      [2, 7],
      [3, 6],
    ],
    16: [
      [1, 16],
      [8, 9],
      [4, 13],
      [5, 12],
      [2, 15],
      [7, 10],
      [3, 14],
      [6, 11],
    ],
  };
  return map[fieldSize] ?? map[16];
}

export function normalizeMsisdn(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.startsWith('0') && digits.length === 11) {
    return `234${digits.slice(1)}`;
  }
  if (digits.startsWith('234')) return digits;
  return digits;
}

export function parseSmsCommand(text: string): SmsCommand {
  const raw = text.trim().replace(/\s+/g, ' ');
  const upper = raw.toUpperCase();
  if (!upper) return { type: 'UNKNOWN' };
  if (upper === 'HELP' || upper === '?' || upper === 'INFO') return { type: 'HELP' };
  if (upper === 'STOP' || upper === 'CANCEL' || upper === 'UNSUBSCRIBE') return { type: 'STOP' };
  if (upper === 'SCORE' || upper === 'POINTS') return { type: 'SCORE' };
  if (upper === 'YES' || upper === 'Y' || upper === 'CONFIRM' || upper === 'OK') {
    return { type: 'YES' };
  }
  if (upper === 'PLAY' || upper === 'PLAY OPEN' || upper === 'START') {
    return { type: 'PLAY', pack: TriviaPack.OPEN };
  }
  if (upper === 'PLAY FC' || upper === 'FC') {
    return { type: 'PLAY', pack: TriviaPack.FC };
  }
  const letter = upper.match(/^(A|B|C|D)$/);
  if (letter) {
    return { type: 'ANSWER', displayIndex: OPTION_LABELS.indexOf(letter[1] as (typeof OPTION_LABELS)[number]) };
  }
  const num = upper.match(/^([1-4])$/);
  if (num) {
    return { type: 'ANSWER', displayIndex: Number(num[1]) - 1 };
  }
  return { type: 'UNKNOWN' };
}

export function splitSms(text: string, limit = SMS_CHAR_LIMIT): string[] {
  if (text.length <= limit) return [text];
  const parts: string[] = [];
  let remaining = text;
  while (remaining.length > limit) {
    let cut = remaining.lastIndexOf('\n', limit);
    if (cut < limit * 0.4) cut = remaining.lastIndexOf(' ', limit);
    if (cut < limit * 0.4) cut = limit;
    parts.push(remaining.slice(0, cut).trim());
    remaining = remaining.slice(cut).trim();
  }
  if (remaining) parts.push(remaining);
  return parts;
}

export function formatQuestionSms(
  index: number,
  total: number,
  stem: string,
  options: string[],
): string {
  const lines = [
    `Q${index + 1}/${total}: ${stem}`,
    ...options.map((opt, i) => `${OPTION_LABELS[i]}) ${opt}`),
  ];
  return lines.join('\n');
}

export function helpText(): string {
  return [
    'Football Quiz.',
    'PLAY start today. PLAY FC for player trivia.',
    'A B C D (or 1-4) answer.',
    'SCORE totals. YES confirm airtime.',
    'STOP cancel charges (coins stay). HELP this message.',
  ].join(' ');
}

export function displayOptions(options: string[], optionOrder: number[]): string[] {
  return optionOrder.map((original) => options[original]);
}

export function parseStoredSmsReplies(value: unknown): { replies: string[]; at: string } | null {
  if (!value || typeof value !== 'object') return null;
  const rec = value as { replies?: unknown; at?: unknown };
  if (!Array.isArray(rec.replies) || rec.replies.some((r) => typeof r !== 'string') || typeof rec.at !== 'string') {
    return null;
  }
  return { replies: rec.replies as string[], at: rec.at };
}

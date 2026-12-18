import { TriviaPack } from '@prisma/client';
import {
  buildAnswerSlots,
  compareStandings,
  displayOptions,
  formatQuestionSms,
  gradeDisplayChoice,
  helpText,
  knockoutWindowForDay,
  normalizeMsisdn,
  openQuizPrizes,
  parseGeneratedQuestions,
  parseSmsCommand,
  pickRandomQuestionIds,
  r16Pairings,
  scoreSlots,
  shuffleIndices,
  splitSms,
  utcDateFromKey,
  watCalendarKey,
  watWeekBounds,
} from './trivia.helpers';

describe('trivia.helpers', () => {
  it('parses PLAY, answers, SCORE, HELP, STOP, YES', () => {
    expect(parseSmsCommand('play')).toEqual({ type: 'PLAY', pack: TriviaPack.OPEN });
    expect(parseSmsCommand('PLAY FC')).toEqual({ type: 'PLAY', pack: TriviaPack.FC });
    expect(parseSmsCommand('B')).toEqual({ type: 'ANSWER', displayIndex: 1 });
    expect(parseSmsCommand('3')).toEqual({ type: 'ANSWER', displayIndex: 2 });
    expect(parseSmsCommand('score')).toEqual({ type: 'SCORE' });
    expect(parseSmsCommand('HELP')).toEqual({ type: 'HELP' });
    expect(parseSmsCommand('STOP')).toEqual({ type: 'STOP' });
    expect(parseSmsCommand('YES')).toEqual({ type: 'YES' });
    expect(parseSmsCommand('xyz')).toEqual({ type: 'UNKNOWN' });
  });

  it('shuffles options per player but keeps the same order for the same seed', () => {
    const a = shuffleIndices(4, 'user-1:round:q1');
    const b = shuffleIndices(4, 'user-1:round:q1');
    const c = shuffleIndices(4, 'user-2:round:q1');
    expect(a).toEqual(b);
    expect(new Set(a)).toEqual(new Set([0, 1, 2, 3]));
    expect(a).not.toEqual(c);
  });

  it('grades a display choice once and ignores a second lock', () => {
    const slots = buildAnswerSlots(['q1'], 'u1', 'r1');
    const locked = gradeDisplayChoice(slots[0], 0, slots[0].optionOrder[0], new Date('2026-12-15T10:00:00Z'));
    expect(locked.correct).toBe(true);
    expect(locked.lockedAt).toBeTruthy();
    const again = gradeDisplayChoice(locked, 1, slots[0].optionOrder[0], new Date('2026-12-15T10:01:00Z'));
    expect(again.selectedOriginal).toBe(locked.selectedOriginal);
    expect(scoreSlots([locked])).toEqual({ score: 1, wrongCount: 0 });
  });

  it('splits long SMS instead of truncating', () => {
    const long = `${'x'.repeat(150)}\n${'y'.repeat(50)}`;
    const parts = splitSms(long, 160);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => p.length <= 160)).toBe(true);
    expect(parts.join('')).toContain('y');
  });

  it('formats one question with A–D labels', () => {
    const text = formatQuestionSms(0, 5, 'Who lifts the trophy?', ['Skipper', 'Keeper', 'Sub', 'Ref']);
    expect(text).toContain('Q1/5');
    expect(text).toContain('A) Skipper');
    expect(text).toContain('D) Ref');
  });

  it('splits open-quiz prizes 50/30/20 or uses published amounts', () => {
    expect(openQuizPrizes({ grandPrizeCoins: 1000, prizeFirstCoins: 0, prizeSecondCoins: 0, prizeThirdCoins: 0 })).toEqual([
      500, 300, 200,
    ]);
    expect(openQuizPrizes({ grandPrizeCoins: 1000, prizeFirstCoins: 400, prizeSecondCoins: 250, prizeThirdCoins: 100 })).toEqual([
      400, 250, 100,
    ]);
  });

  it('ranks by points, then fewer wrong, then earlier finish', () => {
    const rows = [
      { points: 10, wrongCount: 2, lastCompletedAt: '2026-12-15T12:00:00Z' },
      { points: 10, wrongCount: 1, lastCompletedAt: '2026-12-15T18:00:00Z' },
      { points: 12, wrongCount: 0, lastCompletedAt: '2026-12-15T20:00:00Z' },
    ];
    const sorted = [...rows].sort(compareStandings);
    expect(sorted[0].points).toBe(12);
    expect(sorted[1].wrongCount).toBe(1);
  });

  it('pairs a 16-player bracket 1v16 through 6v11', () => {
    expect(r16Pairings(16)[0]).toEqual([1, 16]);
    expect(r16Pairings(16)).toHaveLength(8);
  });

  it('normalizes Nigerian MSISDNs', () => {
    expect(normalizeMsisdn('08031234567')).toBe('2348031234567');
    expect(normalizeMsisdn('+234 803 123 4567')).toBe('2348031234567');
  });

  it('maps WAT calendar dates to UTC midnight keys', () => {
    const key = watCalendarKey(new Date('2026-12-15T23:30:00+01:00'));
    expect(key).toBe('2026-12-15');
    expect(utcDateFromKey(key).toISOString().startsWith('2026-12-15')).toBe(true);
  });

  it('uses an 18:00–23:59 WAT knockout window', () => {
    const { start, end } = knockoutWindowForDay(new Date('2026-12-15T00:00:00Z'));
    expect(start.toISOString()).toBe('2026-12-15T17:00:00.000Z');
    expect(end.toISOString()).toBe('2026-12-15T22:59:59.999Z');
  });

  it('lists HELP commands in one message', () => {
    expect(helpText()).toContain('PLAY');
    expect(helpText()).toContain('STOP');
    expect(helpText()).toContain('SCORE');
  });

  it('uses the WAT Monday–Sunday week', () => {
    const midweek = watWeekBounds(new Date('2026-12-15T10:00:00Z'));
    expect(midweek.start.toISOString().slice(0, 10)).toBe('2026-12-14');
    expect(midweek.end.toISOString().slice(0, 10)).toBe('2026-12-20');
    const nextMonday = watWeekBounds(new Date('2026-12-20T23:30:00Z'));
    expect(nextMonday.start.toISOString().slice(0, 10)).toBe('2026-12-21');
  });

  it('picks at random from questions that were not used this week', () => {
    const ids = pickRandomQuestionIds({
      pool: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
      count: 2,
      blockedIds: new Set(['a']),
      random: () => 0,
    });
    expect(ids).toHaveLength(2);
    expect(ids).not.toContain('a');
    expect(() =>
      pickRandomQuestionIds({
        pool: [{ id: 'a' }],
        count: 1,
        blockedIds: new Set(['a']),
      }),
    ).toThrow(/this week/);
  });

  it('reads the model question and its answer', () => {
    const parsed = parseGeneratedQuestions({
      choices: [
        {
          message: {
            content: JSON.stringify({
              questions: [
                {
                  stem: 'How many players start for one team?',
                  options: ['9', '10', '11', '12'],
                  correctIndex: 2,
                  explanation: 'A team starts with 11.',
                },
                {
                  stem: 'A hat-trick is three of these by one player.',
                  options: ['Saves', 'Goals', 'Corners', 'Cards'],
                  answer: 'Goals',
                },
                { stem: 'Too short', options: ['a', 'b', 'c', 'd'], correctIndex: 0 },
              ],
            }),
          },
        },
      ],
    });
    expect(parsed).toHaveLength(2);
    expect(parsed[0].correctIndex).toBe(2);
    expect(parsed[1].correctIndex).toBe(1);
  });

  it('displays options in shuffled order without exposing the original index', () => {
    expect(displayOptions(['a', 'b', 'c', 'd'], [3, 0, 1, 2])).toEqual(['d', 'a', 'b', 'c']);
  });
});

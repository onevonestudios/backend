import { MobilePrizePeriodKind, Platform } from '@prisma/client';
import {
  compareStandings,
  dayFromKey,
  daysInMonth,
  isMobilePlatform,
  monthDayRange,
  outcomeFor,
  passDaysRequired,
  periodBounds,
  periodCloseDueAt,
  periodStartFor,
  periodStartFromKey,
  planPayouts,
  pointsFor,
  presenceCutoff,
  standingDelta,
  todayLagos,
  fcMobileVasSmsInstruction,
  validatePrizeCoins,
} from './fc-mobile.helpers';

const { DAY, MONTH } = MobilePrizePeriodKind;

const standing = (
  userId: string,
  over: Partial<Parameters<typeof compareStandings>[0]> = {},
) => ({
  userId,
  points: 0,
  wins: 0,
  goalsFor: 0,
  goalsAgainst: 0,
  lastPointsAt: null as Date | null,
  ...over,
});

describe('fc-mobile.helpers', () => {
  it('cuts presence 15 seconds before now so a closed tab drops quickly', () => {
    const now = new Date('2026-12-17T07:00:00.000Z');
    expect(presenceCutoff(now).toISOString()).toBe('2026-12-17T06:59:45.000Z');
  });

  it('builds the airtime SMS instruction', () => {
    expect(fcMobileVasSmsInstruction()).toBe('SMS 1v1 to 2034');
  });

  it('treats only Android and iOS as mobile platforms', () => {
    expect(isMobilePlatform(Platform.ANDROID)).toBe(true);
    expect(isMobilePlatform(Platform.IOS)).toBe(true);
    expect(isMobilePlatform(Platform.PS5)).toBe(false);
    expect(isMobilePlatform(Platform.XBOX)).toBe(false);
    expect(isMobilePlatform(Platform.PC)).toBe(false);
  });

  it('uses the Africa/Lagos calendar day, not the UTC day', () => {
    // 23:30 UTC on Dec 14 is 00:30 on Dec 15 in Lagos.
    expect(todayLagos(new Date('2026-12-14T23:30:00Z')).toISOString()).toBe(
      '2026-12-15T00:00:00.000Z',
    );
    expect(todayLagos(new Date('2026-12-14T22:30:00Z')).toISOString()).toBe(
      '2026-12-14T00:00:00.000Z',
    );
  });

  it('runs a daily prize period from Lagos midnight to the next Lagos midnight', () => {
    const day = new Date('2026-12-17T00:00:00Z');
    expect(periodBounds(DAY, day)).toEqual({
      startsAt: new Date('2026-12-16T23:00:00Z'),
      endsAt: new Date('2026-12-17T23:00:00Z'),
    });
    expect(periodCloseDueAt(DAY, day, 24).toISOString()).toBe(
      '2026-12-18T23:00:00.000Z',
    );
  });

  it('runs a monthly prize period from the 1st to the 1st of next month, across year end', () => {
    const dec = new Date('2026-12-01T00:00:00Z');
    expect(periodStartFor(MONTH, new Date('2026-12-31T00:00:00Z'))).toEqual(
      dec,
    );
    expect(periodBounds(MONTH, dec)).toEqual({
      startsAt: new Date('2026-11-30T23:00:00Z'),
      endsAt: new Date('2026-12-31T23:00:00Z'),
    });
    expect(monthDayRange(dec)).toEqual({
      gte: dec,
      lt: new Date('2027-01-01T00:00:00Z'),
    });
  });

  it('maps date keys to their day or month and rejects malformed keys', () => {
    expect(dayFromKey('2026-12-17').toISOString()).toBe(
      '2026-12-17T00:00:00.000Z',
    );
    expect(periodStartFromKey(DAY, '2026-12-17').toISOString()).toBe(
      '2026-12-17T00:00:00.000Z',
    );
    expect(periodStartFromKey(MONTH, '2026-12-17').toISOString()).toBe(
      '2026-12-01T00:00:00.000Z',
    );
    expect(periodStartFromKey(MONTH, '2026-12').toISOString()).toBe(
      '2026-12-01T00:00:00.000Z',
    );
    expect(() => periodStartFromKey(DAY, '2026-12')).toThrow('YYYY-MM-DD');
    expect(() => dayFromKey('17/12/2026')).toThrow('YYYY-MM-DD');
    expect(() => dayFromKey('2026-13-45')).toThrow('YYYY-MM-DD');
  });

  it('caps the monthly pass-day requirement at the length of the month', () => {
    expect(daysInMonth(new Date('2027-02-01T00:00:00Z'))).toBe(28);
    expect(daysInMonth(new Date('2028-02-01T00:00:00Z'))).toBe(29);
    expect(passDaysRequired(20, new Date('2026-12-01T00:00:00Z'))).toBe(20);
    expect(passDaysRequired(30, new Date('2027-02-01T00:00:00Z'))).toBe(28);
  });

  it('scores 3 for a win, 1 for a draw, 0 for a loss', () => {
    expect(outcomeFor(2, 1)).toBe('W');
    expect(outcomeFor(1, 1)).toBe('D');
    expect(outcomeFor(0, 3)).toBe('L');
    expect(pointsFor('W')).toBe(3);
    expect(pointsFor('D')).toBe(1);
    expect(pointsFor('L')).toBe(0);
  });

  it('builds a standing delta and its exact reversal', () => {
    expect(standingDelta(3, 1)).toEqual({
      points: 3,
      played: 1,
      wins: 1,
      draws: 0,
      losses: 0,
      goalsFor: 3,
      goalsAgainst: 1,
    });
    expect(standingDelta(3, 1, -1)).toEqual({
      points: -3,
      played: -1,
      wins: -1,
      draws: 0,
      losses: 0,
      goalsFor: -3,
      goalsAgainst: -1,
    });
    expect(standingDelta(2, 2)).toMatchObject({ points: 1, draws: 1 });
  });

  it('ranks by points, wins, goal difference, goals scored, then who got there first', () => {
    const early = new Date('2026-12-15T10:00:00Z');
    const late = new Date('2026-12-16T10:00:00Z');
    const rows = [
      standing('d', {
        points: 6,
        wins: 2,
        goalsFor: 4,
        goalsAgainst: 2,
        lastPointsAt: late,
      }),
      standing('a', { points: 9, wins: 3 }),
      standing('c', {
        points: 6,
        wins: 2,
        goalsFor: 4,
        goalsAgainst: 2,
        lastPointsAt: early,
      }),
      standing('b', { points: 6, wins: 2, goalsFor: 6, goalsAgainst: 2 }),
      standing('e', { points: 6, wins: 1 }),
    ];
    expect(rows.sort(compareStandings).map((r) => r.userId)).toEqual([
      'a',
      'b',
      'c',
      'd',
      'e',
    ]);
  });

  it('accepts fixed prizes for 1 to 50 places that never increase down the table', () => {
    expect(() =>
      validatePrizeCoins(
        [5000, 3000, 2000, 1000, 1000, 500, 500, 500, 500, 500],
        'Daily prizes',
      ),
    ).not.toThrow();
    expect(() => validatePrizeCoins([0], 'Daily prizes')).not.toThrow();
    expect(() => validatePrizeCoins([], 'Daily prizes')).toThrow(
      'between 1 and 50',
    );
    expect(() =>
      validatePrizeCoins(new Array(51).fill(1), 'Daily prizes'),
    ).toThrow('between 1 and 50');
    expect(() => validatePrizeCoins([100, -1], 'Daily prizes')).toThrow(
      'whole coins',
    );
    expect(() => validatePrizeCoins([100, 1.5], 'Daily prizes')).toThrow(
      'whole coins',
    );
    expect(() => validatePrizeCoins([100, 200], 'Monthly prizes')).toThrow(
      'Monthly prizes amounts cannot increase',
    );
  });

  it('pays places only to qualified players, even when an unqualified player scores more', () => {
    const rows = [
      standing('top-unqualified', { points: 30, wins: 10 }),
      standing('q1', { points: 12, wins: 4 }),
      standing('q2', { points: 9, wins: 3 }),
      standing('q3', { points: 3, wins: 1 }),
      standing('q4', { points: 1 }),
    ];
    const qualified = new Set(['q1', 'q2', 'q3', 'q4']);
    expect(planPayouts(rows, qualified, [500, 300, 200])).toEqual([
      { userId: 'q1', place: 1, coins: 500 },
      { userId: 'q2', place: 2, coins: 300 },
      { userId: 'q3', place: 3, coins: 200 },
    ]);
  });

  it('leaves unfilled places unpaid and skips qualified players with no points', () => {
    const rows = [
      standing('q1', { points: 3, wins: 1 }),
      standing('q2', { points: 0 }),
    ];
    expect(planPayouts(rows, new Set(['q1', 'q2']), [500, 300, 200])).toEqual([
      { userId: 'q1', place: 1, coins: 500 },
    ]);
    expect(planPayouts(rows, new Set(), [500])).toEqual([]);
  });
});

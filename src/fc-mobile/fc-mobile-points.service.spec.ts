import { MobilePrizePeriodKind, MobilePrizeStatus } from '@prisma/client';
import { FcMobilePointsService } from './fc-mobile-points.service';
import { FcMobilePrizeService } from './fc-mobile-prize.service';
import { MatchResultConfirmedEvent } from '../common/events/match-result-confirmed.event';
import { DEFAULT_MOBILE_PLAY_CONFIG } from './fc-mobile.helpers';
import { approval, mobileFixture } from './fc-mobile-integrity.fixture';
import type { PrismaService } from '../database/prisma.service';
import type { FcMobileConfigService } from './fc-mobile-config.service';

const { DAY, MONTH } = MobilePrizePeriodKind;
// Paired Tuesday 15 Dec 2026, 11:00 Lagos.
const PAIRED_AT = new Date('2026-12-15T10:00:00Z');
const NOW = new Date('2026-12-15T10:20:00Z');
const DAY_START = new Date('2026-12-15T00:00:00Z');
const MONTH_START = new Date('2026-12-01T00:00:00Z');

function createHarness(pairedAt = PAIRED_AT, fixture = mobileFixture()) {
  const daily = new Map<string, ReturnType<typeof mobileFixture>>([
    [
      'm1',
      {
        ...fixture,
        pairedAt,
        awardedP1Score: null,
        awardedP2Score: null,
        awardedNoContest: false,
        pointsAwardedAt: null,
      },
    ],
  ]);
  type Period = { kind: MobilePrizePeriodKind; periodStart: Date };
  type Standing = Record<string, string | number | Date | null>;
  const standings = new Map<string, Standing>();
  const periods = new Map<
    string,
    Period & { id: string; status: MobilePrizeStatus }
  >();
  const key = (...parts: Array<string | Date>) =>
    parts.map((p) => (p instanceof Date ? p.toISOString() : p)).join(':');

  const prisma = {
    $queryRaw: jest.fn((_sql: unknown, id: string) =>
      periods.has(id) ? [periods.get(id)] : [],
    ),
    mobileDailyMatch: {
      findUnique: jest.fn(
        ({ where }: { where: { matchId: string } }) =>
          daily.get(where.matchId) ?? null,
      ),
      findUniqueOrThrow: jest.fn(({ where }: { where: { id: string } }) => ({
        ...[...daily.values()].find((d) => d.id === where.id),
      })),
      update: jest.fn(
        ({ where, data }: { where: { id: string }; data: object }) => {
          const row = [...daily.values()].find((d) => d.id === where.id)!;
          Object.assign(row, data);
          return row;
        },
      ),
    },
    mobilePrizePeriod: {
      upsert: jest.fn(({ where }: { where: { kind_periodStart: Period } }) => {
        const { kind, periodStart } = where.kind_periodStart;
        const k = key(kind, periodStart);
        if (!periods.has(k)) {
          periods.set(k, {
            id: k,
            kind,
            periodStart,
            status: MobilePrizeStatus.OPEN,
          });
        }
        return periods.get(k);
      }),
    },
    mobileStanding: {
      upsert: jest.fn(
        ({
          where,
          create,
          update,
        }: {
          where: { userId_kind_periodStart: Period & { userId: string } };
          create: Standing;
          update: Record<string, Date | { increment: number }>;
        }) => {
          const { userId, kind, periodStart } = where.userId_kind_periodStart;
          const k = key(userId, kind, periodStart);
          const row = standings.get(k);
          if (!row) {
            standings.set(k, { ...create });
            return;
          }
          for (const [field, value] of Object.entries(update)) {
            row[field] =
              value instanceof Date
                ? value
                : Number(row[field]) + value.increment;
          }
        },
      ),
    },
    $transaction: jest.fn((fn: (tx: unknown) => unknown): unknown =>
      fn(prisma),
    ),
  };
  const config = {
    get: jest.fn().mockResolvedValue(DEFAULT_MOBILE_PLAY_CONFIG),
  };
  const service = new FcMobilePointsService(
    prisma as unknown as PrismaService,
    config as unknown as FcMobileConfigService,
    {} as FcMobilePrizeService,
  );
  return {
    service,
    daily,
    correct: (p1: number, p2: number) => {
      daily.get('m1')!.match.result = {
        ...mobileFixture(p1, p2).match.result!,
        status: 'ADMIN_OVERRIDE',
        confirmedBy: 'admin',
      };
    },
    closePeriod: (kind: MobilePrizePeriodKind, start: Date) => {
      periods.get(key(kind, start))!.status = MobilePrizeStatus.CLOSED;
    },
    standing: (userId: string, kind: MobilePrizePeriodKind, start: Date) =>
      standings.get(key(userId, kind, start)),
  };
}

describe('FcMobilePointsService.recentMatches', () => {
  const findMany = jest.fn();
  const service = new FcMobilePointsService(
    { mobileDailyMatch: { findMany } } as unknown as PrismaService,
    {} as FcMobileConfigService,
    {} as FcMobilePrizeService,
  );
  const match = {
    matchId: 'm1',
    player1Id: 'a',
    pairedAt: new Date('2026-12-15T23:30:00Z'),
    awardedP1Score: 3,
    awardedP2Score: 0,
    match: {
      player1: { profile: null },
      player2: { profile: { displayName: ' Ace ' } },
    },
  };

  it('limits results to the player’s five most recent scored mobile matches', async () => {
    findMany.mockResolvedValueOnce([]);
    await expect(service.recentMatches('a')).resolves.toEqual([]);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 5,
        orderBy: [{ pairedAt: 'desc' }, { id: 'desc' }],
        where: {
          OR: [{ player1Id: 'a' }, { player2Id: 'a' }],
          pointsAwardedAt: { not: null },
          awardedNoContest: false,
          awardedP1Score: { not: null },
          awardedP2Score: { not: null },
        },
      }),
    );
  });

  it('uses the Lagos pairing day and the correct opponent, score and points for either side', async () => {
    findMany.mockResolvedValueOnce([match]).mockResolvedValueOnce([match]);
    await expect(service.recentMatches('a')).resolves.toEqual([
      {
        matchId: 'm1',
        day: '2026-12-16',
        opponent: 'Ace',
        goalsFor: 3,
        goalsAgainst: 0,
        points: 3,
      },
    ]);
    await expect(service.recentMatches('b')).resolves.toEqual([
      {
        matchId: 'm1',
        day: '2026-12-16',
        opponent: 'Opponent',
        goalsFor: 0,
        goalsAgainst: 3,
        points: 0,
      },
    ]);
  });

  it('includes scoreless draws but never turns an incomplete score into a draw', async () => {
    findMany.mockResolvedValueOnce([
      { ...match, awardedP1Score: 0 },
      { ...match, awardedP1Score: null },
    ]);
    await expect(service.recentMatches('a')).resolves.toEqual([
      expect.objectContaining({ points: 1, goalsFor: 0, goalsAgainst: 0 }),
    ]);
  });

  it('does not report an empty history when the query fails', async () => {
    findMany.mockRejectedValueOnce(new Error('Unavailable'));
    await expect(service.recentMatches('a')).rejects.toThrow('Unavailable');
  });
});

describe('FcMobilePointsService', () => {
  it('holds pilot points until a human approves the current result', async () => {
    const fixture = mobileFixture();
    const room = fixture.match.matchRoom!;
    room.mobileStreamEvidence = {};
    const { service, standing } = createHarness(PAIRED_AT, fixture);
    await expect(service.award('m1', 2, 1, false)).resolves.toBe('held');
    room.review = { ...approval, reviewerId: null };
    await expect(service.award('m1', 2, 1, false)).resolves.toBe('held');
    room.review = approval;
    await expect(service.award('m1', 2, 1, false)).resolves.toBe('held');
    expect(standing('p1', DAY, DAY_START)).toBeUndefined();
    fixture.match.result!.confirmedBy = 'admin';
    await expect(service.award('m1', 2, 1, false)).resolves.toBe('awarded');
    expect(standing('p1', MONTH, MONTH_START)?.points).toBe(3);
  });

  it('ignores stale or disputed events without undoing a valid award', async () => {
    const fixture = mobileFixture();
    const { service, standing } = createHarness(PAIRED_AT, fixture);
    await service.award('m1', 2, 1, false);
    await expect(service.award('m1', 0, 1, false)).resolves.toBe('held');
    fixture.match.result!.dispute = { status: 'PENDING', resolvedBy: null };
    await expect(service.award('m1', 2, 1, false)).resolves.toBe('held');
    expect(standing('p1', DAY, DAY_START)?.points).toBe(3);
  });

  it('ignores matches that are not FC Mobile daily matches', async () => {
    const { service } = createHarness();
    await expect(
      service.award('console-match', 2, 0, false, NOW),
    ).resolves.toBe('not_mobile');
  });

  it('adds a win to both today and this month, and records the award on the match', async () => {
    const { service, standing, daily } = createHarness();
    await expect(service.award('m1', 2, 1, false, NOW)).resolves.toBe(
      'awarded',
    );
    for (const [kind, start] of [
      [DAY, DAY_START],
      [MONTH, MONTH_START],
    ] as const) {
      expect(standing('p1', kind, start)).toMatchObject({
        points: 3,
        played: 1,
        wins: 1,
        goalsFor: 2,
        goalsAgainst: 1,
        lastPointsAt: NOW,
      });
      expect(standing('p2', kind, start)).toMatchObject({
        points: 0,
        played: 1,
        losses: 1,
        lastPointsAt: null,
      });
    }
    expect(daily.get('m1')).toMatchObject({
      awardedP1Score: 2,
      awardedP2Score: 1,
      pointsAwardedAt: NOW,
    });
  });

  it('adds 1 point each for a draw', async () => {
    const { service, standing } = createHarness(PAIRED_AT, mobileFixture(1, 1));
    await service.award('m1', 1, 1, false, NOW);
    expect(standing('p1', DAY, DAY_START)).toMatchObject({
      points: 1,
      draws: 1,
    });
    expect(standing('p2', MONTH, MONTH_START)).toMatchObject({
      points: 1,
      draws: 1,
    });
  });

  it('is idempotent when the same result is confirmed twice', async () => {
    const { service, standing } = createHarness();
    await service.award('m1', 2, 1, false, NOW);
    await expect(service.award('m1', 2, 1, false, NOW)).resolves.toBe(
      'unchanged',
    );
    expect(standing('p1', DAY, DAY_START)).toMatchObject({
      points: 3,
      played: 1,
    });
    expect(standing('p1', MONTH, MONTH_START)).toMatchObject({
      points: 3,
      played: 1,
    });
  });

  it('counts a match on the day it was paired, even when confirmed after midnight', async () => {
    // Paired 23:55 Lagos on 31 Dec, confirmed 00:10 Lagos on 1 Jan.
    const { service, standing } = createHarness(
      new Date('2026-12-31T22:55:00Z'),
      mobileFixture(1, 0),
    );
    await service.award('m1', 1, 0, false, new Date('2026-12-31T23:10:00Z'));
    expect(standing('p1', DAY, new Date('2026-12-31T00:00:00Z'))).toMatchObject(
      { points: 3 },
    );
    expect(standing('p1', MONTH, MONTH_START)).toMatchObject({ points: 3 });
    expect(
      standing('p1', DAY, new Date('2027-01-01T00:00:00Z')),
    ).toBeUndefined();
    expect(
      standing('p1', MONTH, new Date('2027-01-01T00:00:00Z')),
    ).toBeUndefined();
  });

  it('reverses the old result when a dispute corrects the score', async () => {
    const { service, standing, correct } = createHarness();
    await service.award('m1', 2, 1, false, NOW);
    correct(0, 2);
    await service.award('m1', 0, 2, false, new Date('2026-12-15T18:00:00Z'));
    expect(standing('p1', DAY, DAY_START)).toMatchObject({
      points: 0,
      played: 1,
      wins: 0,
      losses: 1,
      goalsFor: 0,
      goalsAgainst: 2,
    });
    expect(standing('p2', MONTH, MONTH_START)).toMatchObject({
      points: 3,
      played: 1,
      wins: 1,
      losses: 0,
    });
  });

  it('counts a no-show forfeit as a win and a mutual forfeit as no contest', async () => {
    const noShow = mobileFixture(3, 0);
    noShow.match.result!.status = 'FORFEIT';
    noShow.match.matchRoom!.forfeitType = 'OPPONENT_NO_SHOW';
    noShow.match.matchRoom!.forfeitWinnerId = 'p1';
    const win = createHarness(PAIRED_AT, noShow);
    await win.service.onResultConfirmed(
      new MatchResultConfirmedEvent(
        'm1',
        'l',
        's',
        'p1',
        'p2',
        3,
        0,
        'p1',
        false,
        {
          kind: 'opponent_no_show',
          winnerId: 'p1',
        },
      ),
    );
    expect(win.standing('p1', DAY, DAY_START)).toMatchObject({
      points: 3,
      wins: 1,
    });

    const noContest = mobileFixture(0, 0);
    noContest.match.result!.status = 'FORFEIT';
    noContest.match.matchRoom!.forfeitType = 'MUTUAL_NO_SHOW';
    const mutual = createHarness(PAIRED_AT, noContest);
    await mutual.service.onResultConfirmed(
      new MatchResultConfirmedEvent(
        'm1',
        'l',
        's',
        'p1',
        'p2',
        0,
        0,
        'p1',
        false,
        {
          kind: 'mutual',
        },
      ),
    );
    expect(mutual.standing('p1', DAY, DAY_START)).toBeUndefined();
    expect(mutual.daily.get('m1')).toMatchObject({
      awardedNoContest: true,
      pointsAwardedAt: expect.any(Date) as Date,
    });
  });

  it('keeps a closed day frozen but still corrects the open month', async () => {
    const { service, standing, closePeriod, correct } = createHarness();
    await service.award('m1', 2, 1, false, NOW);
    closePeriod(DAY, DAY_START);
    correct(0, 3);
    await expect(service.award('m1', 0, 3, false, NOW)).resolves.toBe(
      'awarded',
    );
    expect(standing('p1', DAY, DAY_START)).toMatchObject({ points: 3 });
    expect(standing('p1', MONTH, MONTH_START)).toMatchObject({
      points: 0,
      losses: 1,
    });
    expect(standing('p2', MONTH, MONTH_START)).toMatchObject({
      points: 3,
      wins: 1,
    });
  });

  it('changes nothing once both the day and the month are closed', async () => {
    const { service, standing, closePeriod, daily, correct } = createHarness();
    await service.award('m1', 2, 1, false, NOW);
    closePeriod(DAY, DAY_START);
    closePeriod(MONTH, MONTH_START);
    correct(0, 3);
    await expect(service.award('m1', 0, 3, false, NOW)).resolves.toBe(
      'period_closed',
    );
    expect(standing('p1', MONTH, MONTH_START)).toMatchObject({ points: 3 });
    expect(daily.get('m1')).toMatchObject({
      awardedP1Score: 2,
      awardedP2Score: 1,
    });
  });
});

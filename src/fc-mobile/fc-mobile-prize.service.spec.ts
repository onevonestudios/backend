import { BadRequestException } from '@nestjs/common';
import {
  AuditAction,
  CoinCompetitionType,
  MobilePrizePeriodKind,
  MobilePrizeStatus,
} from '@prisma/client';
import { FcMobilePrizeService } from './fc-mobile-prize.service';
import type { CoinService } from '../coins/coin.service';
import type { PrismaService } from '../database/prisma.service';
import type { FcMobileConfigService } from './fc-mobile-config.service';
import { approval, mobileFixture } from './fc-mobile-integrity.fixture';
import {
  DEFAULT_MOBILE_PLAY_CONFIG,
  MobilePlayConfigValues,
} from './fc-mobile.helpers';

const { DAY, MONTH } = MobilePrizePeriodKind;
const DAY_START = new Date('2026-12-15T00:00:00Z');
const MONTH_START = new Date('2026-12-01T00:00:00Z');
// Lagos midnight after 15 Dec is 23:00 UTC; the 24h grace ends a day later.
const AFTER_DAY = new Date('2026-12-15T23:30:00Z');
const AFTER_DAY_CUTOFF = new Date('2026-12-16T23:30:00Z');
const AFTER_MONTH = new Date('2027-01-01T01:00:00Z');

const row = (
  userId: string,
  points: number,
  wins = Math.floor(points / 3),
) => ({
  userId,
  points,
  wins,
  draws: points - wins * 3,
  losses: 0,
  played: points - wins * 2,
  goalsFor: wins,
  goalsAgainst: 0,
  lastPointsAt: null,
});

// Supply the matching ledger: 1-0 wins and scoreless draws vs non-pass holders.
function ledger(rows: ReturnType<typeof row>[]) {
  const standings = [...rows];
  const matches: ReturnType<typeof mobileFixture>[] = [];
  for (const player of rows) {
    for (let i = 0; i < player.played; i++) {
      const win = i < player.wins;
      const opponent = `guest-${matches.length}`;
      const dm = mobileFixture(win ? 1 : 0, 0);
      dm.matchId = `match-${matches.length}`;
      dm.player1Id = dm.match.player1Id = player.userId;
      dm.player2Id = dm.match.player2Id = opponent;
      matches.push(dm);
      standings.push(
        win
          ? { ...row(opponent, 0), losses: 1, played: 1, goalsAgainst: 1 }
          : row(opponent, 1),
      );
    }
  }
  return { standings, matches };
}

function createHarness(
  opts: {
    kind?: MobilePrizePeriodKind;
    standings?: ReturnType<typeof row>[];
    /** userId → pass days in the period. */
    passDays?: Record<string, number>;
    config?: Partial<MobilePlayConfigValues>;
  } = {},
) {
  const kind = opts.kind ?? DAY;
  const period = {
    id: 'period-1',
    kind,
    periodStart: kind === DAY ? DAY_START : MONTH_START,
    status: MobilePrizeStatus.OPEN as MobilePrizeStatus,
    prizePoolCoins: 0,
    payouts: null,
    closedAt: null,
  };
  const passDays = Object.entries(opts.passDays ?? {});
  const { standings, matches } = ledger(opts.standings ?? []);
  const audits: { action: AuditAction }[] = [];
  const prisma = {
    $queryRaw: jest.fn(() => []),
    mobilePrizePeriod: {
      findUnique: jest.fn(() => ({ ...period })),
      findUniqueOrThrow: jest.fn(() => ({ ...period })),
      findMany: jest.fn(() =>
        period.status === MobilePrizeStatus.OPEN ? [{ ...period }] : [],
      ),
      update: jest.fn(({ data }: { data: object }) =>
        Object.assign(period, data),
      ),
    },
    mobileStanding: { findMany: jest.fn(() => standings) },
    mobileDailyMatch: { findMany: jest.fn(() => matches) },
    user: { findMany: jest.fn(() => []) },
    mobileDayPass: {
      findMany: jest.fn(() => passDays.map(([userId]) => ({ userId }))),
      groupBy: jest.fn(() =>
        passDays.map(([userId, days]) => ({ userId, _count: { _all: days } })),
      ),
    },
    auditLog: {
      create: jest.fn(({ data }: { data: { action: AuditAction } }) =>
        audits.push(data),
      ),
    },
    $transaction: jest.fn((fn: (tx: unknown) => unknown): unknown =>
      fn(prisma),
    ),
  };
  const coins = {
    ensurePrizeCovered: jest.fn(() => undefined),
    creditPrize: jest.fn(() => ({ balanceCoins: 0, postingId: 'p' })),
    releaseSurplus: jest.fn(() => ({ surplusCoins: 0, postingId: null })),
  };
  const config = {
    get: jest.fn(() => ({
      ...DEFAULT_MOBILE_PLAY_CONFIG,
      ...opts.config,
    })),
  };
  const service = new FcMobilePrizeService(
    prisma as unknown as PrismaService,
    coins as unknown as CoinService,
    config as unknown as FcMobileConfigService,
  );
  return { service, coins, period, audits, matches, standings, prisma };
}

describe('FcMobilePrizeService', () => {
  it.each([DAY, MONTH])(
    'holds %s manual and cron payouts until review and score reconciliation',
    async (kind) => {
      const { service, period, coins, matches, prisma } = createHarness({
        kind,
        standings: [row('a', 3)],
        passDays: { a: 31 },
      });
      const dm = matches[0];
      const room = dm.match.matchRoom!;
      const result = dm.match.result!;
      room.mobileStreamEvidence = {};
      room.review = { ...approval, decision: 'INFO_REQUESTED' };
      result.dispute = { status: 'PENDING', resolvedBy: null };
      const now = new Date('2027-01-03T00:00:00Z');
      const close = () => service.closePeriod(period.id, 'admin', now);
      expect(await service.adminSummary(period.id)).toMatchObject({
        pendingDisputes: 1,
        integrity: {
          blocked: true,
          blockers: [{ matchId: dm.matchId, reason: 'DISPUTED' }],
        },
      });
      await expect(close()).rejects.toThrow('blocked');
      expect(await service.closeDuePeriods(now)).toBe(0);
      result.dispute = null;
      await expect(close()).rejects.toThrow('blocked');
      room.review = null;
      await expect(close()).rejects.toThrow('blocked');
      room.review = approval;
      result.confirmedBy = 'admin';
      dm.awardedP1Score = 2;
      await expect(close()).rejects.toThrow('blocked');
      dm.awardedP1Score = 1;
      dm.pointsAwardedAt = null;
      await expect(close()).rejects.toThrow('blocked');
      expect(period.status).toBe('OPEN');
      expect(coins.ensurePrizeCovered).not.toHaveBeenCalled();
      expect(coins.releaseSurplus).not.toHaveBeenCalled();
      expect(coins.creditPrize).not.toHaveBeenCalled();
      dm.pointsAwardedAt = now;
      expect(await service.closeDuePeriods(now)).toBe(1);
      expect(coins.creditPrize).toHaveBeenCalledTimes(1);
      expect(prisma.mobileDailyMatch.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            pairedAt:
              kind === DAY
                ? {
                    gte: new Date('2026-12-14T23:00:00Z'),
                    lt: new Date('2026-12-15T23:00:00Z'),
                  }
                : {
                    gte: new Date('2026-11-30T23:00:00Z'),
                    lt: new Date('2026-12-31T23:00:00Z'),
                  },
          },
        }),
      );
    },
  );

  it('blocks orphan standings and missing matches before funding', async () => {
    const { service, period, coins, matches } = createHarness({
      standings: [row('a', 3)],
    });
    matches.length = 0;
    expect(
      (await service.adminSummary(period.id)).integrity?.mismatchedUserIds,
    ).toContain('a');
    await expect(
      service.closePeriod(period.id, 'admin', AFTER_DAY),
    ).rejects.toThrow('blocked');
    expect(coins.ensurePrizeCovered).not.toHaveBeenCalled();
  });

  it('pays the fixed daily prizes to the top 10 pass holders, funded by the house', async () => {
    const standings = [
      row('no-pass', 30, 10),
      ...Array.from({ length: 12 }, (_, i) => row(`p${i + 1}`, 24 - i)),
    ];
    const passDays = Object.fromEntries(
      standings.filter((s) => s.userId !== 'no-pass').map((s) => [s.userId, 1]),
    );
    const { service, coins, period, audits } = createHarness({
      standings,
      passDays,
    });

    const result = await service.closePeriod('period-1', 'admin-1', AFTER_DAY);

    const prizes = DEFAULT_MOBILE_PLAY_CONFIG.dailyPrizeCoins;
    expect(result.payouts).toEqual(
      prizes.map((coins, i) => ({ userId: `p${i + 1}`, place: i + 1, coins })),
    );
    const total = prizes.reduce((a, b) => a + b, 0);
    const competition = {
      competitionType: CoinCompetitionType.MOBILE_DAY,
      competitionId: 'period-1',
    };
    expect(coins.ensurePrizeCovered).toHaveBeenCalledWith(
      competition,
      total,
      expect.anything(),
    );
    expect(coins.creditPrize).toHaveBeenCalledTimes(10);
    expect(coins.creditPrize).toHaveBeenCalledWith(
      'p1',
      5000,
      competition,
      expect.objectContaining({
        referenceType: 'MobileDailyPrize',
        referenceId: 'period-1:1',
      }),
      expect.anything(),
    );
    expect(coins.creditPrize).not.toHaveBeenCalledWith(
      'no-pass',
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
    expect(period).toMatchObject({
      status: MobilePrizeStatus.CLOSED,
      prizePoolCoins: total,
      closedAt: AFTER_DAY,
    });
    expect(
      audits.filter((a) => a.action === AuditAction.FC_MOBILE_PRIZE_PAID),
    ).toHaveLength(10);
    expect(
      audits.find((a) => a.action === AuditAction.FC_MOBILE_PERIOD_CLOSED),
    ).toMatchObject({ actorId: 'admin-1' });
  });

  it('uses the number of places and amounts the admin configured', async () => {
    const { service } = createHarness({
      standings: [row('a', 9), row('b', 6), row('c', 3)],
      passDays: { a: 1, b: 1, c: 1 },
      config: { dailyPrizeCoins: [700, 300] },
    });
    const result = await service.closePeriod('period-1', null, AFTER_DAY);
    expect(result.payouts).toEqual([
      { userId: 'a', place: 1, coins: 700 },
      { userId: 'b', place: 2, coins: 300 },
    ]);
  });

  it('pays the monthly grand prize only to players with enough pass days', async () => {
    const { service, coins } = createHarness({
      kind: MONTH,
      standings: [row('casual', 60, 20), row('regular', 40), row('loyal', 30)],
      passDays: { casual: 19, regular: 20, loyal: 31 },
    });
    const result = await service.closePeriod('period-1', null, AFTER_MONTH);
    expect(result.payouts).toEqual([
      { userId: 'regular', place: 1, coins: 100_000 },
      { userId: 'loyal', place: 2, coins: 50_000 },
    ]);
    expect(coins.creditPrize).toHaveBeenCalledWith(
      'regular',
      100_000,
      {
        competitionType: CoinCompetitionType.MOBILE_MONTH,
        competitionId: 'period-1',
      },
      expect.objectContaining({ referenceType: 'MobileMonthlyPrize' }),
      expect.anything(),
    );
  });

  it('refuses to close a day or month before it ends', async () => {
    const day = createHarness();
    await expect(
      day.service.closePeriod(
        'period-1',
        'admin-1',
        new Date('2026-12-15T22:59:00Z'),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    const month = createHarness({ kind: MONTH });
    await expect(
      month.service.closePeriod(
        'period-1',
        'admin-1',
        new Date('2026-12-31T22:00:00Z'),
      ),
    ).rejects.toThrow('month');
    expect(month.coins.creditPrize).not.toHaveBeenCalled();
  });

  it('closes only once', async () => {
    const { service, coins } = createHarness({
      standings: [row('a', 3)],
      passDays: { a: 1 },
    });
    await service.closePeriod('period-1', 'admin-1', AFTER_DAY);
    const again = await service.closePeriod('period-1', 'admin-1', AFTER_DAY);
    expect(again.alreadyClosed).toBe(true);
    expect(coins.creditPrize).toHaveBeenCalledTimes(1);
  });

  it('pays nothing when nobody qualified scored points', async () => {
    const { service, coins, period } = createHarness({
      standings: [row('a', 0)],
      passDays: { a: 1 },
    });
    const result = await service.closePeriod('period-1', null, AFTER_DAY);
    expect(result.payouts).toEqual([]);
    expect(coins.creditPrize).not.toHaveBeenCalled();
    expect(period.prizePoolCoins).toBe(0);
  });

  it('auto-closes only after the cut-off, with the winner as the audit actor', async () => {
    const { service, period, audits } = createHarness({
      standings: [row('a', 3)],
      passDays: { a: 1 },
    });
    await expect(service.closeDuePeriods(AFTER_DAY)).resolves.toBe(0);
    expect(period.status).toBe(MobilePrizeStatus.OPEN);

    await expect(service.closeDuePeriods(AFTER_DAY_CUTOFF)).resolves.toBe(1);
    expect(period.status).toBe(MobilePrizeStatus.CLOSED);
    expect(audits[0]).toMatchObject({
      actorId: 'a',
      details: { closedBy: 'SYSTEM' },
    });
    expect(
      audits.some((a) => a.action === AuditAction.FC_MOBILE_PERIOD_CLOSED),
    ).toBe(false);
  });
});

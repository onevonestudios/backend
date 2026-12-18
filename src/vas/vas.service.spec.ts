import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { VasSubscriptionStatus, VasSeasonStatus } from '@prisma/client';
import { VasService } from './vas.service';

describe('VasService', () => {
  const season = {
    id: 'season-1',
    dailyEntryCoins: 30,
    grandPrizeCoins: 500,
    qualifierDays: 7,
    status: VasSeasonStatus.OPEN,
  };
  const sub = {
    id: 'sub-1',
    userId: 'user-1',
    vasSeasonId: 'season-1',
    status: VasSubscriptionStatus.ACTIVE,
    season,
  };

  const deps = () => {
    const charges: Array<Record<string, unknown>> = [];
    const prisma: any = {
      vasSeason: {
        findUnique: jest.fn().mockResolvedValue(season),
        create: jest.fn().mockResolvedValue(season),
        findMany: jest.fn().mockResolvedValue([season]),
      },
      vasSubscription: {
        findUnique: jest.fn().mockResolvedValue(sub),
        upsert: jest.fn(),
        update: jest.fn(),
      },
      vasCharge: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const row = { id: 'ch-1', ...data };
          charges.push(row);
          return row;
        }),
        groupBy: jest.fn().mockResolvedValue([]),
      },
      $transaction: jest.fn(async (fn: (tx: any) => Promise<unknown>) => fn(prisma)),
    };
    const coins = {
      coinsFromSettledKobo: jest.fn((k: number) => Math.floor(k / 100)),
      mint: jest.fn().mockResolvedValue({ balanceCoins: 30, postingId: 'p1' }),
      debitEntry: jest.fn().mockResolvedValue({ balanceCoins: 0, postingId: 'p2' }),
      ensurePrizeCovered: jest.fn(),
    };
    const config = { get: jest.fn().mockReturnValue('secret') };
    const service = new VasService(prisma, coins as never, config as never);
    return { service, prisma, coins, charges };
  };

  it('mints the net share and debits the daily entry when mint covers it', async () => {
    const { service, coins, charges } = deps();
    const result = await service.confirmCharge({
      secret: 'secret',
      userId: 'user-1',
      vasSeasonId: 'season-1',
      billedKobo: 10000,
      netShareKobo: 3000,
      aggregatorRef: 'agg-1',
      day: new Date('2026-12-14T10:00:00.000Z'),
    });
    expect(coins.mint).toHaveBeenCalledWith(
      'user-1',
      30,
      expect.objectContaining({ referenceId: 'agg-1' }),
      expect.anything(),
    );
    expect(coins.debitEntry).toHaveBeenCalled();
    expect(result.qualified).toBe(true);
    expect(result.entryDebited).toBe(true);
    expect(charges[0].mintedCoins).toBe(30);
  });

  it('does not debit or qualify when the mint is smaller than the daily entry', async () => {
    const { service, coins } = deps();
    coins.coinsFromSettledKobo.mockReturnValue(10);
    const result = await service.confirmCharge({
      secret: 'secret',
      userId: 'user-1',
      vasSeasonId: 'season-1',
      billedKobo: 10000,
      netShareKobo: 1000,
      aggregatorRef: 'agg-2',
      day: new Date('2026-12-14T10:00:00.000Z'),
    });
    expect(coins.mint).toHaveBeenCalledWith('user-1', 10, expect.anything(), expect.anything());
    expect(coins.debitEntry).not.toHaveBeenCalled();
    expect(result.qualified).toBe(false);
    expect(result.entryDebited).toBe(false);
  });

  it('rejects a bad aggregator secret', async () => {
    const { service } = deps();
    await expect(
      service.confirmCharge({
        secret: 'nope',
        userId: 'user-1',
        vasSeasonId: 'season-1',
        billedKobo: 100,
        netShareKobo: 100,
        aggregatorRef: 'agg-3',
        day: new Date(),
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a charge without an active subscription', async () => {
    const { service, prisma } = deps();
    prisma.vasSubscription.findUnique.mockResolvedValue(null);
    await expect(
      service.confirmCharge({
        secret: 'secret',
        userId: 'user-1',
        vasSeasonId: 'season-1',
        billedKobo: 100,
        netShareKobo: 100,
        aggregatorRef: 'agg-4',
        day: new Date(),
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

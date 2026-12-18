import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { MobilePrizePeriodKind, Platform, Prisma } from '@prisma/client';
import { FcMobileAccessService } from './fc-mobile-access.service';
import {
  DEFAULT_MOBILE_PLAY_CONFIG,
  FC_MOBILE_GAME_VERSION,
} from './fc-mobile.helpers';

const NOW = new Date('2026-12-15T10:00:00Z');
const TODAY = new Date('2026-12-15T00:00:00Z');
const MONTH_START = new Date('2026-12-01T00:00:00Z');

function uniqueViolation() {
  return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: 'test',
  });
}

function createHarness(
  opts: { linked?: boolean; balance?: number; phone?: string | null } = {},
) {
  const links: any[] =
    opts.linked === false
      ? []
      : [
          {
            userId: 'u1',
            platform: Platform.ANDROID,
            platformId: 'Ace10',
            gameVersion: FC_MOBILE_GAME_VERSION,
            updatedAt: NOW,
          },
        ];
  const passes: any[] = [];
  const standings: any[] = [];
  const users: Array<{
    id: string;
    phone: string | null;
    fcMobileLastSeenAt: Date | null;
    displayName?: string;
  }> = [
    {
      id: 'u1',
      phone: opts.phone === undefined ? '2348031234567' : opts.phone,
      fcMobileLastSeenAt: NOW,
      displayName: 'Ace10',
    },
    {
      id: 'u2',
      phone: '2348090001111',
      fcMobileLastSeenAt: NOW,
      displayName: 'Boss9',
    },
  ];
  let balance = opts.balance ?? 1000;
  let seq = 1;

  const prisma: any = {
    user: {
      count: jest.fn(async ({ where }: any) => {
        const cutoff: Date | undefined = where?.fcMobileLastSeenAt?.gte;
        if (!cutoff) return users.filter((u) => u.fcMobileLastSeenAt).length;
        return users.filter(
          (u) =>
            u.fcMobileLastSeenAt &&
            u.fcMobileLastSeenAt.getTime() >= cutoff.getTime(),
        ).length;
      }),
      findUnique: jest.fn(
        async ({ where }: any) => users.find((u) => u.id === where.id) ?? null,
      ),
      findFirst: jest.fn(async ({ where }: any) => {
        return (
          users.find((u) => {
            if (where.phone && u.phone !== where.phone) return false;
            if (where.id?.not && u.id === where.id.not) return false;
            return true;
          }) ?? null
        );
      }),
      update: jest.fn(async ({ where, data }: any) =>
        Object.assign(users.find((u) => u.id === where.id) ?? {}, data),
      ),
    },
    gamingPlatformLink: {
      findFirst: jest.fn(
        async ({ where }: any) =>
          links.find(
            (l) =>
              l.userId === where.userId &&
              where.platform.in.includes(l.platform),
          ) ?? null,
      ),
      deleteMany: jest.fn(({ where }: any) => {
        for (const link of [...links]) {
          if (
            link.userId === where.userId &&
            link.gameVersion === where.gameVersion &&
            where.platform.in.includes(link.platform)
          ) {
            links.splice(links.indexOf(link), 1);
          }
        }
      }),
      upsert: jest.fn(({ create, update }: any) => {
        const link = links.find(
          (l) =>
            l.userId === create.userId &&
            l.platform === create.platform &&
            l.gameVersion === create.gameVersion,
        );
        if (link) Object.assign(link, update);
        else links.push(create);
      }),
    },
    profile: {
      update: jest.fn(async ({ where, data }: any) => {
        const u = users.find((row) => row.id === where.userId);
        if (u) u.displayName = data.displayName;
        return { userId: where.userId, ...data };
      }),
    },
    oAuthAccount: { count: jest.fn(async () => 1) },
    mobileQueueEntry: {
      count: jest.fn(async () => 0),
    },
    mobileDayPass: {
      count: jest.fn(
        async ({ where }: any) =>
          passes.filter(
            (p) =>
              p.userId === where.userId &&
              p.day >= where.day.gte &&
              p.day < where.day.lt,
          ).length,
      ),
      findUnique: jest.fn(
        async ({ where }: any) =>
          passes.find(
            (p) =>
              p.userId === where.userId_day.userId &&
              p.day.getTime() === where.userId_day.day.getTime(),
          ) ?? null,
      ),
      create: jest.fn(async ({ data }: any) => {
        if (
          passes.some(
            (p) =>
              p.userId === data.userId &&
              p.day.getTime() === data.day.getTime(),
          )
        ) {
          throw uniqueViolation();
        }
        const row = { id: `pass-${seq++}`, ...data };
        passes.push(row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: any) =>
        Object.assign(
          passes.find((p) => p.id === where.id),
          data,
        ),
      ),
    },
    mobileStanding: {
      findMany: jest.fn(async ({ where }: any) =>
        standings.filter(
          (row) =>
            row.userId === where.userId &&
            where.OR.some(
              (o: any) =>
                o.kind === row.kind &&
                o.periodStart.getTime() === row.periodStart.getTime(),
            ),
        ),
      ),
    },
    $transaction: jest.fn(async (arg: any) => {
      if (Array.isArray(arg)) return arg;
      const snapshot = {
        passes: passes.length,
        balance,
      };
      try {
        return await arg(prisma);
      } catch (err) {
        passes.length = snapshot.passes;
        balance = snapshot.balance;
        throw err;
      }
    }),
  };

  const debit = (coins: number) => {
    if (balance < coins)
      throw new BadRequestException('Insufficient coin balance');
    balance -= coins;
    return { balanceCoins: balance, postingId: `posting-${seq++}` };
  };
  const coins: any = {
    debitToHouse: jest.fn(async (_u: string, c: number) => debit(c)),
    getUserBalance: jest.fn(async () => balance),
  };
  const config: any = {
    get: jest.fn(async () => ({ ...DEFAULT_MOBILE_PLAY_CONFIG })),
  };

  const profileDisplayName = {
    isTaken: jest.fn(async () => false),
  };
  const service = new FcMobileAccessService(
    prisma,
    coins,
    config,
    profileDisplayName as any,
  );
  return {
    service,
    prisma,
    coins,
    passes,
    standings,
    getBalance: () => balance,
  };
}

describe('FcMobileAccessService', () => {
  describe('profile', () => {
    it('accepts a name without a device and recognizes the saved profile for play', async () => {
      const { service } = createHarness({ linked: false });
      const profile = { platform: null, inGameName: 'Ace10' };
      await expect(
        service.saveProfile('u1', undefined, 'Ace10'),
      ).resolves.toEqual(profile);
      await expect(service.requireProfile('u1')).resolves.toEqual(profile);
      await expect(service.buyDayPass('u1', NOW)).resolves.toMatchObject({
        alreadyOwned: false,
      });
    });

    it('preserves a device on name-only edits and allows clearing or reselecting it', async () => {
      const { service } = createHarness();
      await service.saveProfile('u1', undefined, 'NewName');
      await expect(service.getProfile('u1')).resolves.toEqual({
        platform: Platform.ANDROID,
        inGameName: 'NewName',
      });
      await service.saveProfile('u1', null, 'NewName');
      await expect(service.getProfile('u1')).resolves.toEqual({
        platform: null,
        inGameName: 'NewName',
      });
      await service.saveProfile('u1', Platform.IOS, 'NewName');
      await expect(service.getProfile('u1')).resolves.toEqual({
        platform: Platform.IOS,
        inGameName: 'NewName',
      });
    });

    it.each(['  ', 'A', 'Ace 10', 'A'.repeat(51)])(
      'rejects an invalid IGN without a device: %p',
      async (ign) => {
        const { service } = createHarness({ linked: false });
        await expect(service.saveProfile('u1', undefined, ign)).rejects.toThrow(
          'In-game Username (IGN)',
        );
        await expect(service.requireProfile('u1')).rejects.toBeInstanceOf(
          ForbiddenException,
        );
      },
    );

    it('saves one link and replaces the other mobile device', async () => {
      const { service, prisma } = createHarness();
      const saved = await service.saveProfile('u1', Platform.IOS, '  Ace10  ');
      expect(saved).toEqual({ platform: Platform.IOS, inGameName: 'Ace10' });
      expect(prisma.gamingPlatformLink.deleteMany).toHaveBeenCalledWith({
        where: {
          userId: 'u1',
          gameVersion: FC_MOBILE_GAME_VERSION,
          platform: { in: [Platform.ANDROID, Platform.MOBILE] },
        },
      });
      expect(
        prisma.gamingPlatformLink.upsert.mock.calls[0][0].create,
      ).toMatchObject({
        platform: Platform.IOS,
        platformId: 'Ace10',
        gameVersion: FC_MOBILE_GAME_VERSION,
      });
      expect(prisma.profile.update).toHaveBeenCalledWith({
        where: { userId: 'u1' },
        data: { displayName: 'Ace10' },
      });
    });

    it('rejects an IGN that is already another player’s display name', async () => {
      const { service } = createHarness();
      (service as any).profileDisplayName.isTaken.mockResolvedValueOnce(true);
      await expect(
        service.saveProfile('u1', undefined, 'TakenName'),
      ).rejects.toThrow(
        new ConflictException('This In-game Username (IGN) is already taken'),
      );
    });

    it('rejects a console platform as an FC Mobile device', async () => {
      const { service } = createHarness();
      await expect(
        service.saveProfile('u1', Platform.PS5, 'Ace10'),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('savePhone', () => {
    it('stores a normalized Nigerian MSISDN', async () => {
      const { service, prisma } = createHarness({ phone: null });
      await expect(service.savePhone('u1', '0803 123 4567')).resolves.toEqual({
        phone: '2348031234567',
        phoneLocal: '08031234567',
      });
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'u1' },
        data: { phone: '2348031234567' },
      });
    });

    it('rejects an invalid number', async () => {
      const { service } = createHarness({ phone: null });
      await expect(service.savePhone('u1', '123')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('rejects a phone already on another account', async () => {
      const { service } = createHarness({ phone: null });
      await expect(
        service.savePhone('u1', '08090001111'),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('day pass', () => {
    it('charges the configured price to the house once and records the pass for the Lagos day', async () => {
      const { service, coins, passes, getBalance } = createHarness();
      const result = await service.buyDayPass('u1', NOW);
      expect(result).toEqual({
        day: '2026-12-15',
        coins: 100,
        alreadyOwned: false,
      });
      expect(coins.debitToHouse).toHaveBeenCalledWith(
        'u1',
        100,
        expect.objectContaining({
          referenceType: 'MobileDayPass',
          referenceId: 'u1:2026-12-15',
        }),
        expect.anything(),
      );
      expect(passes).toHaveLength(1);
      expect(passes[0]).toMatchObject({
        day: TODAY,
        postingId: expect.stringMatching(/^posting-/),
      });
      expect(getBalance()).toBe(900);
    });

    it('never charges twice for the same day', async () => {
      const { service, coins, getBalance } = createHarness();
      await service.buyDayPass('u1', NOW);
      const again = await service.buyDayPass(
        'u1',
        new Date('2026-12-15T22:00:00Z'),
      );
      expect(again.alreadyOwned).toBe(true);
      expect(coins.debitToHouse).toHaveBeenCalledTimes(1);
      expect(getBalance()).toBe(900);
    });

    it('sells a new pass after midnight in Lagos', async () => {
      const { service, coins } = createHarness();
      await service.buyDayPass('u1', NOW);
      const next = await service.buyDayPass(
        'u1',
        new Date('2026-12-15T23:30:00Z'),
      );
      expect(next).toMatchObject({ day: '2026-12-16', alreadyOwned: false });
      expect(coins.debitToHouse).toHaveBeenCalledTimes(2);
    });

    it('gives no pass when the coin debit fails', async () => {
      const { service, passes } = createHarness({ balance: 50 });
      await expect(service.buyDayPass('u1', NOW)).rejects.toThrow(
        'Insufficient coin balance',
      );
      expect(passes).toHaveLength(0);
    });

    it('treats a concurrent duplicate purchase as already owned', async () => {
      const { service, prisma } = createHarness();
      prisma.mobileDayPass.findUnique.mockResolvedValueOnce(null);
      prisma.mobileDayPass.create.mockRejectedValueOnce(uniqueViolation());
      await expect(service.buyDayPass('u1', NOW)).resolves.toMatchObject({
        alreadyOwned: true,
      });
    });

    it('requires an FC Mobile profile first', async () => {
      const { service, coins } = createHarness({ linked: false });
      await expect(service.buyDayPass('u1', NOW)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(coins.debitToHouse).not.toHaveBeenCalled();
    });
  });

  describe('VAS day pass', () => {
    it('confirms the phone and returns the SMS instruction', async () => {
      const { service, prisma } = createHarness();
      const started = await service.startDayPassVas('u1', '0803 123 4567', NOW);
      expect(started).toMatchObject({
        phone: '2348031234567',
        phoneLocal: '08031234567',
        keyword: '1v1',
        shortCode: '2034',
        instruction: 'SMS 1v1 to 2034',
        alreadyOwned: false,
      });
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('stores a new billing number on the account', async () => {
      const { service, prisma } = createHarness();
      const started = await service.startDayPassVas('u1', '08035550123', NOW);
      expect(started.phone).toBe('2348035550123');
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'u1' },
        data: { phone: '2348035550123' },
      });
    });

    it('rejects a phone already on another account', async () => {
      const { service } = createHarness();
      await expect(
        service.startDayPassVas('u1', '08090001111', NOW),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('grants today’s pass without debiting wallet coins', async () => {
      const { service, coins, passes, getBalance } = createHarness();
      const result = await service.completeDayPassVas('u1', NOW);
      expect(result).toEqual({
        day: '2026-12-15',
        coins: 100,
        alreadyOwned: false,
        source: 'VAS',
      });
      expect(coins.debitToHouse).not.toHaveBeenCalled();
      expect(getBalance()).toBe(1000);
      expect(passes).toHaveLength(1);
    });

    it('is idempotent for the same Lagos day', async () => {
      const { service, coins } = createHarness();
      await service.completeDayPassVas('u1', NOW);
      const again = await service.completeDayPassVas('u1', NOW);
      expect(again.alreadyOwned).toBe(true);
      expect(coins.debitToHouse).not.toHaveBeenCalled();
    });
  });

  describe('play status', () => {
    it('reports today and this month separately, with monthly pass-day progress', async () => {
      const { service, passes, standings } = createHarness();
      for (const day of ['2026-12-02', '2026-12-09', '2026-11-30']) {
        passes.push({ userId: 'u1', day: new Date(`${day}T00:00:00Z`) });
      }
      standings.push(
        {
          userId: 'u1',
          kind: MobilePrizePeriodKind.DAY,
          periodStart: TODAY,
          points: 4,
          played: 2,
          wins: 1,
          draws: 1,
          losses: 0,
        },
        {
          userId: 'u1',
          kind: MobilePrizePeriodKind.MONTH,
          periodStart: MONTH_START,
          points: 19,
          played: 8,
          wins: 6,
          draws: 1,
          losses: 1,
        },
        {
          userId: 'u2',
          kind: MobilePrizePeriodKind.DAY,
          periodStart: TODAY,
          points: 9,
          played: 3,
          wins: 3,
          draws: 0,
          losses: 0,
        },
      );

      const status = await service.status('u1', NOW);

      expect(status).toMatchObject({
        today: '2026-12-15',
        dayEndsAt: '2026-12-15T23:00:00.000Z',
        monthStart: '2026-12-01',
        monthEndsAt: '2026-12-31T23:00:00.000Z',
        prices: { dayPassCoins: 100 },
        prizes: {
          daily: DEFAULT_MOBILE_PLAY_CONFIG.dailyPrizeCoins,
          monthly: DEFAULT_MOBILE_PLAY_CONFIG.monthlyPrizeCoins,
        },
        day: { points: 4, played: 2, wins: 1, draws: 1, losses: 0 },
        month: {
          points: 19,
          played: 8,
          passDays: 2,
          passDaysRequired: 20,
          qualified: false,
        },
      });
    });

    it('qualifies for the monthly prize once pass days reach the requirement', async () => {
      const { service, passes } = createHarness();
      for (let d = 1; d <= 20; d++) {
        passes.push({ userId: 'u1', day: new Date(Date.UTC(2026, 11, d)) });
      }
      const status = await service.status('u1', NOW);
      expect(status.month).toMatchObject({
        passDays: 20,
        qualified: true,
        points: 0,
      });
      expect(status.day).toEqual({
        points: 0,
        played: 0,
        wins: 0,
        draws: 0,
        losses: 0,
      });
    });
  });

  describe('welcome guide', () => {
    it('keeps dismissal scoped to one player across retries and logout', async () => {
      const { service, prisma } = createHarness();
      const first = await prisma.user.findUnique({ where: { id: 'u1' } });
      const second = await prisma.user.findUnique({ where: { id: 'u2' } });
      first.fcMobileWelcomePending = second.fcMobileWelcomePending = true;

      await service.dismissWelcome('u1');
      await service.dismissWelcome('u1');
      await service.clearPresence('u1');
      expect(first.fcMobileWelcomePending).toBe(false);
      expect(second.fcMobileWelcomePending).toBe(true);
    });

    it('does not report a successful dismissal if persistence fails', async () => {
      const { service, prisma } = createHarness();
      prisma.user.update.mockRejectedValueOnce(new Error('Write failed'));
      await expect(service.dismissWelcome('u1')).rejects.toThrow(
        'Write failed',
      );
    });
  });

  describe('players online', () => {
    it('counts only users whose last heartbeat is inside the presence window', async () => {
      const { service, prisma } = createHarness();
      await expect(service.countPlayersOnline(NOW)).resolves.toBe(2);
      expect(prisma.user.count).toHaveBeenCalledWith({
        where: {
          fcMobileLastSeenAt: { gte: new Date(NOW.getTime() - 15_000) },
        },
      });
    });

    it('drops a player as soon as presence is cleared (logout)', async () => {
      const { service } = createHarness();
      await service.clearPresence('u2');
      await expect(service.countPlayersOnline(NOW)).resolves.toBe(1);
    });

    it('does not count a heartbeat older than the presence TTL', async () => {
      const { service } = createHarness();
      await service.clearPresence('u2');
      const stale = new Date(NOW.getTime() - 16_000);
      await service.touchPresence('u2', stale);
      await expect(service.countPlayersOnline(NOW)).resolves.toBe(1);
    });
  });
});
